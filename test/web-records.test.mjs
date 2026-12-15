import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createController } from '../lib/engine.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios, scenarioCode } from '../lib/scenario-plan.mjs';
import { paths } from '../lib/stage-files.mjs';
import { recordProject, recordRun as run } from '../test-support/record-project.mjs';

function build(p = recordProject()) {
  const { brief, acceptance } = p;
  const report = traceRequirements(brief, run, acceptance);
  const freeze = () => compileScenarios(run, brief, report, acceptance);
  const journey = freeze().scenarios.find(s => s.input.event === 'web-journey').input.journey;
  return { ...p, report, freeze, journey };
}

test('approve reusable record keys and expand identical postconditions after each reload', async () => {
  const { request, journey, report, freeze } = build();
  const review = await createController().assess_requirements(request);
  assert.equal(review.readyForReview, true);
  assert.deepEqual(review.webCoverage, report.webCoverage);
  const [summary] = report.webCoverage.journeys;
  assert.deepEqual(summary.collections[0].items, [
    { id: 'late', fields: ['late-title', 'late-date'] }, { id: 'early', fields: ['early-title', 'early-date'] },
  ]);
  assert.deepEqual(summary.recordActions.map(r => [r.step, r.action, r.record]),
    [[12, 'openRecord', 'early'], [17, 'removeRecord', 'early']]);
  assert.deepEqual(summary.reloads.map(r => [r.step, r.repeat]), [[19, 1], [23, 1]]);
  assert.equal(journey.steps.length, 24);
  for (const index of [19, 23]) {
    assert.deepEqual(journey.steps[index], { ...journey.steps[index - 2], restoredFrom: index - 1 });
  }
  const checks = report.webOutcomes.compared.flatMap(row => row.checks);
  assert.deepEqual(checks.filter(c => c.kind === 'reload').map(c => c.step), [20, 24]);
  assert.ok(!JSON.stringify(summary).includes('Letters'));
  assert.deepEqual(freeze(), freeze());
  assert.ok(scenarioCode(run).includes(paths.webRecordRunner));
  const old = { ...run, protocolVersion: 31 };
  assert.ok(!scenarioCode(old).includes(paths.webRecordRunner));
  assert.throws(() => inspectRequirements(request.brief, old), /protocol v32/);
});

test('record identity needs independent typed observations from one save and one destination', () => {
  for (const [change, pattern] of [
    [j => { j.preview = true; }, /full application/],
    [j => { j.records.push(j.records[0]); }, /duplicate record declaration/],
    [j => { j.records.push({ ...j.records[0], id: 'ignored' }); }, /unused record/],
    [j => { j.records[0].name = ['Letters']; }, /captured identity/],
    [j => { j.records[0].name[2].capture = 'late-date'; }, /captured together/],
    [j => { j.records[0].name[0].capture = 'late-date'; }, /invalid identity/],
    [j => { j.records[0].name.push({ capture: 'early-title' }); }, /distinct fields/],
    [j => { j.records[0].name[2].format = undefined; }, /invalid identity/],
    [j => { j.steps.splice(4, 0, j.steps[0]); }, /before any further edit/],
    [j => { j.steps[10].control = 'title'; }, /named collection/],
    [j => { j.steps[10].items[0] = 'early'; }, /duplicate record/],
    [j => { j.steps[10].items[0] = 'unknown'; }, /unknown record/],
    [j => { j.steps[11].record = 'unknown'; }, /first identify/],
    [j => { j.steps[11].source = 'prd-99'; }, /source must trace/],
    [j => { j.steps[11].record = 'late'; }, /every identity/],
    [j => { j.steps.splice(13, 1); }, /every identity/],
    [j => { j.steps[13].control = 'title'; }, /independent destination/],
    [j => { j.steps[15].match = 'contains'; }, /exact remaining/],
    [j => { j.steps[17].items = ['early']; }, /exact remaining/],
    [j => { j.steps[20].empty = undefined; }, /populated witness/],
    [j => { j.steps[20].match = 'contains'; }, /populated witness/],
    [j => { j.steps[21].source = 'other'; }, /source must trace/],
    [j => { j.steps[21].repeat = 2; }, /contiguous block/],
    [j => { j.steps[21].control = 'title'; }, /own control/],
    [j => { j.steps[21].script = 'location.reload()'; }, /Unrecognized key/],
    [j => { j.steps.push(j.steps.at(-1)); }, /contiguous block/],
    [j => { j.steps = j.steps.slice(-3); delete j.records; }, /populated witness/],
  ]) {
    const project = recordProject();
    change(project.journey);
    assert.throws(() => build(project), pattern, String(change));
  }
});

