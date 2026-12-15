import test from 'node:test';
import assert from 'node:assert/strict';
import { flightScore, flightTrace } from '../lib/arc-benchmark/flight-study.mjs';
import { verifyRecordedTrial } from '../benchmarks/arc/ctrip/scope/report.mjs';

test('the frozen second trial fails role validation and keeps assisted results separate from browser scores', async () => {
  const result = await verifyRecordedTrial();
  assert.deepEqual([result.baseline.touched, result.current.touched], [4, 9]);
  assert.equal(result.current.errors.length, 3);
  assert.equal(result.assisted.features, result.current.features);
  assert.equal(result.assisted.primaryEntries, 13);
  assert.equal(result.assisted.reviewCases, 13);
  assert.equal(result.review.checked, 100);
  assert.equal(result.oldPage.draftPassed, 0);
  assert.equal(result.oldPage.passed, 1);
  assert.equal(result.siteScore, null);
});

function trial() {
  const cases = ['REQ-1.1', 'REQ-1.1', 'REQ-1.2', 'REQ-2.1', 'REQ-2.2'].map((requirement, i) =>
    ({ id: 'case-' + i, title: 'case ' + i, requirement }));
  const groups = [{ id: 'REQ-1', name: 'Entry' }, { id: 'REQ-2', name: 'Search' }];
  const study = { revision: 'pinned', hash: 'frozen', groups, cases };
  const outcomes = ['passed', 'timedOut', 'passed', 'failed', 'skipped'];
  const rows = cases.map((c, i) => ({ ...c, status: outcomes[i], error: 'sensitive diagnostics' }));
  return { study, result: { revision: study.revision, scope: 'ctrip', applications: [{ app: 'ctrip', cases: rows }] } };
}

test('flight scores keep the original denominator, timeouts and unrun scenarios by module', () => {
  const { study, result } = trial();
  const score = flightScore(study, result);
  assert.deepEqual(score.totals, { total: 5, passed: 2, timedOut: 1, failed: 1, unrun: 1, requirements: 4, completeRequirements: 1 });
  assert.equal(score.groups[0].completeRequirements, 1);
  assert.equal(score.groups[1].unrun, 1);
  assert(!JSON.stringify(score).includes('sensitive diagnostics'));
});

test('flight scores refuse partial, substituted, mislabeled or unexecuted reports', () => {
  const { study, result } = trial();
  assert.throws(() => flightScore(study, { ...result, diagnostic: {} }), /diagnostics/);
  for (const change of [
    rows => { rows[0].aliases = ['flight-sort']; },
    rows => rows.pop(),
    rows => { rows[1].id = rows[0].id; },
    rows => { rows[2].requirement = 'REQ-2.1'; },
    rows => { rows[1].title = 'Other'; },
    rows => { delete rows[4].status; },
  ]) {
    const { study, result } = trial();
    change(result.applications[0].cases);
    assert.throws(() => flightScore(study, result));
  }
});

test('related PRD features never imply passing a leaf, and unlinked leaves still count', () => {
  const { study, result } = trial();
  const score = flightScore(study, result);
  const product = '- take-flight — A related action';
  const links = { 'REQ-1.1': ['take-flight', 'partial'] };
  const trace = flightTrace(study, score, product, links);
  assert.equal(trace.rows.length, 4);
  assert.equal(trace.linked.total, 2);
  assert.equal(trace.linked.completeRequirements, 0);
  assert.equal(trace.unlinked.completeRequirements, 1);
  assert.equal(trace.unlinked.total, 3);
  assert.throws(() => flightTrace(study, score, '', links), /Unknown feature/);
  assert.throws(() => flightTrace(study, score, product, { 'REQ-9.9': links['REQ-1.1'] }), /Unknown requirement/);
  assert.throws(() => flightTrace(study, { ...score, protocol: 'other' }, product, links));
});
