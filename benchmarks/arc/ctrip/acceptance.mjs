// An opt-in, reviewed interpretation of the public Ctrip requirements.
// The default conversion, its digest and the upstream evaluator stay intact.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest as planDigest, exercise, webJourneyOf } from '../../../lib/scenario-runner.mjs';
import { sourceLedger } from '../../../lib/assurance.mjs';
import { readAuthorInputs } from '../../../lib/arc-benchmark/catalog.mjs';
import { convertArc } from '../../../lib/arc-benchmark/convert.mjs';
import { createController } from '../../../lib/engine.mjs';
import { CURRENT_PROTOCOL_VERSION } from '../../../lib/catalog.mjs';
import { inspectRequirements, traceRequirements } from '../../../lib/requirements.mjs';
import { compileScenarios } from '../../../lib/scenario-plan.mjs';
import { minorUnits } from '../../../lib/web-observations.mjs';
import { ctripChecks } from './page-checks.mjs';
import { bindServiceFees, feePaths } from './service-fees.mjs';
import { bindHistory, guestHistory, memberHistory, historyPaths } from './history.mjs';
import { historySessions } from './history-session.mjs';

export const studyIds = ['restore-req-2-1', 'check-route-carry', 'change-route-directly', guestHistory,
  'insurance-total', memberHistory[0], memberHistory[2], 'switch-query-mode', memberHistory[1], ...feePaths];
const day = daysFromToday => ({ daysFromToday, timeZone: 'Asia/Shanghai', formats: ['iso', 'long'] });
const step = (feature, control, action, extra) => ({ feature, control, action, ...extra });
const control = (key, role, name, state = 'default') => ({ key, state, role, name, critical: true });
const path = (id, steps) => ({ id, locale: 'en', steps });

function bind(brief, productMarkdown) {
  const ledger = sourceLedger({}, productMarkdown);
  const links = new Map(brief.assurance.links.map(l => [l.source, l.targets]));
  const features = new Map(brief.flows.flatMap(f => f.features.map(item => [item.id, item])));
  const rules = new Map(brief.assurance.rules.map(r => [r.feature, r]));
  return id => {
    const feature = features.get(id);
    assert(feature, 'Missing requirement ' + id);
    const source = pattern => {
      const matches = ledger.filter(row => links.get(row.id)?.includes(id) && pattern.test(row.text));
      assert.equal(matches.length, 1, 'Review the public clause for ' + id + ' ' + pattern);
      return matches[0];
    };
    return { feature, page: feature.page, rule: rules.get(id), source };
  };
}

