import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { focus, responsiveStudies as studies, decision, reading, comparisons } from '../test-support/visual-studies.mjs';
import { STAGE_GRAPH } from '../lib/catalog.mjs';
import { dispatchControl } from '../lib/control.mjs';
import { createController, hasReviewScreens } from '../lib/engine.mjs';
import { validateSurfacePlan } from '../lib/stage-ui.mjs';
import { validateScreens, validateTokens } from '../lib/stage-validation.mjs';
import { runIndependentReview, trackReviewFindings } from '../lib/stage-verifier.mjs';
import { executeStage } from '../lib/stages.mjs';
import { createStore } from '../lib/store.mjs';
import { createWorker } from '../lib/worker.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const brief = {
  version: 1, audiences: [{ id: 'dev', name: '开发者', needs: ['本地启动'] }],
  flows: [{ id: 'local-start', platform: 'web', audienceId: 'dev', trigger: '点击本地启动',
    steps: ['转到安装区', '复制启动命令'], success: '得到完整安装命令', edgeCases: ['复制失败时选中命令'] }],
};
const spec = { productMarkdown: '# AppFoundry 落地页\n在本机获取启动命令。', brief };
const request = { title: 'AppFoundry', platforms: ['web'], spec };

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'appfoundry-relaxed-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createStore({ home, url: '', key: '' });
  return { home, store, controller: createController(store) };
}

test('independent review reuses unchanged blockers and reopens review when the input changes', {
  skip: process.platform === 'win32',
}, async t => {
  const { home, controller } = await fixture(t);
  const run = await controller.startFromSpec(request);
  const cwd = join(home, 'source');
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), spec.productMarkdown);
  await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(brief));
  run.protocolVersion = 20;
  run.planDigest = await preparePlan(cwd, run);
  const source = join(cwd, 'main.js');
  await writeFile(source, 'const label = "copy";');
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['add', '.'], { cwd });
  const cli = join(home, 'review-cli');
  const response = { reviewedCaseIds: ['local-start', 'ui-review', 'privacy', 'web-i18n-product'], suggestions: [],
    summary: '缺少复制功能', findings: [{ kind: 'functional', criterionId: 'local-start', evidencePath: 'main.js',
      line: 1, message: '没有复制操作。', screenshotPath: null }] };
  async function reviewer(value) {
    await writeFile(cli, '#!/usr/bin/env node\nconst fs = require("node:fs"); fs.readFileSync(0);' +
      'fs.writeFileSync(process.argv[process.argv.indexOf("--output-last-message") + 1],' +
      JSON.stringify(JSON.stringify(value)) + ');', { mode: 0o700 });
  }
  const context = { cwd, run, cli, report: { passed: true, runner: 'host',
    evidence: [{ id: 'browser', kind: 'web-e2e', exitCode: 0, passed: true }] } };
  await reviewer(response);
  const first = await runIndependentReview(context);
  assert.equal(first.passed, false);
  assert.equal(first.findings[0].status, 'new');
  run.verification = { review: first };
  context.report.evidence[0].durationMs = 209;
  await reviewer({ ...response, summary: '通过', findings: [] });
  const repeated = await runIndependentReview(context);
  assert.equal(repeated.reused, true);
  assert.deepEqual(repeated.findings, first.findings);
  context.report.evidence[0].motion = [{ reducedMotion: true, activeAnimationCount: 0, findings: [] }];
  assert.equal((await runIndependentReview(context)).passed, true);
  delete context.report.evidence[0].motion;
  context.report.runner = 'docker';
  const fresh = await runIndependentReview(context);
  assert.deepEqual(fresh.resolvedIds, [first.findings[0].id]);
  context.report.runner = 'host';
  await writeFile(source, 'const copy = text => navigator.clipboard.writeText(text);');
  assert.equal((await runIndependentReview(context)).passed, true);
});

test('review IDs survive edits and reject reuse across criteria or twice', () => {
  const item = { criterionId: 'start', kind: 'functional', message: 'No action', evidencePath: 'a.js' };
  const previous = trackReviewFindings([item], [{ previousId: null }]);
  const previousId = previous[0].id;
  const [open] = trackReviewFindings([{ ...item, line: 8, message: 'Still missing' }], [{ previousId }], previous);
  assert.equal(open.id, previousId);
  assert.equal(open.status, 'open');
  assert.throws(() => trackReviewFindings([{ ...item, criterionId: 'logout' }], [{ previousId }], previous));
  assert.throws(() => trackReviewFindings([item, item], [{ previousId }, { previousId }], previous));
});

