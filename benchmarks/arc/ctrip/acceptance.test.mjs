import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ctripAcceptance, studyIds } from './acceptance.mjs';
import { historyPaths } from './history.mjs';
import { historySessions } from './history-session.mjs';
import { preserveScenarios } from './check-suite.mjs';
import { bindServiceFees } from './service-fees.mjs';
import { analyzeTable, verifyTableAmounts } from '../../../lib/decision-tables.mjs';
import { sourceLedger } from '../../../lib/assurance.mjs';
import { readAuthorInputs } from '../../../lib/arc-benchmark/catalog.mjs';
import { convertArc } from '../../../lib/arc-benchmark/convert.mjs';
import { ctripChecks } from './page-checks.mjs';

test('the pinned Ctrip study preserves the original input and binds thirteen additional browser paths', async () => {
  const study = await ctripAcceptance();
  const { journeys, features } = study.webCoverage;
  const original = study.original.flows.flatMap(flow => flow.features.flatMap(f => f.page.journeys ?? []));
  assert.equal(original.length, 14);
  assert.equal(features, 97);
  const counts = s => [s.unmapped.length, s.unvisited.length, s.noComparison.length, s.compared.length];
  assert.deepEqual(counts(study.originalOutcomes), [61, 16, 18, 2]);
  assert.deepEqual(counts(study.webOutcomes), [54, 15, 17, 11]);
  assert.notEqual(study.digest, study.baseline);
  assert.equal(journeys.length, 27);
  assert.notEqual(study.inferredDigest, study.baseline);
  assert.notEqual(study.inferredDigest, study.digest);
  assert.deepEqual(journeys.filter(j => !original.some(path => path.id === j.id)).map(j => j.id), studyIds);
  const byId = id => journeys.find(j => j.id === id);
  const [guest, number, route, clear] = historyPaths.map(byId);
  assert.deepEqual(study.recordReview.filter(q => q.key === 'web-record-collision').map(q => q.feature),
    ['req-2-6', 'req-7-4', 'req-7-7']);
  for (const [journey, keys, source] of [
    [guest, ['origin', 'destination', 'day'], study.sources.history.booking.expected],
    [number, ['number', 'day'], study.sources.history.byNumber.restore],
    [route, ['origin', 'destination', 'day'], study.sources.history.byRoute.restore],
  ]) {
    const [action] = journey.recordActions;
    const before = journey.collections.find(c => c.step === action.step - 1);
    assert.deepEqual(before.items, [{ id: 'criteria', fields: keys }]);
    assert.equal(before.match, journey === guest ? 'contains' : 'exact');
    assert.equal(Boolean(action.fresh), journey !== guest);
    assert.deepEqual(journey.observations.filter(o => o.source === source).map(o => o.expect.sameAs), keys);
    assert.equal(action.source, before.source);
  }
  for (const journey of [number, route, clear]) {
    assert.equal(journey.collections[0].items.length, 0);
    assert.equal(journey.collections[1].items.length, 1);
  }
  const initialStates = [number, route, clear].map(j => {
    const index = j.controls[0];
    assert.equal(j.collections[0].step, 2);
    assert.equal(j.actions[0], 'observe');
    assert.ok(index.endsWith('-initial'));
    return j.owner;
  });
  assert.deepEqual(initialStates, ['req-7-4', 'req-7-7', 'req-7-5']);
  const count = route.observations.filter(o => o.read === 'itemCount');
  assert.equal(count.length, 2);
  assert.ok(count.every(o => o.source === study.sources.history.byRoute.result && o.expect.fact === 'matches'));
  assert.deepEqual(clear.reloads, [{ step: 19, source: study.sources.history.removal.reload, repeat: 1 }]);
  assert.deepEqual(clear.collections.slice(-2).map(c => [c.step, c.items, c.source]), [18, 20].map(step =>
    [step, [], study.sources.history.removal.result]));
  const restore = byId('restore-req-2-1');
  assert.deepEqual(restore.transitions.map(t => [t.step, t.change]), [[3, 'appeared'], [5, 'disappeared']]);
  assert(restore.observations.every(o => o.source === study.sources.trip.initial));
  assert(restore.transitions.every(t => t.source === study.sources.trip.change));
  const prices = byId('insurance-total').observations;
  assert.equal(prices[0].source, study.sources.insurance.base);
  const [total, item] = prices.slice(-2);
  assert.equal(total.source, study.sources.insurance.extra);
  assert.equal(total.expect.plus, prices[1].as);
  assert.equal(item.source, total.source);
  assert.equal(item.label, 'Combo insurance');
  assert.deepEqual(item.expect, { fact: total.expect.fact });
  const carry = byId('check-route-carry').observations;
  assert.deepEqual(carry.slice(3).map(o => o.expect.sameAs), carry.slice(0, 3).map(o => o.as));
  const direct = byId('change-route-directly');
  assert.deepEqual(direct.observations.filter(o => o.read === 'editable').map(o => o.step), [5, 6]);
  assert.equal(direct.absences.at(-1).controls.length, 3);
  const [picked, displayed] = direct.observations.filter(o => o.read === 'date');
  assert.equal(picked.action, 'capture');
  assert.equal(displayed.expect.sameAs, picked.as);
  assert.equal(displayed.source, study.sources.routes.keep);
  const status = byId('switch-query-mode');
  assert(status.transitions.every(edge => edge.model === 'page'));
  assert.deepEqual(status.transitions.map(edge => [edge.step, edge.to]), [
    [2, 'route-query'], [8, 'route-results'], [11, 'default'],
    [13, 'route-query'], [19, 'route-results'], [22, 'default'],
  ]);
  assert.equal(status.absences.length, 9);
  const [fees] = study.decisionTables;
  const [first, second, both, removed] = fees.web.journeys.map(byId);
  assert.deepEqual([fees.unique, fees.combinations, fees.web.directions], [4,4,8]);
  assert.deepEqual(fees.issues, []);
  for (const visit of [first, second]) {
    assert.equal(visit.table, 'req-3-7');
    assert.deepEqual(visit.controls.slice(0,7), byId('book-economy').controls);
    assert.equal(visit.controls.length, 36);
    assert.equal(visit.observations.filter(s => s.expect?.column).length, 25);
    assert.deepEqual(visit.toggles.map(t => t.checked), [true,true,false,false]);
  }
  assert.deepEqual(first.toggles.map(t => t.key), ['baggage','insurance','baggage','insurance']);
  assert.deepEqual(second.toggles.map(t => t.key), ['insurance','baggage','insurance','baggage']);
  const { base, onlyInsurance, onlyBaggage, lines } = study.sources.fees;
  const totals = path => path.observations.filter(o => o.expect?.column === 'total').map(o => o.source);
  assert.deepEqual(totals(first), [base, onlyBaggage, lines, onlyInsurance, base]);
  assert.deepEqual(totals(second), [base, onlyInsurance, lines, onlyBaggage, base]);
  assert.deepEqual(fees.web.inspections, [both.id, removed.id]);
  for (const [visit, expected, source] of [[both, [4000, 6000], lines], [removed, [null, 6000], study.sources.fees.details]]) {
    assert.deepEqual(visit.actions.slice(-4), ['observe','click','assert','assert']);
    assert.deepEqual(visit.absences.at(-1).controls, [visit.controls.at(-1)]);
    const charges = visit.observations.slice(-2);
    assert(charges.every(c => c.source === source && c.currency === 'CNY'));
    assert.deepEqual(charges.map(c => c.expected), expected);
  }
  assert.deepEqual(removed.toggles.map(t => [t.key, t.checked]), [['insurance',true], ['baggage',true], ['insurance',false]]);
});

