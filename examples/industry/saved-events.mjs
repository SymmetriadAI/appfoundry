// Run with node examples/industry/saved-events.mjs. This read-only example
// stops before approval. Neither stage needs an application or selectors.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { sourceLedger } from '../../lib/assurance.mjs';
import { createController } from '../../lib/engine.mjs';

export function savedEventsSpec(stage = 'single') {
  assert(['partial', 'single', 'pair', 'described'].includes(stage));
  const pair = stage === 'pair' || stage === 'described';
  const failure = 'Keep the current selection and offer retry on failure.';
  const saveOnce = 'Store an identical title and day pair only once.';
  const openAgain = 'Opening the same event again leaves the schedule unchanged.';
  const collision = pair ? 'In "Saved events", records that differ only in "Day" coexist.' :
    'Events with the same title on different days coexist.';
  const label = stage === 'described' ? '"{Title}" described by "{Day|long}"' : '"{Title} {Day|long}"';
  const recall = 'Clicking "Save" adds a link ' + label + ' to "Saved events" that restores these fields on "Event details".';
  const goal = 'Let readers save a library event and see its original title and day when they reopen it.';
  const clauses = [failure, saveOnce, openAgain, ...(stage !== 'partial' ? [collision] : [])];
  const idea = [goal, ...clauses].join('\n');
  const productMarkdown = [recall, ...clauses].join('\n');
  const links = sourceLedger({ idea }, productMarkdown).map(({ id: source, text }) => ({
    source, targets: text === failure ? ['reading.failure', 'detail.failure'] :
      text === saveOnce ? ['reading.duplicates'] : text === openAgain ? ['detail.duplicates'] :
        text === collision ? ['reading', ...(pair ? ['reading.web-record-collision'] : [])] : ['reading', 'detail'],
  }));
  const fact = value => ({ source: 'fact', value, evidence: value });
  const control = (key, role, name) => ({ key, role, name, state: 'ready', critical: true });
  const write = (control, action, fields) => ({ feature: 'reading', control, action, ...fields });
  const save = { id: 'save-event', locale: 'en', steps: [
    write('title', 'fill', { value: 'Letters' }),
    write('day', 'selectDate', { date: { timeZone: 'UTC', daysFromToday: 1, formats: ['iso'] } }),
    write('save', 'click'), write('saved', 'observe'),
  ] };
  const common = { kind: 'action', needs: [1], steps: [1], edges: [1] };
  const reading = { ...common, id: 'reading', title: 'Save an event',
    expected: 'Show the saved event in the schedule.', decisions: { failure: fact(failure), duplicates: fact(saveOnce) },
    page: { id: 'reading', route: '/reading', states: ['ready'], journeys: [save], controls: [
      control('title', 'textbox', 'Title'), control('day', 'button', 'Day'),
      control('save', 'button', 'Save'), control('saved', 'region', 'Saved events'),
    ] } };
  if (pair) {
    const second = structuredClone(save);
    second.id = 'save-next-day';
    second.steps[1].date.daysFromToday = 2;
    reading.page.journeys.push(second);
    reading.decisions['web-record-collision'] = fact(collision);
  }
  const detail = { ...common, id: 'detail', title: 'Event details',
    expected: 'Show the original title and day.', decisions: { failure: fact(failure), duplicates: fact(openAgain) },
    page: { id: 'detail', route: '/detail/:event', states: ['ready'], controls: [
      control('title', 'status', 'Title'), control('day', 'status', 'Day'),
    ] } };
  const rules = ['reading', 'detail'].map(feature => {
    const event = feature === 'reading' ? 'save' : 'open';
    return { feature, entity: 'event', access: { reader: 'allow' }, effects: {},
      facts: feature === 'reading' ? { saved: true } : { restored: true },
      exceptions: [{ edge: 1, expected: failure, facts: { retained: true, feedback: 'retry' } }],
      journeys: [{ id: 'repeat', actor: 'reader', given: [event], event, outcome: 'accept',
        effects: {}, facts: { copies: 1 } }],
      checks: { failure: ['edge:1:retained'], duplicates: ['journey:repeat:copies'], 'risk-feedback': ['edge:1:feedback'] } };
  });
  const brief = { version: 2, audiences: [{ id: 'reader', name: 'Reader', needs: [goal] }],
    flows: [{ id: 'events', audienceId: 'reader', platform: 'web', trigger: 'Plan a library visit',
      steps: ['Manage the schedule'], success: 'Review the saved event.', edgeCases: [failure], features: [reading, detail] }],
    assurance: { version: 1, links, rules } };
  return { idea, platforms: ['web'], deriveWeb: true, brief, productMarkdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = createController();
  for (const stage of ['partial', 'single', 'pair', 'described']) {
    const review = await controller.assess_requirements(savedEventsSpec(stage));
    const checks = review.webCoverage.journeys.at(-1);
    console.log(JSON.stringify({ stage, readyForReview: review.readyForReview,
      questions: review.questions.map(q => q.text), derived: review.webMapping.derived,
      collections: checks.collections, operations: checks.recordActions, digest: review.digest }, null, 2));
    assert.equal(review.readyForReview, stage !== 'partial');
    if (['pair', 'described'].includes(stage)) assert.deepEqual(checks.collections[1].differBy, ['field-2', 'other-field-2']);
    if (stage === 'described') assert.equal(checks.collections[0].items[0].dateDescription, 'field-2');
    if (stage === 'partial') assert.equal(review.questions[0].key, 'web-record-collision');
    assert.equal(checks.recordActions[0].action, 'openRecord');
  }
}