function routes(get) {
  const start = 'req-2-2', feature = 'req-2-13';
  const home = get(start).page;
  const { page, source, rule } = get(feature);
  const given = source(/^- Given The visitor has used Origin Chengdu, Destination Guangzhou, Departure date two days/).id;
  const replace = source(/^- When Replace Origin with Beihai and Destination with Mars City, choose Departure date four days/).id;
  const keep = source(/^- Then Flight results retains the changed criteria/).id;
  const inventory = source(/^Flight list contains CZ3401 .*JD5162 .*MU5234 /).id;
  const empty = source(/^Flight list contains no flights and displays No flights found and Modify search/).id;
  const steps = home.journeys.find(j => j.id === 'book-economy').steps;
  const end = steps.findIndex(s => s.control === 'search');
  assert(end > 0);
  const search = () => structuredClone(steps.slice(0, end + 1));
  const fields = ['origin', 'destination'];
  const flights = ['CZ3401', 'JD5162', 'MU5234'];
  page.controls = [...(page.controls ?? []), control('origin', 'textbox', 'Origin'), control('destination', 'textbox', 'Destination'),
    control('initial-date', 'status', 'Departure date'), control('date', 'button', 'Departure date'), control('update', 'button', 'Update results'),
    ...flights.map(code => control(code.toLowerCase(), 'group', 'Flight ' + code)),
    control('empty', 'heading', 'No flights found', 'empty'),
    control('new-date', 'status', 'Departure date', 'empty'),
    control('new-origin', 'textbox', 'Origin', 'empty'), control('new-destination', 'textbox', 'Destination', 'empty')];
  page.states.push('empty');
  // Direct editing is a deliberately strict reading of "Replace". Record
  // the evidence separately from whether the displayed route is correct.
  rule.webFacts = { editable: { source: replace, value: true } };
  const carry = search();
  carry.splice(end, 0, ...fields.map(key => step(start, key, 'capture', { read: 'value', as: key })),
    { feature: 'req-2-3', action: 'capture', read: 'date', as: 'start-day' });
  home.journeys.push(path('check-route-carry', [
    ...carry,
    ...fields.map(key => step(feature, key, 'assert', { read: 'value', source: given, expect: { sameAs: key } })),
    step(feature, 'initial-date', 'assert', { read: 'date', source: given, expect: { sameAs: 'start-day' } }),
    step(feature, 'origin', 'value', { value: 'Chengdu' }), step(feature, 'destination', 'value', { value: 'Guangzhou' }),
  ]));
  home.journeys.push(path('change-route-directly', [
    ...search(),
    ...fields.map(key => step(feature, key, 'assert', { read: 'editable', source: replace, expect: { fact: 'editable' } })),
    ...flights.map(code => step(feature, code.toLowerCase(), 'observe', { absent: ['empty'] })),
    step(feature, 'origin', 'fill', { value: 'Beihai' }),
    step(feature, 'destination', 'fill', { value: 'Mars City' }),
    step(feature, 'date', 'selectDate', { date: day(4) }),
    step(feature, 'date', 'capture', { read: 'date', as: 'departure' }),
    ...fields.map(key => step(feature, key, 'capture', { read: 'value', as: key })),
    step(feature, 'update', 'click'), step(feature, 'empty', 'observe', { absent: flights.map(code => code.toLowerCase()) }),
    ...fields.map(key => step(feature, 'new-' + key, 'assert', { read: 'value', source: keep, expect: { sameAs: key } })),
    step(feature, 'new-date', 'assert', { read: 'date', source: keep, expect: { sameAs: 'departure' } }),
    step(feature, 'new-origin', 'value', { value: 'Beihai' }), step(feature, 'new-destination', 'value', { value: 'Mars City' }),
  ]));
  return { given, inventory, replace, keep, empty };
}

function insurance(get) {
  const id = 'req-3-6';
  const { page, source, rule } = get(id);
  const base = source(/^JD5162 starts at ¥\d+ in "Fee breakdown"/);
  const extra = source(/^Selecting "Combo insurance" within "Trip protection" adds ¥\d+/);
  const selected = source(/^Every selected service remains checked/);
  const amount = item => ({ source: item.id, value: minorUnits(item.text.match(/¥\d+/)[0], 'CNY'), currency: 'CNY' });
  rule.webFacts = { base: amount(base), insurance: amount(extra), selected: { source: selected.id, value: true } };
  page.controls = [...(page.controls ?? []), control('charges', 'complementary', 'Fee breakdown'),
    { ...control('insurance', 'checkbox', 'Combo insurance'), within: { role: 'group', name: 'Trip protection' } }];
  const total = { read: 'amount', label: 'Order total', currency: 'CNY' };
  page.journeys = [...(page.journeys ?? []), path('insurance-total', [
    step(id, 'charges', 'assert', { ...total, source: base.id, expect: { fact: 'base' } }),
    step(id, 'charges', 'capture', { ...total, as: 'before' }),
    step(id, 'insurance', 'check'),
    step(id, 'insurance', 'assert', { read: 'checked', source: selected.id, expect: { fact: 'selected' } }),
    step(id, 'charges', 'assert', { ...total, source: extra.id, expect: { fact: 'insurance', plus: 'before' } }),
    step(id, 'charges', 'assert', { ...total, label: 'Combo insurance', source: extra.id, expect: { fact: 'insurance' } }),
  ])];
  return { base: base.id, extra: extra.id, selected: selected.id };
}

