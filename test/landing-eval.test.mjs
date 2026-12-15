import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { conceptFixture, conceptThread, setConceptMode } from '../test-support/landing-concepts.mjs';
import { focus, studies as directions, decision, reading, comparisons } from '../test-support/visual-studies.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { paths } from '../lib/stage-files.mjs';
import { selectionFiles } from '../lib/visual-selection.mjs';
import { conceptMode, selectedStudies, renderConcepts, validateConceptPlan, withConceptDecisions } from '../lib/landing-concepts.mjs';
import {
  loadLandingPageReferences, loadVisualReferencePrompts,
} from '../lib/design-references.mjs';
import {
  BENCHMARK_CASES, buildComparisonGallery, evalStageEfforts, inspectPromptBudget, runLandingEvalCase, stageSlice,
} from '../lib/landing-eval.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const unavailable = process.platform === 'win32' ? 'Executable fixture requires POSIX.'
  : chromiumUnavailable;

const transparentPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAV0lEQVR4nO3QQQ0AMAgEQbzUFXIwTjXwIk1nkhNwGwEAAAAwdCp7c9v/BRBAAAEEEEAAAQQQQAABBBBAAAEEEEAAAQQQQAABBBBAAAEEEOCHAAAAAMBzLmjH+GrRUYXRAAAAAElFTkSuQmCC',
  'base64',
);

test('subject-relevance rules fit within all prompt and skill byte budgets with zero truncation', async () => {
  const budget = await inspectPromptBudget();
  assert.equal(budget.anyTruncated, false, `Unexpected prompt truncation: ${JSON.stringify(budget)}`);

  const [strategy] = await loadLandingPageReferences('design');
  const [structure] = await loadLandingPageReferences('prototype');
  assert.match(strategy.excerpt, /3-second product recognition/i);
  assert.match(strategy.excerpt, /Product UI Stages/i);
  assert.match(strategy.excerpt, /56–72px/);
  assert.match(strategy.excerpt, /contrasting work surface/i);
  assert.match(structure.excerpt, /Product UI Stages/i);
  assert.match(structure.excerpt, /one step in detail/i);

  const visual = await loadVisualReferencePrompts(['foundation', 'tobLanding', 'tocLanding']);
  assert.match(visual.foundation.excerpt, /3-second product recognition/i);
  assert.match(visual.tobLanding.excerpt, /Product UI Stages/i);
  assert.match(visual.tocLanding.excerpt, /3-second product recognition/i);

  assert.deepEqual(stageSlice('design', 'prototype'), ['design', 'screens', 'prototype']);
  assert.deepEqual(stageSlice('prototype', 'prototype'), ['prototype']);
  assert.throws(() => stageSlice('prototype', 'design'), /Invalid stage range/);
  assert.ok(Object.keys(BENCHMARK_CASES).includes('appfoundry-devtool'));
  assert.equal(BENCHMARK_CASES['ops-approval-workbench'].category, 'tob-product');
  assert.equal(BENCHMARK_CASES['habit-journal-app'].category, 'toc-product');
});

test('visual studies are optional per page and cannot replay an imported decision', t => {
  setConceptMode(t);
  const run = { id: 'current', protocolVersion: 19 };
  const pages = [{ id: 'overview' }, { id: 'details' }];
  const reference = { label: 'Composition', pageIds: ['overview'], prompt: 'A layout study' };
  const catalog = { visualStudies: { runId: run.id, references: [reference] } };
  assert.equal(conceptMode(), 'model');
  assert.deepEqual(selectedStudies(run, {}, pages), []);
  assert.deepEqual(selectedStudies(run, { visualStudies: { runId: run.id, references: [] } }, pages), []);
  assert.deepEqual(selectedStudies(run, catalog, pages), [{ ...reference, number: 1 }]);
  assert.throws(() => selectedStudies(run, catalog, pages.slice(1)), /affected pages/);
  assert.deepEqual(selectedStudies({ ...run, mode: 'incremental', id: 'next' }, catalog, pages), []);
  assert.deepEqual(selectedStudies({ ...run, prototypeReview: { feedback: 'Refine' } }, catalog, pages), []);
  process.env.APPFOUNDRY_VISUAL_CONCEPT = '1';
  assert.equal(conceptMode(run), 'model');
  process.env.APPFOUNDRY_VISUAL_CONCEPT = '0';
  assert.deepEqual(selectedStudies(run, catalog, pages), []);
});