const copyPlan = {
  regions: [{ id: 'command', question: '如何启动？', shows: ['command'], actions: ['copy'] }],
  transitions: [{ id: 'copy-command', kind: 'local', trigger: '复制命令', region: 'command', preserve: [],
    interrupt: '重复复制时重置反馈', reduced: '显示复制结果', pattern: 'none', reason: '即时显示剪贴板结果' }],
};

test('relaxed keeps v9 coverage and stage graph, allows original styles and no dependency on a kit', async t => {
  const { home, controller } = await fixture(t);
  const relaxed = await controller.startFromSpec(request);
  assert.deepEqual(relaxed.stageGraph, STAGE_GRAPH);
  assert.equal(relaxed.workflow, 'relaxed');
  const directory = join(home, '.appfoundry');
  await mkdir(directory);
  const save = (file, data) => writeFile(join(directory, file), JSON.stringify(data));
  await writeFile(join(directory, 'PRODUCT.md'), spec.productMarkdown);
  await save('brief.json', brief);
  await save('design-tokens.json', { version: 1, color: { text: '#182130', accent: '#164DB0', background: '#FFFFFF' },
    typography: { family: 'system-ui', sizes: { body: 16 }, lineHeights: { heading: 1.05 } }, spacing: { gap: 12 } });
  await validateTokens(home, relaxed);
  const page = { id: 'local', title: '本地启动', platform: 'web', surface: 'product', route: '/',
    states: ['default'], flowIds: ['local-start'], primaryAction: '复制', ...copyPlan };
  const pages = { version: 1, pages: [page] };
  await save('pages.json', pages);
  await validateScreens(home, relaxed);
  const architecture = { uiSurfaces: [{ platform: 'web', surface: 'product', entryFile: 'src/page.jsx' }] };
  assert.equal(validateSurfacePlan(pages, architecture, relaxed).length, 1);
  delete page.primaryAction;
  await save('pages.json', pages);
  await assert.rejects(validateScreens(home, relaxed), /primaryAction/);
  page.flowIds = ['missing'];
  await save('pages.json', pages);
  await assert.rejects(validateScreens(home, relaxed), /Unknown web flow/);
});

