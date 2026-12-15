import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { impactedTasks, inRepairSnapshot } from '../lib/web-repair.mjs';

const feature = id => ({ id, featureIds: [id], pageIds: [id] });
const plan = {
  inputs: 'photography',
  tasks: ['home', 'browse', 'detail', 'approve', 'notify', 'account'].map(feature),
  groups: [['home'], ['browse', 'detail'], ['approve'], ['notify'], ['account']].map(taskIds =>
    ({ id: taskIds[0], taskIds, pageIds: taskIds })),
  contracts: [{ id: 'approve', entity: 'photo' }],
  resources: [
    { id: 'photo', consumers: ['detail', 'approve'], writers: ['approve'] },
    { id: 'delivery', consumers: ['notify'], writers: ['approve'] },
    { id: 'account', consumers: ['account'], writers: ['account'] },
  ],
};
const assignments = { trials: plan.tasks.filter(t => t.id !== 'home').map(t => ({ id: t.id })) };
const evidence = [{ id: 'e2e', kind: 'web-e2e', passed: true, snapshots: [{ pageId: 'detail', path: 'detail.png' }] }];
const issue = { criterionId: 'select', kind: 'ui', evidencePath: 'src/detail.jsx', screenshotPath: 'detail.png' };
const report = { evidence, review: { findings: [issue] },
  webRevision: { pages: plan.tasks.map(task => ({ id: task.id, file: 'src/' + task.id + '.jsx' })) } };

test('a visual regression follows its shared composition while a business failure reaches all transitive readers', () => {
  const visual = impactedTasks(plan, assignments, report);
  assert.deepEqual(visual.groups, ['browse']);
  assert.deepEqual(visual.pageIds, ['browse', 'detail']);
  assert.deepEqual(visual.resources, []);
  const data = impactedTasks(plan, assignments, {
    evidence: [{ id: 'trial', passed: false, tasks: [{ id: 'approve', passed: false }, { id: 'account', passed: true }] }],
  });
  assert.deepEqual(data.trialIds, ['browse', 'detail', 'approve', 'notify']);
  assert.deepEqual(data.resources, ['photo', 'delivery']);
  assert.equal(data.global, false);
  const failure = { id: 'trial', passed: false, scenarios: { failed: ['wrong-row'], missing: [] } };
  const fallback = impactedTasks(plan, assignments, { evidence: [failure] }, {
    scenarios: [{ id: 'wrong-row', featureId: 'approve', flowIds: ['backend'] }],
  });
  assert.deepEqual(fallback.trialIds, data.trialIds);
});

test('targeted replay includes associated journeys and feedback along with failed Web cases', () => {
  const row = (id, flow, event = 'case') => ({ id, flowIds: [flow], layer: 'web-e2e', input: { event } });
  const path = id => ({ ...row(id, id), input: { event: 'web-journey', journey: { steps: [] } } });
  const scenarios = [row('failure', 'approve'), row('other', 'approve'), path('notify'), path('account'),
    { ...row('denied', 'detail'), view: { feedback: 'denied' } }, { ...row('api', 'approve'), layer: 'backend' }];
  const evidence = [{ id: 'browser', passed: false, scenarios: { failed: ['failure', 'api'] } }];
  const scope = impactedTasks(plan, { trials: [] }, { evidence }, { scenarios });
  assert.deepEqual(scope.scenarioIds, ['failure', 'notify', 'denied']);
  assert.deepEqual(scope.trialIds, []);
});

test('unattributed failures and shared changes expand the repair, while local changes never narrow it', () => {
  const all = assignments.trials.map(t => t.id);
  for (const args of [
    [{ evidence: [{ id: 'build', passed: false }] }],
    [{ evidence: [], review: { findings: [{ ...issue, evidencePath: 'src/approved/theme.css' }] } }],
    [report, { changed: ['src/route.jsx'] }], [undefined],
  ]) {
    const trace = impactedTasks(plan, assignments, ...args);
    assert.equal(trace.global, true);
    assert.deepEqual(trace.trialIds, all);
  }
  assert.deepEqual(impactedTasks(plan, assignments, report, { changed: ['src/account.jsx'] }).trialIds,
    ['browse', 'detail', 'account']);
  assert.deepEqual(impactedTasks(plan, assignments, { review: { findings: [{ kind: 'functional', criterionId: 'sign-in' }] } },
    { cases: [{ id: 'sign-in', flowIds: ['account'] }] }).taskIds, ['account']);
});

test('a focused build sees the repaired source, skips deletions and cannot leave output in the checkout', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-repair-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const put = (name, value) => writeFile(join(cwd, name), value);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { cwd });
  git('init', '-q');
  await put('.gitignore', 'cache\n');
  await put('page.jsx', 'Original');
  await put('removed.jsx', 'Old');
  git('add', '.');
  git('commit', '-qm', 'Initial fixture');
  await put('page.jsx', 'Corrected');
  await put('new.jsx', 'Additional');
  await unlink(join(cwd, 'removed.jsx'));
  await put('cache', 'ignored');
  const folder = await inRepairSnapshot(cwd, undefined, async path => {
    assert.equal(await readFile(join(path, 'page.jsx'), 'utf8'), 'Corrected');
    assert.equal(await readFile(join(path, 'new.jsx'), 'utf8'), 'Additional');
    for (const name of ['.git', 'removed.jsx', 'cache']) await assert.rejects(access(join(path, name)));
    await writeFile(join(path, 'page.jsx'), 'Transformed');
    return path;
  });
  await assert.rejects(access(folder));
  assert.equal(await readFile(join(cwd, 'page.jsx'), 'utf8'), 'Corrected');
  await symlink(join(cwd, 'page.jsx'), join(cwd, 'linked.jsx'));
  await assert.rejects(inRepairSnapshot(cwd, undefined, () => assert.fail('unexpected execution')), /symlinks/);
  await assert.rejects(inRepairSnapshot(cwd, AbortSignal.abort(), () => assert.fail('cancelled')), { name: 'AbortError' });
});