test('optional studies target selected pages and require one decision per PNG', t => {
  setConceptMode(t);
  assert.equal(conceptMode(), 'model');
  process.env.APPFOUNDRY_VISUAL_CONCEPT = '0';
  assert.equal(conceptMode(), 'off');
  process.env.APPFOUNDRY_VISUAL_CONCEPT = 'invalid';
  assert.throws(conceptMode, /must be 0 or 1/);
  const pages = [{ id: 'overview' }, { id: 'pricing' }];
  const plan = (...references) => validateConceptPlan({ references }, pages);
  const first = { label: 'Overview', prompt: 'Long page', pageIds: ['overview'] };
  const second = { label: 'Pricing', prompt: 'Subscription tiers', pageIds: ['pricing'] };
  const third = { ...first, label: 'Hero', prompt: 'Review code changes' };
  const fourth = { ...second, label: 'Narrow', prompt: 'Phone pricing table' };
  assert.equal(plan(first).length, 1);
  assert.throws(() => plan(first, second, third, fourth, first), /four/);
  assert.equal(plan(first, third).length, 2);
  assert.throws(() => plan(first, { ...second, pageIds: ['missing'] }), /affected pages/);
  assert.throws(() => plan(first, { ...second, prompt: ' long  PAGE ' }), /Duplicate/);
  const refs = plan(first, second, third, fourth);
  const schema = { required: ['summary'], properties: { summary: { type: 'string' } } };
  const contract = withConceptDecisions(schema, response => response.summary, refs);
  assert.equal(contract.responseSchema.properties.conceptDecisions.minItems, 4);
  assert.deepEqual(schema.required, ['summary']);
  const notes = ['Use hierarchy', 'Adapt weights', 'Keep diff', 'Skip carousel'];
  assert.throws(() => contract.parseResponse({ conceptDecisions: notes.slice(1) }), /every visual/);
  assert.throws(() => contract.parseResponse({ conceptDecisions: [...notes.slice(1), ' '] }), /every visual/);
  assert.equal(contract.parseResponse({ summary: 'Done', conceptDecisions: notes }), 'Done');
  assert.deepEqual(refs.map(ref => ref.decision), notes);
});

test('landing reference generation fails closed on repeated images, retaining the first successful image', async t => {
  const home = await mkdtemp(join(tmpdir(), 'concept-duplicate-'));
  const prior = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
    await rm(home, { recursive: true, force: true });
  });
  await conceptFixture(home, [transparentPng, transparentPng]);
  const saved = [];
  const call = async (pass, options, details) => {
    assert.equal(pass, 'concept-image');
    options.onThreadStarted(conceptThread(details.reference - 1));
    return { questions: [] };
  };
  await assert.rejects(renderConcepts(validateConceptPlan({ references: ['Desktop', 'Phone'].map(label => ({
    label, prompt: label + ' layout for pricing', pageIds: ['home'],
  })) }, [{ id: 'home' }]), call, undefined, undefined, ref => saved.push(ref)), /Duplicate visual reference PNG/);
  assert.deepEqual(saved.map(ref => ref.number), [1]);
});

test('eval flags validate stage settings and show the effective dry-run plan', () => {
  const cli = join(repoRoot, 'bin/eval-landing.mjs');
  const dryRun = (...args) => spawnSync(process.execPath, [cli, '--dry-run', ...args], { encoding: 'utf8' });
  const plan = dryRun('--effort', 'low', '--stage-effort', 'screens=medium,prototype=xhigh', '--no-self-review');
  assert.equal(plan.status, 0);
  assert.match(plan.stdout, /"design":"low","screens":"medium","prototype":"xhigh"/);
  assert.match(plan.stdout, /self-review: false/);
  assert.match(plan.stdout, /Workflow: relaxed /);
  assert.match(plan.stdout, /Protocol: 34/);
  assert.match(dryRun('--protocol', '33').stdout, /Protocol: 33/);
  assert.equal(dryRun('--protocol', '32').status, 1);
  assert.equal(dryRun('--protocol', '34', '--from', 'prototype').status, 1);
  assert.match(dryRun('--to', 'design').stdout, /Optional landing study before A\/B\/C HTML rendering/);
  assert.equal(dryRun('--workflow', 'legacy').status, 1);
  assert.equal(dryRun('--workflow', 'unknown').status, 1);
  for (const value of ['screen=low', 'design=typo', 'design=low,design=high', 'screens=']) {
    assert.equal(dryRun('--stage-effort', value).status, 1);
  }
  assert.throws(() => evalStageEfforts(['prototype'], 'typo'), /Invalid eval effort/);
});