function status(get) {
  const id = 'req-7-6';
  const { page, source } = get(id);
  const route = source(/^"Route" exposes "Origin", "Destination", and "Departure date"/).id;
  const reset = source(/^Switching dimensions alone performs no query/).id;
  const query = get('req-7-3').source(/^Shanghai–Beijing two days from today followed by "Search" displays exactly MU5234/).id;
  // The query belongs to the route search and is also the precondition of
  // switching back from populated results. Declare this additional link.
  const form = 'route-query', results = 'route-results';
  page.states.push(form, results);
  page.controls = [...(page.controls ?? []),
    control('number', 'textbox', 'Flight number'), control('route', 'radio', 'Route'),
    control('destination', 'textbox', 'Destination', form), control('departure', 'button', 'Departure date', form),
    control('search', 'button', 'Search', form), control('results', 'region', 'Flight status results', results),
    { ...control('flight', 'heading', 'MU5234 · Shanghai → Beijing', results),
      within: { role: 'region', name: 'Flight status results' } },
    control('back', 'radio', 'Flight number', results),
  ];
  // The mode switch is reversible. Keep this graph independent from the
  // business decision table so returning to number mode permits another query.
  page.interaction = { initial: 'default', transitions: [
    { from: 'default', event: 'route', to: form },
    { from: form, event: 'submit-route', to: results },
    { from: results, event: 'number', to: 'default' },
  ] };
  const see = (key, ...absent) => step(id, key, 'observe', { absent });
  const change = (key, from, event, source) => step(id, key, key === 'search' ? 'click' : 'check',
    { transition: { model: 'page', from, event, source } });
  const cycle = () => [
    change('route', 'default', 'route', route), see('destination', 'number', 'results'),
    step('req-7-3', 'origin', 'fill', { value: 'Shanghai' }),
    step(id, 'destination', 'fill', { value: 'Beijing' }),
    step(id, 'departure', 'selectDate', { date: day(2) }),
    see('search', 'number', 'results'), change('search', form, 'submit-route', query),
    see('results', 'number'), step(id, 'flight', 'observe'),
    change('back', results, 'number', reset), see('number', 'destination', 'results'),
  ];
  page.journeys = [...(page.journeys ?? []), path('switch-query-mode', [
    see('number', 'destination', 'results'), ...cycle(), ...cycle(),
  ])];
  return { route, query, reset };
}

export async function ctripAcceptance() {
  const input = await readAuthorInputs('ctrip');
  const { request: frozen } = await convertArc(input, ctripChecks, { deriveWeb: true });
  const { brief: original, approvedDigest: baseline } = frozen.spec;
  // Add only the missing role. Discovery must find the two public clauses,
  // generate the full return path and leave the original journey intact.
  const hints = structuredClone(ctripChecks);
  const trip = hints.bindings.find(b => b.owner === 'REQ-2.1');
  trip.controls.push([trip.owner, control('one-way', 'radio', 'One way')]);
  const { request, trace } = await convertArc(input, hints, { deriveWeb: true });
  const { brief, productMarkdown, approvedDigest: inferredDigest, ...rest } = request.spec;
  const derived = trace.webMapping.derived.filter(item => item.journey === 'restore-req-2-1');
  assert(derived.length === 1 && inferredDigest !== baseline && frozen.spec.productMarkdown === productMarkdown);
  const get = bind(brief, productMarkdown);
  const sources = { trip: { initial: derived[0].absenceSource, change: derived[0].source },
    routes: routes(get), insurance: insurance(get), status: status(get),
    fees: bindServiceFees(get, brief.assurance.links), history: bindHistory(get, brief.assurance.links) };
  const link = brief.assurance.links.find(l => l.source === sources.status.query);
  if (!link.targets.includes('req-7-6')) link.targets.push('req-7-6');
  const run = { mode: 'new', platforms: ['web'], requirementsPolicy: 2, protocolVersion: CURRENT_PROTOCOL_VERSION };
  const review = await createController().assess_requirements({ ...run, idea: request.idea, productMarkdown, brief, ...rest });
  assert(review.readyForReview && !review.pending && review.digest !== baseline, 'The study must pass a distinct preflight');
  run.modulePlan = review.modulePlan;
  const compile = (acceptance, { id = 'ctrip-acceptance', bindings = [] } = {}) => {
    const session = { ...run, id, planDigest: review.digest };
    const report = traceRequirements(brief, run, acceptance);
    const plan = compileScenarios(session, brief, report, acceptance, bindings);
    const paths = plan.scenarios.filter(s => studyIds.includes(s.input.journey?.id));
    assert.equal(paths.length, studyIds.length);
    return { plan, paths, run: session, brief, requirements: report };
  };
  const originalOutcomes = inspectRequirements(original, run).webOutcomes;
  return { baseline, inferredDigest, digest: review.digest, sources, recordReview: trace.webMapping.recordReview,
    webCoverage: review.webCoverage, decisionTables: review.decisionTables,
    originalOutcomes, webOutcomes: review.webOutcomes, original, compile };
}

