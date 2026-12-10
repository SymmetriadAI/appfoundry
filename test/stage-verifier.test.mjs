import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIndependentReview } from '../lib/stage-verifier.mjs';

const run = { platforms: ['web'] };
const report = {
  passed: true,
  evidence: [{ id: 'browser', kind: 'web-e2e', exitCode: 0, passed: true }],
};
const caseIds = ['find-items', 'item-access', 'search-keyboard'];
const passingResponse = { summary: '验收条件都有执行证据。', reviewedCaseIds: caseIds, findings: [] };

async function setup(t, response, { ui = true } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'appfoundry-independent-review-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const acceptance = { version: 1, cases: [
    { id: 'find-items', platform: 'web', kind: 'functional', flowIds: ['find'], steps: ['Search items'], expected: 'Results are shown' },
    { id: 'item-access', platform: 'web', kind: 'security', flowIds: ['find'], steps: ['Open personal items'], expected: 'Only own items are visible' },
    { id: 'search-keyboard', platform: 'web', kind: 'ui', flowIds: ['find'], steps: ['Focus search'], expected: 'Keyboard focus is visible' },
    { id: 'native-find-items', platform: 'mobile', kind: 'functional', flowIds: ['find-mobile'], steps: ['Search items'], expected: 'Results are shown' },
  ] };
  if (!ui) acceptance.cases = acceptance.cases.filter(({ kind }) => kind !== 'ui');
  await writeFile(join(cwd, '.appfoundry', 'acceptance.json'), JSON.stringify(acceptance));
  await writeFile(join(cwd, 'service.js'), 'export function filterItems(items) {\n  return items;\n}\n');
  const cli = join(cwd, 'codex-test-cli');
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const get = (option) => args[args.indexOf(option) + 1];
assert.equal(args[0], 'exec');
assert.equal(get('--sandbox'), 'read-only');
assert.ok(args.includes('--ephemeral'));
assert.equal(get('--model'), 'gpt-6.2-astra');
assert.ok(args.includes('model_reasoning_effort="high"'));
const schema = JSON.parse(fs.readFileSync(get('--output-schema'), 'utf8'));
assert.deepEqual(schema.required, ['summary', 'reviewedCaseIds', 'findings']);
const prompt = fs.readFileSync(0, 'utf8');
assert.match(prompt, /find-items/);
assert.match(prompt, /item-access/);
assert.doesNotMatch(prompt, /native-find-items/);
assert.match(prompt, /"exitCode":0/);
const workflow = JSON.parse(prompt.split('Verification skill references: ')[1].split('\\n', 1)[0]);
assert.equal(workflow[0].source, 'flow-verification/SKILL.md');
assert.match(workflow[0].excerpt, /findings within the frozen cases/);
if (${ui}) {
  assert.match(prompt, /do not add acceptance requirements or change your read-only role/);
  assert.match(prompt, /search-keyboard/);
  const skills = JSON.parse(prompt.split('UI skill references: ')[1]);
  assert.deepEqual(skills.map(({ skill }) => skill).sort(), [
    'design-system', 'interface-design', 'minimal-frontend', 'motion-design', 'web-design-guidelines',
  ]);
  assert.ok(skills.some(({ source, excerpt }) => source === 'motion-design/SKILL.md' && excerpt.includes('Replay rapid input')));
  assert.ok(skills.some(({ source, excerpt }) => source === 'web-design-guidelines/SKILL.md' && excerpt.includes('Keep focus visible')));
} else {
  assert.doesNotMatch(prompt, /UI skill references:|search-keyboard/);
}
fs.writeFileSync(get('--output-last-message'), ${JSON.stringify(JSON.stringify(response))});
`, { mode: 0o700 });
  return { cwd, cli, run, report, model: { model: 'gpt-6.2-astra', effort: 'high' } };
}

const cliTest = { skip: process.platform === 'win32' && 'Subprocess fixture requires a POSIX executable script.' };

test('independent review inspects only selected platforms and accepts a complete clear result', cliTest, async (t) => {
  const events = [];
  const result = await runIndependentReview({
    ...await setup(t, passingResponse),
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(result, { ...passingResponse, passed: true });
  assert.ok(events.filter(({ type }) => type === 'review').some(({ message }) => message.includes('审查通过')));
});

test('functional and security review still receives evidence guidance without a UI case', cliTest, async (t) => {
  const response = { ...passingResponse, reviewedCaseIds: ['find-items', 'item-access'] };
  const result = await runIndependentReview(await setup(t, response, { ui: false }));
  assert.deepEqual(result, { ...response, passed: true });
});

test('independent review records a grounded blocker even though commands passed', cliTest, async (t) => {
  const finding = {
    criterionId: 'item-access', kind: 'security', evidencePath: 'service.js', line: 2,
    message: '服务端应根据当前用户过滤归属，当前直接返回全部记录。',
  };
  const response = { ...passingResponse, summary: '归属校验缺失。', findings: [finding] };
  assert.deepEqual(await runIndependentReview(await setup(t, response)), { ...response, passed: false });
});

test('no review pass can omit a required case', cliTest, async (t) => {
  const response = { ...passingResponse, reviewedCaseIds: ['find-items', 'find-items'] };
  await assert.rejects(runIndependentReview(await setup(t, response)), /did not cover every/);
});

test('finding evidence cannot escape the worktree or cite an invented line', cliTest, async (t) => {
  const finding = {
    criterionId: 'find-items', kind: 'functional', evidencePath: 'link.js', line: 1,
    message: '需要断言搜索结果。',
  };
  const response = { ...passingResponse, findings: [finding] };
  const context = await setup(t, response);
  await symlink(join(context.cwd, 'service.js'), join(context.cwd, 'link.js'));
  await assert.rejects(runIndependentReview(context), /without symlinks/);
  const invalidLine = { ...response, findings: [{ ...finding, evidencePath: 'service.js', line: 99 }] };
  await assert.rejects(runIndependentReview(await setup(t, invalidLine)), /outside the evidence file/);
});

test('failed command evidence cannot trigger or be overwritten by reviewer output', async () => {
  await assert.rejects(runIndependentReview({
    cwd: '/missing-project', run, cli: '/no-such-cli',
    report: { passed: true, evidence: [{ passed: false, exitCode: 1 }] },
  }), /passing deterministic verification report/);
});