test('a failed CLI call preserves sanitized timing evidence without adding a result to the gallery', async t => {
  const outputRoot = await mkdtemp(join(tmpdir(), 'appfoundry-failed-eval-'));
  t.after(() => rm(outputRoot, { recursive: true, force: true }));
  const missing = 'sk-1234567890abcdefghijklmnop';
  await assert.rejects(runLandingEvalCase({
    caseId: 'appfoundry-devtool', outputRoot, repoRoot, cli: join(outputRoot, missing),
  }), /ENOENT/);
  const [runId] = await readdir(outputRoot);
  const json = await readFile(join(outputRoot, runId, 'eval-failure.json'), 'utf8');
  assert.ok(!json.includes(missing));
  const report = JSON.parse(json);
  assert.equal(report.failedStage, 'design');
  assert.deepEqual(report.completedStages, []);
  assert.equal(report.modelCalls[0].failed, true);
  assert.equal(report.modelCalls[0].pass, 'content-plan');
  assert.ok(report.failedStageSeconds >= report.modelCalls[0].seconds);
  assert.equal(report.seedTree, execFileSync('git', ['rev-parse', 'eval-seed^{tree}'],
    { cwd: join(outputRoot, report.repoDir), encoding: 'utf8' }).trim());
  assert.equal((await buildComparisonGallery(outputRoot)).count, 0);
});

