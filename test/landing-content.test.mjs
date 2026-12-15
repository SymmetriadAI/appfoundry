import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { needsLandingContent, planLandingContent, readLandingContent, renderLandingContent } from '../lib/landing-content.mjs';
import { paths } from '../lib/stage-files.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { validateContentReview } from '../lib/stage-verifier.mjs';

const run = { id: 'current', protocolVersion: 20, platforms: ['web'], mode: 'new' };
const product = '# 开发者官网\n验收前冻结接口与预期结果。';
const flow = { id: 'read', platform: 'web', audienceId: 'user', trigger: '进入介绍页',
  steps: ['查看接口示例'], success: '找到文档入口', edgeCases: ['离线'] };
const brief = { version: 1, audiences: [{ id: 'user', name: '开发者', needs: ['理解接口'] }], flows: [flow] };
const plan = {
  audience: '开发者', problem: '修复时要求会不会降低？', position: '先约定接口', nextStep: '阅读文档',
  sections: [{ id: 'freeze', question: '标准何时确定？', heading: '固定标准', copy: '验收前约定接口。',
    source: paths.product, excerpt: '冻结接口与预期结果', treatment: '展示接口示例' }],
};
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-content-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  await writeFile(join(cwd, paths.product), product);
  await writeFile(join(cwd, paths.brief), JSON.stringify(brief));
  return cwd;
}

test('content planning is scoped to current landing work', () => {
  assert.ok(needsLandingContent(run, product, brief));
  for (const change of [{ protocolVersion: 19 }, { platforms: ['mobile'] }]) {
    assert.equal(needsLandingContent({ ...run, ...change }, product, brief), false);
  }
  assert.equal(needsLandingContent(run, '仅工作台，无需公开 Landing Page', {}), false);
  const update = { ...run, mode: 'incremental' };
  const changed = { ...brief, changedFlowIds: ['edit'], flows: [flow, { ...flow, id: 'edit', trigger: '工作台编辑' }] };
  const pages = [{ platform: 'web', surface: 'landing', flowIds: ['read'] }, { platform: 'web', surface: 'product', flowIds: ['edit'] }];
  assert.equal(needsLandingContent(update, product, changed, { pages }), false);
  assert.equal(needsLandingContent(update, product, { ...changed, changedFlowIds: [] }, { pages }), false);
  assert.ok(needsLandingContent(update, '调整示例', changed, { pages: [{ ...pages[0], flowIds: ['edit'] }] }));
});

test('the plan cites actual sources, rejects invented or repeated evidence and refuses sensitive paths', async t => {
  const cwd = await fixture(t);
  const section = plan.sections[0];
  const draft = changes => renderLandingContent(cwd, run, { ...plan, sections: [{ ...section, ...changes }] });
  assert.match(await draft({}), /冻结接口与预期结果/);
  assert.match(await draft({ source: paths.brief, excerpt: '找到文档入口' }), /brief.json/);
  await assert.rejects(draft({ excerpt: '已上线' }), /literal/);
  await assert.rejects(draft({ source: '.env' }), /allowed source/);
  await assert.rejects(draft({ copy: ' ' }), /non-sensitive/);
  await assert.rejects(renderLandingContent(cwd, run, { ...plan, sections: [section, { ...section, id: 'two' }] }), /duplicate/);
  await assert.rejects(renderLandingContent(cwd, run, { ...plan, sections: [] }), /non-empty/);
  const update = { ...run, mode: 'incremental' };
  execFileSync('git', ['init', '-q'], { cwd });
  await mkdir(join(cwd, 'docs'));
  await writeFile(join(cwd, 'docs/check.md'), '实测结果');
  await symlink('check.md', join(cwd, 'docs/linked.md'));
  execFileSync('git', ['add', 'docs'], { cwd });
  const existing = source => renderLandingContent(cwd, update, { ...plan, sections: [{ ...section, source, excerpt: '实测结果' }] });
  await assert.rejects(existing('docs/linked.md'), /symlink/);
  const content = await existing('docs/check.md');
  await writeFile(join(cwd, paths.landingContent), content);
  assert.deepEqual((await readLandingContent(cwd, update)).ids, ['freeze']);
  assert.equal(await readLandingContent(cwd, { ...update, id: 'next' }), undefined);
});

test('a mismatched source gets one bounded correction before freezing the plan with the Direct UI case', async t => {
  const cwd = await fixture(t);
  const cli = join(cwd, 'planner.cjs');
  await writeFile(cli, [
    '#!/usr/bin/env node',
    'const fs = require("node:fs"); const args = process.argv;',
    'const prompt = fs.readFileSync(0, "utf8");',
    'require("node:assert")(args.includes("read-only") && !args.includes("image_generation"));',
    'const resumed = args.includes("resume");',
    'const id = "12345678-1234-1234-1234-123456789abc";',
    'console.log(JSON.stringify({type:"thread.started",thread_id:id}));',
    'console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:resumed?230:110,cached_input_tokens:resumed?100:0,output_tokens:resumed?30:10}}));',
    'if (resumed) require("node:assert")(prompt.trim().startsWith("Replan to correct"));',
    'const plan = ' + JSON.stringify(plan) + ';',
    'if (!prompt.includes("Replan to correct")) plan.sections[0].excerpt = "unknown";',
    'fs.writeFileSync(args[args.indexOf("--output-last-message")+1], JSON.stringify(plan));',
  ].join('\n'), { mode: 0o700 });
  const calls = [];
  const usage = [];
  const document = await planLandingContent({ cwd, cli, run, onModelTiming: event => {
    assert(!('followUp' in event));
    calls.push(event.pass);
  }, onModelUsage: row => usage.push(row) });
  if (process.env.APPFOUNDRY_CODEX_SESSION !== 'off') {
    assert.deepEqual(usage.map(row => [row.session, row.input_tokens]), [['new', 110], ['resumed', 120]]);
  }
  assert.deepEqual(calls, ['content-plan', 'content-repair']);
  const path = join(cwd, paths.landingContent);
  await writeFile(path, document);
  const scoped = { ...run, planDigest: await preparePlan(cwd, run, { landing: true }) };
  await verifyFreeze(cwd, scoped);
  const acceptance = JSON.parse(await readFile(join(cwd, '.appfoundry/acceptance.json')));
  assert.deepEqual(acceptance.landingContent, { caseIds: ['ui-review'], sectionIds: ['freeze'] });
  await writeFile(path, document + 'changed');
  await assert.rejects(verifyFreeze(cwd, scoped), /changed/);
});

test('content review accounts for each question and ties blockers to the landing acceptance case', () => {
  const index = { caseIds: ['ui-review'], sectionIds: ['freeze', 'example'] };
  const first = { id: 'freeze', observation: '解释冻结标准', blocker: false };
  const second = { id: 'example', observation: '未展示约定的接口示例', blocker: true };
  assert.throws(() => validateContentReview(index, [first], []), /every planned/);
  assert.throws(() => validateContentReview(index, [first, first], []), /duplicate/);
  assert.throws(() => validateContentReview(index, [first, second], [{ kind: 'ui', criterionId: 'another' }]), /linked/);
  assert.deepEqual(validateContentReview(index, [first, second], [{ kind: 'ui', criterionId: 'ui-review' }]), [first, second]);
});
