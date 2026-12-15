// Offline regression for the post-baseline flight trial. The upstream checkout
// is required only when exporting a new frozen run or explicitly auditing it.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { compileAssurance, sourceLedger } from '../../../../lib/assurance.mjs';
import { inspectRequirements } from '../../../../lib/requirements.mjs';
import { validateBriefData } from '../../../../lib/stage-validation.mjs';
import { scopeRound } from '../../../../lib/domain-scope.mjs';
import { regroup } from './regroup.mjs';

const file = path => new URL(path, import.meta.url);
const json = async path => JSON.parse(await readFile(file(path)));
const sha = content => createHash('sha256').update(content).digest('hex');
const mapping = { identity: 1, journey: 2, offers: 2, passengers: 3, extras: 3, payment: 3, orders: 4,
  aftercare: 4, saved: 5, profile: 6, operations: 7, receipts: 8, airport: 9 };

async function frozenRun(home, study) {
  assert.equal(dirname(resolve(home)), resolve('test-results/arc-runs'));
  const read = async name => JSON.parse(await readFile(join(home, name)));
  const lock = await read('flight-protocol.json');
  assert.equal(lock.track, 'blind');
  assert.equal(lock.revision, study.revision);
  assert.equal(lock.hash, study.hash);
  assert.deepEqual(lock.cases, study.cases.map(c => c.id));
  const run = await read('run.json');
  assert.equal(run.status, 'failed');
  assert.equal(run.currentStage, 'discovery');
  assert.equal(run.specification, undefined);
  assert.equal(run.scopeTopics, undefined);
  assert.equal(run.workflow, 'relaxed');
  return { id: run.id, frozenAt: lock.frozenAt, dataProtocol: lock.hash, revision: lock.revision,
    protocolVersion: run.protocolVersion, requirementsPolicy: run.requirementsPolicy, platforms: run.platforms,
    mode: run.mode, model: run.models.discovery, idea: run.idea, conversation: run.conversation,
    repairs: run.events.filter(e => e.type === 'requirements-repair').map(e => e.message),
    status: run.status, stage: run.currentStage, error: run.error, siteScore: null };
}

export async function checkTrial(run) {
  const raw = await readFile(file('../protocol.json'));
  const protocol = JSON.parse(raw);
  const baseline = await json('../discovery.json');
  assert.equal(sha(raw), run.dataProtocol);
  assert.equal(baseline.dataProtocol, run.dataProtocol);
  assert.equal(run.revision, protocol.revision);
  assert.equal(run.idea, protocol.idea);
  assert.deepEqual(run.model, protocol.model);
  assert.equal(run.mode, 'new');
  assert.deepEqual(run.platforms, ['web']);
  assert.equal(run.status, 'failed');
  assert.equal(run.stage, 'discovery');
  assert.equal(run.siteScore, null);
  const topics = protocol.topics;
  const previous = baseline.rounds.flatMap(r => r.items);
  const asked = new Set(previous.flatMap(i => i.topics));
  for (const topic of asked) assert(topics.includes(topic));
  const conversation = [];
  const seen = new Set();
  for (const round of run.conversation) {
    const expected = scopeRound({ ...run, conversation });
    if (expected) {
      assert.deepEqual(round.questions, expected.questions);
      for (const q of round.questions) {
        const item = q.id.slice('scope-air-'.length);
        assert(Object.hasOwn(mapping, item));
        seen.add(item);
      }
    } else assert(round.questions.every(q => q.id.startsWith('decision-')));
    assert.deepEqual(round.questions.map(q => q.id), round.answers.map(a => a.id));
    assert(round.answers.every(a => a.answer.trim()));
    conversation.push(round);
  }
  assert.equal(scopeRound(run), undefined);
  const groups = topics.map((name, index) => ({
    name, baseline: asked.has(name), probes: [...seen].filter(k => mapping[k] === index + 1),
  }));
  const controls = await json('controls.json');
  const diagnostic = await json('../flight-score.json');
  assert.equal(controls.candidate, diagnostic.candidate);
  assert.equal(diagnostic.protocol, run.dataProtocol);
  assert.equal(controls.track, 'controls-on-previous-candidate');
  const data = await readFile(file('brief.json'));
  const original = JSON.parse(data);
  const productMarkdown = await readFile(file('PRODUCT.md'), 'utf8');
  let errors;
  try { validateBriefData(original, run); } catch (error) { errors = error.message.split('\n'); }
  assert.equal(errors?.[0], run.error);
  const brief = regroup(original);
  validateBriefData(brief, run);
  const report = inspectRequirements(brief, run);
  const proposal = compileAssurance({ revision: 1, brief, productMarkdown }, run, report);
  const questions = conversation.flatMap(r => r.questions);
  const entries = report.entryCases;
  assert.equal(controls.draftChecks.length, controls.results.length);
  for (const [index, observation] of controls.draftChecks.entries()) {
    const { error, passed, ...contract } = observation;
    assert.deepEqual(contract, entries.find(e => e.id === contract.id));
    assert.equal(contract.name, controls.results[index].name);
    assert.equal(contract.role, controls.results[index].role);
    assert.equal(controls.results[index].route, controls.observedRoute);
    if (contract.route !== controls.observedRoute) {
      assert.equal(passed, false);
      assert.equal(error, contract.id + ' wrong entry route');
    }
  }
  return {
    groups, baseline: { rounds: baseline.rounds.length, questions: previous.length, touched: asked.size },
    current: { rounds: conversation.length, questions: questions.length, probes: seen.size,
      touched: groups.filter(g => g.probes.length).length, draftSha256: sha(data), productSha256: sha(productMarkdown),
      flows: original.flows.length, features: original.flows.flatMap(f => f.features).length, errors },
    assisted: { digest: proposal.digest, flows: brief.flows.length, features: report.rows.length,
      sources: proposal.ledger.length, decisions: proposal.bindings.length,
      derivedScenarios: report.rows.flatMap(r => r.scenarios).length,
      primaryEntries: entries.filter(e => !e.companion).length, companionControls: entries.filter(e => e.companion).length,
      reviewCases: report.reviewCases.length, open: report.questions.length },
    oldPage: { candidate: controls.candidate, observedRoute: controls.observedRoute,
      draftPassed: controls.draftChecks.filter(r => r.passed).length,
      passed: controls.results.filter(r => r.passed).length, total: controls.results.length },
  };
}

export async function verifyRecordedTrial() {
  const { run, comparison } = await json('result.json');
  assert.deepEqual(await checkTrial(run), comparison);
  const review = await json('review.json');
  assert.equal(review.digest, comparison.assisted.digest);
  assert.deepEqual(review.model, run.model);
  assert.equal(review.track, 'assisted-read-only');
  const ledger = sourceLedger(run, await readFile(file('PRODUCT.md'), 'utf8'));
  assert.deepEqual([...review.checked].sort(), ledger.map(s => s.id).sort());
  return { ...comparison, review: { checked: review.checked.length, omissions: review.omissions.length,
    questions: review.questions.length }, siteScore: run.siteScore };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const home = process.argv[2];
  if (home) {
    const { verifyFlightStudy } = await import('../../../../lib/arc-benchmark/flight-study.mjs');
    const study = await verifyFlightStudy();
    const run = await frozenRun(home, study);
    const comparison = await checkTrial(run);
    const target = join(home, 'scope-result.json');
    await writeFile(target, JSON.stringify({ run, comparison }, null, 2) + '\n');
    console.log(target, comparison);
  } else console.log(await verifyRecordedTrial());
}