test('fixture dispatch preserves default sessions and refuses an unrelated actor or route', async () => {
  const untouched = { actor: 'user', locale: 'en', route: '/flight-status', state: 'default' };
  const open = historySessions('', { openJourney: async params => params });
  assert.equal(await open(untouched), untouched);
  for (const state of ['first-number-query', 'first-route-query', 'first-history-removal']) {
    await assert.rejects(open({ ...untouched, state, actor: 'other' }), /Unexpected status fixture/);
    await assert.rejects(open({ ...untouched, state, route: '/profile' }), /Unexpected status fixture/);
  }
});

test('supplemental replay cannot change a frozen business case or drop a browser path', () => {
  const original = { runId: 'frozen', prefixes: {}, scenarios: [
    { id: 'a', input: { event: 'case' }, expect: { facts: { retained: true } } },
    { id: 'b', input: { event: 'invoke' }, expect: { outcome: 'accept' } },
  ] };
  const full = { ...structuredClone(original), runId: 'diagnostic' };
  full.scenarios.splice(1, 0, ...studyIds.map(id => ({ id, input: { event: 'web-journey', journey: { id } } })));
  preserveScenarios(original, full);
  for (const change of [
    plan => { plan.runId = original.runId; },
    plan => { plan.scenarios.splice(2, 1); },
    plan => { plan.scenarios.pop(); },
    plan => { plan.scenarios[0].expect.facts.retained = false; },
    plan => { plan.scenarios[0].input.event = 'other'; },
    plan => { plan.prefixes.a = []; },
    plan => { plan.scenarios.reverse(); },
    plan => { plan.scenarios.push(plan.scenarios[0]); },
  ]) {
    const copy = structuredClone(full);
    change(copy);
    assert.throws(() => preserveScenarios(original, copy));
  }
});