test('landing eval runs design->prototype, replays single-stage prototype A/B from checkpoint, and builds compare.html', {
  skip: unavailable,
}, async (t) => {
  const prevHome = process.env.CODEX_HOME;
  const root = await mkdtemp(join(tmpdir(), 'appfoundry-landing-eval-'));
  const codexHome = join(root, 'codex-home');
  const outputRoot = join(root, 'eval-out');
  process.env.CODEX_HOME = codexHome;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevHome;
    await rm(root, { recursive: true, force: true });
  });

  const threadA = '11111111-1111-4111-8111-111111111111';
  const threadB = '22222222-2222-4222-8222-222222222222';
  for (const tid of [threadA, threadB]) {
    const dir = join(codexHome, 'generated_images', tid);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '01-logo.png'), transparentPng);
  }

  setConceptMode(t);
  const secondPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAo0lEQVR4nO3QwQmAQBAEwc3lsjIcEz+DkKNA+1HfYeiZmf1z/IDGD2j8gMYPaPyAxg9o/IDGD2j8gMYPaPyAxg9o/IDGD2j8gPZuYN0XVYACFKAABShAAQpQgAIUoAAFKEABClCAAhSgAAUoQAEKUIACFKAABShAAc4H+AB+QOMHNH5A4wc0fkDjBzR+QOMHNH5A4wc0fkDjBzR+QOMHNH6AegB69O0eyNtj5wAAAABJRU5ErkJggg==','base64');
  const studies = await conceptFixture(codexHome, [transparentPng, secondPng]);
  const variantFile = join(root, 'variant.json');
  const cliPath = join(root, 'stub-cli.cjs');
  await writeFile(cliPath, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const outPath = args[args.indexOf('--output-last-message') + 1];
${studies}
if (schema.properties.flowId || schema.properties.A || schema.properties.winner) {
  assert.ok(args.includes('read-only') && !args.includes('image_generation'));
  if (schema.properties.winner) assert.ok(args.filter(arg => arg === '--image').length >= 6);
  const result = schema.properties.flowId ? ${JSON.stringify(focus)} : schema.properties.A ? ${JSON.stringify(directions)} : ${JSON.stringify(decision)};
  if (schema.properties.artStudy) result.artStudy = { mode:'interface',reason:'Keep the code sample as native text.',prompt:'' };
  fs.writeFileSync(outPath, JSON.stringify(result));
  process.exit(0);
}
if (schema.properties.firstSeen) {
  assert.deepEqual(fs.readdirSync('.'), ['view.png']);
  fs.writeFileSync(outPath, JSON.stringify(${JSON.stringify(reading)}));
  process.exit(0);
}
if (schema.properties.observations) {
  assert.ok(args.includes('read-only'));
  const files = args.flatMap((arg,i) => arg === '--image' ? [require('node:path').basename(args[i+1])] : []);
  assert.deepEqual(files.slice(-2), ['visual-b-desktop.png', 'visual-b-narrow.png']);
  assert.ok(files.some(file => file.startsWith('landing-desktop')));
  assert.ok(files.some(file => file.startsWith('landing-narrow')));
  fs.writeFileSync(outPath, JSON.stringify({
    comparisons: (${comparisons.toString()})(JSON.parse(prompt.trim().split('\\n\\n').at(-1)).readings).map(r=>({...r,hierarchy:'clear'})),
    observations: [{ pageId: 'landing', desktop: '标题与操作在首屏', narrow: '操作位于标题下方' }],
    consistency: '双语标题层级一致', issues: [],
  }));
  process.exit(0);
}
if (schema.properties.sections) {
  assert.ok(args.includes('read-only') && !args.includes('image_generation'));
  assert.match(prompt, /Plan landing content before visual design/);
  fs.writeFileSync(outPath, JSON.stringify({ audience: '工程师', problem: '谁来验收', position: '提前定义标准', nextStep: '启动',
    sections: [{ id: 'review', question: '能否交付？', heading: '检查和交付', copy: '独立审查会阻止不符合要求的交付。',
      source: '.appfoundry/PRODUCT.md', excerpt: '独立审查仍有 8 项阻塞', treatment: '图库试点' }] }));
  process.exit(0);
}
const variantData = JSON.parse(fs.readFileSync(${JSON.stringify(variantFile)}, 'utf8'));
const singleStudy = variantData.variant === 'single-study';
if (singleStudy) {
  refs.splice(1);
  assert.match(prompt, /"visualSelection"/);
  const images = args.flatMap((arg,i) => arg === '--image' ? [args[i+1]] : []);
  assert.deepEqual(images.slice(-2).map(file => require('node:path').basename(file)), ['visual-b-desktop.png', 'visual-b-narrow.png']);
}
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
if (prompt.includes('AppFoundry screens stage')) assert.match(data.landingMotion, /motionPlan/);
if (data.pagesToPrototype) assert.match(data.landingMotion, /data-af-scene/);
if (data.pagesToPrototype && data.visualConcepts) inspectConcepts(data);
if (data.pagesToPrototype && !data.visualConcepts) assert(!schema.required.includes('conceptDecisions'));
assert.match(data.landingContent, /LANDING-CONTENT.md/);
if (data.pagesToPrototype) assert.match(data.landingContent, data.visualSelfReview ? /section by section/ : /visitor questions/);
if (prompt.includes('AppFoundry screens stage')) assert.match(data.landingContent, /section IDs/);

if (data.visualSelfReview) {
  assert.match(data.visualSelfReview.instructions, /3-second product subject relevance/i);
  assert.ok(data.visualSelfReview.diagnostics.some(d => d.findings.some(f => f.code === 'hero-artifact')));
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Reviewed subject relevance and layout.', questions: [] }));
  process.exit(0);
}

if (prompt.includes('AppFoundry design stage')) {
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.match(data.landingPageReferences[0].excerpt, /contrasting work surface/i);
  fs.mkdirSync('.appfoundry', { recursive: true });
  fs.writeFileSync('.appfoundry/DESIGN.md', '# Design\\nSoft industrial dark theme.');
  fs.writeFileSync('.appfoundry/DESIGN-GUIDELINES.md', '# Guidelines\\nAccessible targets.');
  fs.writeFileSync('.appfoundry/design-tokens.json', JSON.stringify({
    version: 1,
    meta: { styleId: 'soft-industrial', motionStyleId: 'staggered-motion', theme: 'dark', density: 'comfortable' },
    color: {
      background: '#0C0F12', surface: '#14191E', surfaceSubtle: '#1C232A', text: '#F4F2ED', textMuted: '#A5B0BA',
      border: '#28323C', borderControl: '#62717F', accent: '#E86D38', onAccent: '#120B08', focus: '#78B7FF',
      successText: '#6FE3AD', successBg: '#122C22', warningText: '#F5C469', warningBg: '#2E2311',
      dangerText: '#FF8A8E', dangerBg: '#33171A',
    },
    typography: {
      family: 'system-ui, sans-serif',
      sizes: { caption: 13, body: 16, section: 32, heading: 56 },
      lineHeights: { caption: 1.45, body: 1.65, section: 1.2, heading: 1.15 },
      measure: '60ch',
      locales: { zh: { bodyLineHeight: 1.7 }, en: { bodyLineHeight: 1.6 } },
    },
    spacing: { sm: 8, md: 16, lg: 32 },
    motion: {
      duration: { fast: 100, normal: 180, panel: 260 },
      easing: { standard: 'ease', enter: 'ease-out', exit: 'ease-in' },
      reducedMotion: 'static',
      patterns: ['hero-choreography', 'interactive-showcase'],
    },
  }, null, 2));
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Authored design tokens.', questions: [] }));
  process.exit(0);
}

if (data.pagesToPrototype) {
  assert.match(data.landingPageReferences[0].excerpt, /compact diff, a terminal transcript or a build result/i);
  assert.match(data.webPrototypeLanguage, /data-locale-switcher/);
  assert.match(prompt, /name: design-library/);
  assert.match(prompt, /"visualSelection"/);
  assert.ok(args.includes('--image'));
  for (const key of ['referenceLookup', 'selectedDesignReferences', 'visualReferencePrompts', 'visualArtDirection']) {
    assert.equal(data[key], undefined);
  }
  const { threadId: tid, variant } = variantData;
  assert.ok(args.includes('model_reasoning_effort="' + (variant === 'baseline' || singleStudy ? 'medium' : 'low') + '"'));
  console.log(JSON.stringify({ type: 'thread.started', thread_id: tid }));
  fs.mkdirSync('.appfoundry/prototype', { recursive: true });
  fs.writeFileSync('.appfoundry/prototype/_styles.css', ':root{--bg:#0C0F12;--ink:#F4F2ED;--accent:#E86D38;--on:#120B08;} body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui;padding:24px;} h1{font-size:40px;margin:0 0 12px;} nav a{color:inherit} a[data-primary-action]{display:inline-block;padding:12px 20px;background:var(--accent);color:var(--on);text-decoration:none;font-weight:700;}');
  const commands = ${JSON.stringify(BENCHMARK_CASES['appfoundry-devtool'].quickstartCommands)};
  const setup = '<section id="start"><h2>Setup</h2><code style={{overflowWrap:"anywhere"}}>{' + JSON.stringify(commands) + '.map(command=><div key={command}>{command}</div>)}</code></section>';
  const body = variant === 'repeated-link' ? '{en ? <><section id="start">Commands pending.</section><section><a href="landing.html#workflow" hrefLang="zh-CN">中文</a></section></> : ' + setup + '}' : setup;
  const jsx = 'export default function Page({locale,setLocale}) { const en = locale === "en"; return <><header><img src="/brand/logo.png" width="28" height="28" alt="AppFoundry"/><nav data-locale-switcher><button onClick={()=>setLocale("zh-CN")}>中文</button> <button onClick={()=>setLocale("en")}>English</button></nav></header><main><h1>{en ? "Freeze the spec first" : "先冻结规格再交付"} (' + variant + ')</h1><p>Product UI stage preview for Codex pipeline.</p><a href="#start" data-primary-action>{en ? "Set up locally" : "查看本机启动"}</a>' + body + '</main></> }';
  fs.writeFileSync('.appfoundry/prototype/landing.jsx', data.visualConcepts && !singleStudy ? jsx : jsx.replace(/<img[^>]+>/, 'AppFoundry'));
  // Intentionally return visualAssets: [] for a devtool using layered Product UI Stages
  fs.writeFileSync(outPath, JSON.stringify({ summary: 'Built layered Product UI stage (' + variant + ').', questions: [], ...(data.visualConcepts && {conceptDecisions:['Use rhythm','Use layout'].slice(0, refs.length)}), logoRequested: !!data.visualConcepts && !singleStudy, visualAssets: [] }));
  process.exit(0);
}

// screens stage
const objective = prompt.split('\\nRequest data:\\n')[0];
assert.match(objective, /webDesignContract/);
assert.match(data.webDesignContract, /primaryAction/);
assert.ok(args.includes('model_reasoning_effort="medium"'));
fs.mkdirSync('.appfoundry', { recursive: true });
fs.writeFileSync('.appfoundry/SCREENS.md', '# Screens\\nLanding page.');
fs.writeFileSync('.appfoundry/pages.json', JSON.stringify({
  version: 1,
  ...((singleStudy || variantData.variant === 'baseline') && {visualStudies: {runId: data.studyPlan.runId,
    references: refs.map(({label,prompt})=>({pageIds:['landing'],label,prompt}))}}),
  pages: [{
    id: 'landing', title: 'Landing', route: '/', platform: 'web', surface: 'landing',
    visualReferenceAudience: 'tob', flowIds: ['evaluate-and-start-local', 'switch-landing-locale'],
    states: ['default'], layoutArchetype: 'editorial-landing',
    motionPlan: { steps: [], staticReason: 'This fixture shows a stationary setup transcript.' },
    primaryFocalPoint: 'Layered AppFoundry workbench UI stage', primaryAction: '查看本机启动',
    hierarchy: { p0: ['Headline', 'Primary CTA', 'Product UI Stage'], p1: ['Workflow'], p2: ['Footer'] },
    transitions: [{ pattern: 'none', reason: 'Single-page landing' }],
    sectionChoreography: [
      { section: 'hero', pattern: 'hero-choreography' },
      { section: 'demo', pattern: 'interactive-showcase' },
    ],
  }],
  changedPageIds: ['landing'],
}, null, 2));
fs.writeFileSync(outPath, JSON.stringify({ summary: 'Authored screens catalog.', questions: [] }));
`, { mode: 0o700 });

  // Run A: full fast path design -> screens -> prototype
  await writeFile(variantFile, JSON.stringify({ threadId: threadA, variant: 'baseline' }));
  const runA = await runLandingEvalCase({
    protocolVersion: 33,
    caseId: 'appfoundry-devtool',
    label: 'baseline',
    fromStage: 'design',
    toStage: 'prototype',
    effort: 'medium',
    stageEfforts: { design: 'high' },
    outputRoot,
    repoRoot,
    cli: cliPath,
  });
  assert.deepEqual(runA.stages, ['design', 'screens', 'prototype']);
  assert.equal(runA.selfReview, true);
  assert.deepEqual(runA.modelCalls.map(call => call.pass), ['content-plan', 'visual-focus', 'visual-studies', 'visual-judge',
    'generation', 'generation', 'concept-image', 'concept-image', 'generation', 'self-review', ...Array(4).fill('visual-glance'), 'visual-consistency']);
  assert.equal(runA.workflow, 'relaxed');
  assert.equal(runA.landingConceptsEnabled, true);
  assert.equal(runA.concepts.length, 2);
  assert.deepEqual(runA.concepts.map(ref=>ref.decision), ['Use rhythm','Use layout']);
  for (const ref of runA.concepts) {
    assert.deepEqual(await readFile(join(outputRoot,ref.path)), execFileSync('git', ['-C',join(outputRoot,runA.repoDir),'show','eval-after-prototype:'+ref.checkpointPath]));
  }
  assert.deepEqual(runA.modelCalls.find(c => c.conceptAttachments).conceptAttachments.map(r=>r.position), [1,2]);
  assert.deepEqual(runA.modelCalls.find(c => c.pass === 'self-review').conceptAttachments.map(r=>r.position), [7,8]);
  assert.equal(runA.readability.errors, 0);
  assert.equal(runA.visuals.length, 0);
  assert.equal(runA.visualMediumAligned, true);
  assert.deepEqual(runA.motion.patterns, ['hero-choreography', 'interactive-showcase']);
  assert.equal(runA.motion.audit.errors, 0);
  assert.equal(runA.motion.audit.reduced.errors, 0);
  assert.ok(runA.screenshots['desktop-zh']);
  assert.ok(runA.screenshots['narrow-en']);

  // Run B: single-stage controlled A/B replay (--from prototype --seed <runA repo>)
  const baselineRepo = join(outputRoot, runA.repoDir);
  const baselineHead = execFileSync('git', ['-C', baselineRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const linkedSeed = join(root, 'linked-seed');
  execFileSync('git', ['-C', baselineRepo, 'worktree', 'add', '-q', '--detach', linkedSeed, 'eval-after-screens']);
  await writeFile(variantFile, JSON.stringify({ threadId: threadB, variant: 'variant-b' }));
  const runB = await runLandingEvalCase({
    label: 'variant-b',
    fromStage: 'prototype',
    toStage: 'prototype',
    seedDir: linkedSeed,
    effort: 'medium',
    stageEfforts: { prototype: 'low' },
    selfReview: false,
    outputRoot,
    repoRoot,
    cli: cliPath,
  });
  assert.deepEqual(runB.stages, ['prototype']);
  assert.equal(runB.caseId, runA.caseId);
  assert.equal(execFileSync('git', ['-C', baselineRepo, 'rev-parse', 'eval-after-prototype'], { encoding: 'utf8' }).trim(), baselineHead);
  assert.equal(execFileSync('git', ['-C', linkedSeed, 'status', '--porcelain'], { encoding: 'utf8' }), '');
  assert.equal(runB.seedCommit, execFileSync('git', ['-C', join(outputRoot, runA.repoDir), 'rev-parse', 'eval-after-screens'], { encoding: 'utf8' }).trim());
  assert.deepEqual(runB.stageEfforts, { prototype: 'low' });
  assert.equal(runB.selfReview, false);
  assert.equal(runB.workflow, 'relaxed');
  assert.equal(runB.conceptMode, 'model');
  assert.equal(runB.landingConceptsEnabled, false);
  assert.equal(runB.logoPath, null);
  assert.deepEqual(runB.visuals, []);
  assert.deepEqual(runB.concepts, []);
  assert.deepEqual(runB.modelCalls.map(call => call.pass), ['generation']);
  assert.equal(runB.modelCalls[0].conceptAttachments, undefined);
  assert.equal(runB.readability.views, 6);
  assert.equal(runB.readability.errors, 0);
  assert.equal(runB.motion.audit.views, 6);
  assert.equal(runB.style?.styleId, 'soft-industrial');
  const jsxB = await readFile(join(outputRoot, runB.repoDir, '.appfoundry/prototype/landing.jsx'), 'utf8');
  assert.match(jsxB, /\(variant-b\)/);

  await t.test('an ignored, untagged seed preserves only the required evidence across two replays', async () => {
    const untagged = join(root, 'untagged');
    const outputRoot = join(root, 'reseeded');
    await cp(join(linkedSeed, '.appfoundry'), join(untagged, '.appfoundry'), { recursive: true });
    await writeFile(join(untagged, '.gitignore'), '.appfoundry/\n');
    const unrelated = '.appfoundry/unrelated.txt';
    await writeFile(join(untagged, unrelated), 'Not an evaluation artifact.');
    const replay = (seedDir, label) => runLandingEvalCase({
      caseId: runA.caseId, label, fromStage: 'prototype', toStage: 'prototype', seedDir,
      effort: 'medium', stageEfforts: { prototype: 'low' }, selfReview: false, outputRoot, repoRoot, cli: cliPath,
    });
    const imported = await replay(untagged, 'import');
    const checkpoint = join(outputRoot, imported.repoDir);
    const files = execFileSync('git', ['-C', checkpoint, 'ls-tree', '-r', '--name-only', 'eval-after-screens'],
      { encoding: 'utf8' }).split('\n');
    for (const file of [paths.webBehavior, paths.webCompositions, paths.webTrials, ...selectionFiles.map(([file]) => file)]) {
      assert.ok(files.includes(file), file);
    }
    assert.ok(!files.includes(unrelated));
    const repeated = await replay(checkpoint, 'repeat');
    assert.equal(repeated.seedCommit, imported.seedCommit);
    assert.equal(repeated.readability.views, 6);
    assert.equal(repeated.readability.errors, 0);
  });

  // Build side-by-side comparison gallery containing both runs
  const { galleryPath, count } = await buildComparisonGallery(outputRoot);
  assert.equal(count, 2);
  const galleryHtml = await readFile(galleryPath, 'utf8');
  assert.match(galleryHtml, /"label":"baseline"/);
  assert.match(galleryHtml, /"label":"variant-b"/);
  assert.match(galleryHtml, /medium:/);
  assert.match(galleryHtml, /构图参考/);
  assert.match(galleryHtml, /motion:/);
  assert.match(galleryHtml, /First draft/);

  await writeFile(variantFile, JSON.stringify({ threadId: threadB, variant: 'single-study' }));
  const single = await runLandingEvalCase({
    protocolVersion: 33,
    caseId: 'appfoundry-devtool', label: 'single-study', fromStage: 'design', toStage: 'prototype',
    effort: 'medium', stageEfforts: { design: 'high' }, selfReview: true, outputRoot, repoRoot, cli: cliPath,
  });
  assert.deepEqual(single.modelCalls.map(call => call.pass), ['content-plan', 'visual-focus', 'visual-studies', 'visual-judge', 'generation', 'generation', 'concept-image', 'generation', 'self-review', ...Array(4).fill('visual-glance'), 'visual-consistency']);
  assert.deepEqual(JSON.parse(await readFile(join(outputRoot, single.repoDir, '.appfoundry/visual-review.json'), 'utf8')).issues, []);
  assert.deepEqual(single.landingContent.sectionIds, ['review']);
  assert.match(await readFile(join(outputRoot, single.landingContent.path), 'utf8'), /独立审查仍有 8 项阻塞/);
  assert.equal(single.landingConceptsEnabled, true);
  assert.deepEqual(single.concepts.map(ref => ref.decision), ['Use rhythm']);
  assert.equal(single.logoPath, null);
  assert.deepEqual(single.visuals, []);
  assert.equal(single.readability.errors, 0);

  await writeFile(variantFile, JSON.stringify({ threadId: threadB, variant: 'repeated-link' }));
  const failedDraft = spawnSync(process.execPath, [join(repoRoot, 'bin/eval-landing.mjs'),
    '--seed', join(outputRoot, runA.repoDir), '--from', 'prototype', '--out', outputRoot,
    '--stage-effort', 'prototype=low', '--no-self-review', '--label', 'repeated-link'],
  { encoding: 'utf8', env: { ...process.env, CODEX_BIN: cliPath, APPFOUNDRY_VISUAL_CONCEPT: '0' } });
  assert.equal(failedDraft.status, 1, failedDraft.stdout + failedDraft.stderr);
  assert.match(failedDraft.stdout, /concepts=0 \| visuals=0/);
  const failedRepo = failedDraft.stdout.match(/checkpoint repo \(for --seed replay\): (.+)/)?.[1];
  assert.ok(failedRepo, failedDraft.stderr);
  const manifest = JSON.parse(await readFile(join(failedRepo, '..', 'eval-result.json'), 'utf8'));
  assert.equal(manifest.selfReview, false);
  assert.equal(manifest.concepts.length, 0);
  assert.deepEqual(manifest.modelCalls.map(call => call.pass), ['generation']);
  assert.ok(manifest.readability.errors > 0);
  const audit = JSON.parse(await readFile(join(failedRepo, '.appfoundry/prototype/readability.json'), 'utf8'));
  const findings = audit.diagnostics.flatMap(entry => entry.findings.map(item => item.code));
  for (const code of ['quickstart-destination', 'locale-switcher-placement']) assert.ok(findings.includes(code), code);
  assert.equal(manifest.motion.audit.views, 6);
  await assert.rejects(runLandingEvalCase({ caseId: 'solstice-roasters', seedDir: baselineRepo, outputRoot, repoRoot }),
    /differs from requested case/);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const same = { caseId: 'appfoundry-devtool', protocolVersion: 33, label: 'collision', toStage: 'design', effort: 'high', cli: cliPath, outputRoot, repoRoot };
  const twins = await Promise.all([runLandingEvalCase(same), runLandingEvalCase(same)]);
  assert.equal(twins[0].createdAt, twins[1].createdAt);
  assert.notEqual(twins[0].repoDir, twins[1].repoDir);
  assert.ok(twins.every(result => existsSync(join(outputRoot, result.repoDir, '..', 'eval-result.json'))));
  assert.ok(existsSync(join(outputRoot, manifest.screenshots['narrow-en'])));
});