test('same-page recall proves a new result and a block of assertions survives reload together', () => {
  const p = recordProject();
  p.detail.page.id = p.reading.page.id;
  p.detail.page.route = p.reading.page.route;
  assert.throws(() => build(p), /newly visible/);
  p.detail.page.controls.push({ key: 'heading', role: 'heading', name: 'Event details', state: 'ready' });
  p.journey.steps.splice(12, 0, { feature: 'detail', control: 'heading', action: 'observe' });
  p.journey.steps.splice(15, 0, { feature: 'detail', control: 'day', action: 'reload', source: 'prd-2', repeat: 2 });
  const { journey: { steps } } = build(p);
  assert.deepEqual(steps[11].fresh, steps[12].target);
  assert.deepEqual(steps.slice(16, 18).map(s => s.restoredFrom), [14, 15]);
  p.journey.steps.splice(15, 0, ...Array(15).fill(p.journey.steps[14]));
  assert.throws(() => build(p), /too many steps/);
});

test('the freezer rejects swapped identities, skipped comparisons and erased plans', () => {
  for (const change of [
    (r, s) => { s[10].items[0].name[0].capture = 'early-title'; },
    (r, s) => { s[11].record = 'late'; },
    (r, s) => { s[13].expect.sameAs = 'late-date'; },
    (r, s) => { s[19].match = 'contains'; },
    (r, s) => { s.pop(); },
    r => { r.webCoverage.journeys[0].reloads.length = 0; },
    r => { r.webOutcomes.compared = []; },
    r => { delete r.webJourneys; delete r.webCoverage; delete r.webOutcomes; },
  ]) {
    const { report, freeze } = build();
    change(report, report.webJourneys[0].steps);
    assert.throws(freeze, /Changed record or persistence/);
  }
});

test('an exact result size needs a linked positive integer and collection scope', () => {
  const p = recordProject();
  const amount = { source: 'prd-1', value: 2 };
  p.brief.assurance.rules[0].webFacts = { count: amount };
  const check = { feature: 'reading', control: 'saved', action: 'assert', read: 'itemCount',
    source: 'prd-1', expect: { fact: 'count' } };
  p.journey.steps.splice(10, 0, check);
  assert.equal(build(p).journey.steps[10].expected, 2);
  amount.value = 0;
  assert.throws(() => build(p), /positive item count/);
  amount.value = 1;
  check.control = 'title';
  assert.throws(() => build(p), /named collection/);
});

test('coexistence requires exactly one corresponding field to differ across independent saves', () => {
  const project = recordProject();
  project.reading.decisions['web-record-collision'] = { source: 'confirmed', value: 'Keep both dates.' };
  project.brief.assurance.links[1].targets.push('reading.web-record-collision');
  const { report, freeze } = build(project);
  const [path] = report.webCoverage.journeys;
  assert.deepEqual(path.collections[0].differBy, ['late-date', 'early-date']);
  assert.deepEqual(report.rows[0].ruleCoverage.linked['decision:web-record-collision'], ['web:saved-events:11']);
  path.collections[0].differBy.reverse();
  assert.throws(freeze, /Changed record or persistence/);
  delete project.journey.steps[10].differBy;
  assert.ok(build(project).report.rows[0].ruleCoverage.missing.includes('decision:web-record-collision'));
  for (const [change, pattern] of [
    [j => { j.steps[10].differBy.reverse(); }, /corresponding captures/],
    [j => { j.steps[10].differBy[0] = 'late-title'; }, /corresponding captures/],
    [j => { j.steps[10].items.pop(); }, /two records/],
    [j => { j.records[1].role = 'button'; }, /same presentation/],
    [j => { j.records[1].name[1] = ' · '; }, /incompatible record labels/],
    [j => { j.records[1].name[2].format = 'iso'; }, /same fields/],
    [j => { j.records[1].name = j.records[0].name; }, /separate saves/],
    [j => { j.steps[20].differBy = ['early-title', 'late-title']; }, /two records/],
  ]) {
    const p = recordProject();
    change(p.journey);
    assert.throws(() => build(p), pattern, String(change));
  }
});