test('only corroborated single-passenger prices enter the study and a combined fare must be stated', async () => {
  const { request: { spec } } = await convertArc(await readAuthorInputs('ctrip'), ctripChecks, { deriveWeb: true });
  const review = markdown => {
    const links = structuredClone(spec.brief.assurance.links);
    const ledger = sourceLedger({}, markdown);
    const rule = {};
    const get = feature => ({ rule, page: { states: ['default'] }, source: pattern => {
      const hits = ledger.filter(s => links.find(l => l.source === s.id)?.targets?.includes(feature) && pattern.test(s.text));
      assert.equal(hits.length, 1, 'Missing or ambiguous clause');
      return hits[0];
    } });
    bindServiceFees(get, links);
    return rule.decisionTable;
  };
  const text = spec.productMarkdown;
  const fees = review(text);
  const { rows } = fees;
  const ledger = new Map(sourceLedger({}, text).map(clause => [clause.id, clause]));
  assert.equal(rows.flatMap(r => r.amountOrder).length, 8);
  verifyTableAmounts(analyzeTable(fees, 'req-3-7'), ledger);
  for (const [i, row] of rows.entries()) {
    for (const key of row.amountOrder) {
      const changed = structuredClone(fees);
      changed.rows[i].then[key]++;
      const model = analyzeTable(changed, 'req-3-7');
      assert.equal(model.summary.unique, 4);
      assert.throws(() => verifyTableAmounts(model, ledger),
        error => error.message.includes(row.sources[0] + ' ' + key + ' must match quoted CNY'));
    }
  }
  assert.deepEqual(rows.map(({ then: r }) => [r.total,r.coverage,r.allowance]), [
    [53000,null,null], [57000,4000,null], [59000,null,6000], [63000,4000,6000],
  ]);
  assert.throws(() => review(text.replace('compose to a one-passenger total ¥630', 'compose')), /Missing/);
  assert.throws(() => review(text.replace('retaining ¥60 baggage', 'retaining ¥61 baggage')));
  assert.throws(() => review(text.replace('compose to a one-passenger total ¥630', 'compose to a one-passenger total ¥620')));
  assert.throws(() => review(text.replace('Uncheck Combo insurance and click', 'Uncheck Extra 10 kg and click')), /Missing/);
  assert.throws(() => review(text.replace('and removes Combo insurance: ¥40', 'and removes Combo insurance: ¥41')));
  const discount = text.replaceAll('¥630', '¥620.05');
  assert.equal(review(discount).rows[3].then.total, 62005);
});