for (const split of [false, true]) test('relaxed produces an independent bilingual prototype and passes visual review without preset IDs or generated artwork ' + (split ? '(parallel)' : '(fallback)'), {
  skip: chromiumUnavailable || process.platform === 'win32', timeout: 60000,
}, async t => {
  const { home, store, controller } = await fixture(t);
  const { id: runId } = await controller.startFromSpec({ ...request, reviewGates: split ? ['prototype'] : ['direction', 'prototype'],
    spec: { ...spec, productMarkdown: '# AppFoundry 本地工具\n在本机获取启动命令。' } });
  const cli = join(home, 'design-cli');
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const prompt = fs.readFileSync(0, 'utf8');
const schema = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--output-schema')+1], 'utf8'));
const fields = schema.properties;
const marker = ${JSON.stringify(join(home, 'review-round'))};
if (fields.firstSeen) {
  assert.ok(process.argv.includes('shell_tool') && process.argv.includes('--ephemeral'));
  assert.deepEqual(fs.readdirSync('.'), ['view.png']);
  assert.ok([844, 900].includes(fs.readFileSync('view.png').readUInt32BE(20)));
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1], JSON.stringify(${JSON.stringify(reading)}));
  process.exit(0);
}
if (fields.reviews && fields.tieBreak) {
  assert.ok(process.argv.includes('read-only'));
  const { studyBallot } = require(${JSON.stringify(fileURLToPath(new URL('../test-support/audience-ballot.mjs', import.meta.url)))});
  const ballot = studyBallot(fields);
  ballot.reviews.C.blocker = 'The copy action is covered.';
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1], JSON.stringify(ballot));
  process.exit(0);
}
if (fields.flowId || fields.A || fields.winner || fields.observations) {
  assert.ok(process.argv.includes('read-only'));
  const response = fields.flowId ? ${JSON.stringify({ ...focus, flowId: 'local-start', surface: 'product',
    copy: { title: '本地启动', action: '复制', fact: '在本机获取启动命令' } })} :
    fields.A ? ${JSON.stringify(studies)} : fields.winner ? ${JSON.stringify(decision)} :
    { observations: [{ pageId: 'local', desktop: '标题与命令左对齐', narrow: '复制按钮位于命令下方' }], consistency: '中英文标题层级一致。', issues: [] };
  if (fields.observations) {
    assert.equal(process.argv.filter(a => a === '--image').length, 6);
    const { recheck, readings } = JSON.parse(prompt.trim().split('\\n\\n').at(-1));
    response.comparisons = (${comparisons.toString()})(readings);
    if (fs.existsSync(marker)) {
      assert.equal(recheck.findings[0].defect, '按钮过窄');
      assert.ok(Array.isArray(recheck.changed));
    } else assert.equal(recheck, undefined);
    if (!${split} && !fs.existsSync(marker)) {
      response.issues.push({ path: '.appfoundry/prototype/local-desktop.png', defect: '按钮过窄', correction: '增加按钮内边距' });
      fs.writeFileSync(marker,'reviewed');
    }
  }
  fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1], JSON.stringify(response));
  process.exit(0);
}
const json = prompt.includes('Produce finished React 19 source');
const data = json ? {} : JSON.parse(prompt.split('Request data:\\n').at(-1));
const write = (name, content) => fs.writeFileSync('.appfoundry/' + name, typeof content === 'string' ? content : JSON.stringify(content));
const result = { summary: '已完成', questions: [] };
assert.equal(data.styleCatalog, undefined);
assert.equal(data.selectedDesignReferences, undefined);
assert.equal(data.availableMotionPatterns, undefined);
assert.equal(data.visualReferencePrompts, undefined);
if (prompt.includes('AppFoundry design stage')) {
  assert.ok(data.optionalReferences);
  assert.match(data.visualSelection.instructions, /DESIGN[.]md/);
  assert.equal(data.visualSelection.winner, ${split} ? 'B' : 'A');
  assert.equal(data.visualSelection.signature, (${split} ? 'B' : 'A') + ' crop marks');
  write('DESIGN.md', 'Local commands with a compact heading.');
  write('DESIGN-GUIDELINES.md', 'Preserve contrast and text wrapping.');
  write('design-tokens.json', { version:1, color:{background:'#ffffff',text:'#101010',accent:'#153060'},
    typography:{family:'system-ui',sizes:{heading:18}},spacing:{gap:12} });
} else if (prompt.includes('AppFoundry screens stage')) {
  assert.doesNotMatch(data.visualSelection.instructions, /DESIGN[.]md/);
  assert.match(data.visualSelection.instructions, /read-only/);
  assert.equal(data.visualSelection.winner, ${split} ? 'B' : 'A');
  assert.match(data.webDesignContract, /primaryAction/);
  write('SCREENS.md', 'Copy the command on this page.');
  assert.match(data.parallelPrototype, /useProduct/);
  write('pages.json', { version:1, prototypeArt:{logo:null,visuals:[]}, pages:[{id:'local',title:'本地启动',route:'/',surface:'product',platform:'web',
    ...(${split} && {prototypeModel:'{command:string}'}),
    flowIds:['local-start'],states:['default'],primaryAction:'复制',...${JSON.stringify(copyPlan)}}] });
} else if (prompt.includes('AppFoundry contracts stage')) {
  assert.match(data.reactHandoff, /src\\/approved/);
  assert.equal(data.visualAcceptance, undefined);
  assert.deepEqual(data.requiredUiSurfaces.groups, [{platform:'web',surface:'product',pageIds:['local']}]);
  write('INTERFACES.md','All reading and copying is local.');
  write('ACCEPTANCE.md','Confirm the command, language and privacy.');
  write('implementation.json',{version:1,frontend:['src'],backend:[]});
  write('openapi.json',{openapi:'3.1.0',info:{title:'Local',version:'1'},paths:{}});
  write('fixtures.json',{version:1,operations:{}});
  write('architecture.json',{version:1,components:[{id:'local',type:'web',responsibility:'Display the command'}],
    targets:[{platform:'web',componentId:'local',workspace:'.',stack:'React',build:'vite build',deployment:'static files'}],
    adapters:[],decisions:[{id:'local',decision:'Local only',rationale:'No remote data'}],
    uiSurfaces:[{platform:'web',surface:'product',entryFile:'src/main.jsx',tokenSource:'src/approved/theme.css'}]});
  write('acceptance.json',{version:1,cases:[['functional','copy','Copy the visible command'],['security','offline','No requests'],
    ['ui','copy-feedback','Copy confirms the result'],['ui','web-i18n-product','The page translates in place']].map(([kind,id,expected])=>({kind,id,expected,steps:['Open the page'],platform:'web',flowIds:['local-start']}))});
} else if (prompt.includes('AppFoundry integration stage')) {
  assert.match(data.acceptanceContract, /web-e2e/);
  assert.deepEqual(data.snapshotViewports.narrow, { width: 390, height: 844 });
  assert.deepEqual(data.visualSnapshotSchema.locale, ['zh', 'en']);
  assert(new RegExp(data.visualSnapshotSchema.pathPattern).test('test-results/appfoundry/copy-en-desktop.png'));
  assert.match(data.snapshotGuidance, /images.json/);
  assert.match(data.caseBindings, /literal.*parameterized tests/);
  assert.deepEqual(data.caseCheckKinds.copy, ['web-e2e']);
  assert.deepEqual(data.supplementaryBackendCases, []);
  if (data.validationFailure) assert.match(data.validationFailure, /locked installation|Unsupported package manager/);
  write('checks.json', {version:1,install:data.validationFailure ? [] : [{cwd:'.',manager:'unknown'}],
    checks:[{id:'web'}]});
} else if (prompt.includes('AppFoundry backend stage')) {
  assert.deepEqual(data.ownedPaths, []);
} else if (prompt.includes('AppFoundry frontend stage')) {
  assert.equal(data.visualSelection.winner, ${split} ? 'B' : 'A');
  assert.equal(JSON.parse(fs.readFileSync('.appfoundry/acceptance.json','utf8')).interactions[0].caseId, 'copy-feedback');
  assert.ok(fs.existsSync('.appfoundry/motion-audit.mjs'));
  assert.ok(data.approvedReactFiles.includes('src/approved/local.jsx'));
  assert.match(data.routeBindings, /literal relative file path/);
  assert.equal(fs.readFileSync('src/approved/local.jsx','utf8'),fs.readFileSync('.appfoundry/prototype/local.jsx','utf8'));
  if (!${split} && !data.validationFailure) {
    fs.writeFileSync('src/main.jsx','export const pages = import.meta.glob("./approved/*.jsx");');
  } else {
    if (!${split}) assert.match(data.validationFailure, /src.approved.local.jsx.*literal import/);
    fs.writeFileSync('src/main.jsx','import "./approved/theme.css";import LocaleRoot from "./approved/LocaleRoot"; import Local from "./approved/local"; import {createRoot} from "react-dom/client"; createRoot(document.getElementById("root")).render(<LocaleRoot page={Local}/>);');
  }
} else if (json) {
  assert.equal(process.argv[process.argv.indexOf('--sandbox')+1], 'read-only');
  delete result.questions;
  if (prompt.includes('ONLY JS statements')) {
    delete result.summary;
    result.body0 = 'return {command:"npm start"}';
  } else {
    assert.match(prompt, /"visualSelection"/);
    result.css = 'body{font:16px system-ui;color:#141414}button{padding:14px;background:navy;color:white}';
    result.jsx0 = 'export default function Page({locale,...props}){const en=locale==="en";const {command}=useProduct(locale,props);return <main data-af-region="command"><h1>{en?"Start locally":"本地启动"}</h1><p>{command}</p><button data-primary-action>{en?"Copy":"复制"}</button></main>}';
  }
} else if (!data.visualSelfReview) {
  assert.match(data.visualSelection.instructions, /read-only/);
  assert.deepEqual(data.bilingualPrototypePageIds, ['local']);
  fs.mkdirSync('.appfoundry/prototype', {recursive:true});
  assert.match(data.reactPrototype, /React component/);
  write('prototype/_styles.css', '@tailwind utilities; body{background:white;color:#101010;font:16px system-ui}h1{font-size:18px}button{padding:14px;background:#153060;color:white}');
  write('prototype/local.jsx', 'export default function Local({locale}) {const en=locale==="en"; return <main data-af-region="command" className="p-4"><h1>{en?"Start locally":"本地启动"}</h1><p>npm start</p><button data-primary-action>{en?"Copy":"复制"}</button></main>}');
  Object.assign(result,{logoRequested:false,visualAssets:[]});
} else {
  assert.equal(data.visualSelfReview.imageOrder.length, 4);
  if (data.validationFailure) {
    assert.match(data.validationFailure, /按钮过窄/);
    fs.appendFileSync('.appfoundry/prototype/_styles.css', 'button{padding:16px}');
  }
  result.regeneratedVisuals=[];
}
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:820,cached_input_tokens:200,output_tokens:175}}));
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify(result));`, { mode: 0o700 });
  const usage = [];
  const worker = createWorker(store, { home, executeStage: ctx =>
    executeStage({ ...ctx, cli, onModelUsage: event => usage.push(event),
      async onPrototypeDraft(screens) {
        await ctx.onPrototypeDraft(screens);
        const running = await controller.get({ runId });
        assert.equal(running.status, 'running');
        assert.equal(running.artifacts.filter(file => file.draft).length, 4);
        assert.equal(hasReviewScreens(running.artifacts, running.stages.prototype.attempt), false);
      },
    }) });
  if (!split) {
    await worker.tick();
    const draft = await controller.get({ runId });
    assert.equal(draft.status, 'waiting', draft.error);
    assert.equal(draft.stages.design.status, 'waiting');
    assert.equal(draft.directionReview.recommended, 'B');
    assert.equal(draft.directionReview.candidates.length, 3);
    assert.equal(draft.directionReview.candidates[0].images.length, 2);
    assert.equal(draft.artifacts.some(file => file.path === '.appfoundry/DESIGN.md'), false);
    const choose = (choice, expectedAttempt = draft.directionReview.attempt) =>
      dispatchControl(controller, { runId, action: 'review_direction', expectedAttempt, choice });
    await assert.rejects(choose('D'), { status: 400 });
    await assert.rejects(choose('C'), { status: 409 });
    await assert.rejects(choose('A', 2), { status: 409 });
    await assert.rejects(controller.answer({ runId, answers: [] }), { status: 409 });
    const confirmed = await choose('A');
    assert.equal(confirmed.directionReview.choice, 'A');
    await assert.rejects(choose('B'), { status: 409 });
  }
  for (const stage of ['screens', 'prototype', 'prototype']) {
    await worker.tick();
    const run = await controller.get({ runId });
    assert.notEqual(run.status, 'failed', run.error);
    assert.equal(run.currentStage, stage);
  }
  const ready = await controller.get({ runId });
  assert.equal(ready.status, 'waiting');
  assert.equal(ready.artifacts.filter(file => file.kind === 'image' && file.stage === 'prototype' && !file.draft).length, 4);
  assert.equal(ready.artifacts.filter(file => file.kind === 'image' && file.stage === 'design').length, 6);
  assert.ok(ready.artifacts.some(file => file.path === '.appfoundry/visual-review.json'));
  assert.equal(ready.artifacts.filter(file => file.draft).length, split ? 4 : 0);
  // One less author call. The complete split draft proceeds directly to
  // review and the single author corrects a specific independent finding.
  assert.deepEqual(usage.map(item => item.input_tokens), Array(4).fill(820));
  const approved = await controller.review_prototype({ runId, decision: 'approve', expectedAttempt: ready.prototypeReview.attempt });
  assert.equal(approved.currentStage, 'contracts');
  await worker.tick();
  const frozen = await controller.get({ runId });
  assert.equal(frozen.currentStage, 'frontend', frozen.error);
  assert.ok(frozen.planDigest);
  await worker.tick();
  const implemented = (await store.read()).runs[runId];
  assert.equal(implemented.currentStage, 'integration', implemented.error);
  assert.equal(implemented.events.filter(e => e.type === 'frontend-repair').length, split ? 0 : 1);
  assert.equal(implemented.stages.backend.status, 'skipped');
  assert.equal(implemented.parallelCommits, undefined);
  const source = path => execFileSync('git', ['show', implemented.checkpoint + ':' + path],
    { cwd: implemented.workspace, encoding: 'utf8' });
  const visual = JSON.parse(source('.appfoundry/visual-review.json'));
  if (!split) {
    const choice = JSON.parse(source('.appfoundry/visual-choice.json'));
    assert.equal(choice.choice, 'A');
    assert.equal(choice.selectionDigest, implemented.webTasks.selectionDigest);
    assert.equal(JSON.parse(source('.appfoundry/visual-selection.json')).decision.winner, 'B');
    assert.equal(ready.events.filter(e => e.type === 'visual-selected').length, 1);
  }
  assert.deepEqual(visual.issues, []);
  assert.equal(visual.readings.length, 4);
  assert.equal(visual.comparisons.length, 4);
  assert.equal(visual.addressed?.length ?? 0, split ? 0 : 1);
  if (!split) assert(visual.changed.every(path => path.startsWith('.appfoundry/prototype/')));
  assert.equal(source('src/approved/local.jsx'), source('.appfoundry/prototype/local.jsx'));
  assert.equal(source('src/approved/theme.css'), source('.appfoundry/prototype/_tokens.css'));
  assert.match(source('src/main.jsx'), /<LocaleRoot page=\{Local\}/);
  if (split) {
    const calls = usage.length;
    await worker.tick();
    const invalid = await controller.get({ runId });
    assert.equal(invalid.status, 'failed');
    assert.match(invalid.error, /locked installation/);
    assert.equal(invalid.events.filter(e => e.type === 'integration-repair').length, 2);
    assert.equal(usage.length - calls, 3);
    assert.equal(invalid.repairCount, 0);
  }
});