// Use a built, trusted checkout configured with its own isolated test
// services. The adapter handles session setup only. No official tests,
// aliases, generated case predicates or application assertions run here.
export async function replayCtrip(root, { all = false, fees = false, history = false } = {}) {
  assert([all, fees, history].filter(Boolean).length <= 1, 'Choose one Ctrip replay group');
  const study = await ctripAcceptance();
  const read = async file => JSON.parse(await readFile(join(root, '.appfoundry', file), 'utf8'));
  assert.deepEqual(await read('brief.json'), study.original, 'The original Ctrip input changed');
  const { plan, paths } = study.compile(await read('acceptance.json'), { bindings: (await read('architecture.json')).moduleBindings });
  const ids = fees ? feePaths : history ? historyPaths : studyIds;
  const selected = all ? plan.scenarios.filter(webJourneyOf) : paths.filter(s => ids.includes(webJourneyOf(s).id));
  const implementation = await import(pathToFileURL(join(root, 'tests/appfoundry/web-e2e.mjs')));
  const open = historySessions(root, implementation);
  const rows = [];
  try {
    for (const [width, height] of [[1440, 960], [390, 844]]) {
      for (const scenario of selected) {
        const journey = webJourneyOf(scenario);
        const row = { journey: journey.id, id: scenario.id, width, height, steps: journey.steps.length };
        const adapter = {
          async openJourney(params) {
            const session = await open(params);
            try {
              await session.page.setViewportSize({ width, height });
              return session;
            } catch (error) {
              await session.close();
              throw error;
            }
          },
        };
        try {
          row.receipt = await exercise(adapter, plan, scenario);
          row.status = 'passed';
        } catch (error) {
          row.status = 'failed';
          row.step = error.journeyStep;
          row.reason = error.observation ?? (row.step ? 'step' : 'session');
        }
        rows.push(row);
      }
    }
  } finally {
    await implementation.shutdown?.();
  }
  const { baseline, digest, sources, webCoverage, decisionTables } = study;
  return { diagnosticOnly: true, protocolVersion: CURRENT_PROTOCOL_VERSION, baseline, digest, sources, decisionTables,
    recordReview: study.recordReview, inferredDigest: study.inferredDigest, planHash: planDigest(plan), originalOutcomes: study.originalOutcomes, webOutcomes: study.webOutcomes,
    paths: webCoverage.journeys.filter(path => selected.some(s => webJourneyOf(s).id === path.id)), rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, flag] = process.argv;
  assert(root && (!flag || ['--all-journeys', '--fees', '--history'].includes(flag)) && process.argv.length <= 4,
    'Usage: node benchmarks/arc/ctrip/acceptance.mjs <candidate> [--all-journeys|--fees|--history]');
  const result = await replayCtrip(resolve(root), { all: flag === '--all-journeys', fees: flag === '--fees', history: flag === '--history' });
  console.log(JSON.stringify(result, null, 2));
  if (result.rows.some(row => row.status !== 'passed')) process.exitCode = 1;
}
