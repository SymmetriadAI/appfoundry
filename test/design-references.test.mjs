import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import {
  optionalDesignGuidance, loadSelectedDesignReferences, loadDesignReferences, loadLandingPageReferences, loadStyleLibraryCatalog, loadUiSkillReferences,
  loadMotionStyleMatrix, loadVerificationSkillReferences, loadVisualArtDirection, lookupDesignReferences,
} from '../lib/design-references.mjs';
import { designQuery, designSurfaces, termMatcher } from '../lib/design-intent.mjs';
import { BENCHMARK_CASES } from '../lib/landing-eval.mjs';
import { modelForPass } from '../lib/catalog.mjs';
import { benchmarkRequest } from '../lib/web-benchmark.mjs';
import stylesCatalog from '../docs/design-guidelines/style-library/catalog.json' with { type: 'json' };
import referenceLibrary from '../docs/design-guidelines/reference-library.json' with { type: 'json' };
import { paths } from '../lib/stage-files.mjs';
import { validateTokens } from '../lib/stage-validation.mjs';
import { executeStage } from '../lib/stages.mjs';

test('a public search homepage uses product guidance even when it appears in Given', async () => {
  const text = 'A visitor is on the public homepage. Choose stations and search for trains.';
  assert.deepEqual(designSurfaces(text), ['product']);
  assert.deepEqual(designSurfaces(text.replace('homepage', 'home page')), ['product']);
  for (const pass of ['build', 'visual-review', 'verify']) {
    const skills = async query => (await optionalDesignGuidance(query, pass, { includeLibrary: false })).skills.map(s => s.source);
    const actual = await skills(text);
    assert.deepEqual(actual, await skills(text.replace('public homepage', 'homepage')));
    assert.ok(!actual.some(path => path.includes('landing-page-design')));
  }
  assert.deepEqual(designSurfaces('Public marketing homepage'), ['landing']);
  assert.deepEqual(designSurfaces('Brand home page and an authenticated workspace'), ['landing', 'product']);
  assert.deepEqual(designSurfaces('No promotional homepage. Search only.'), ['product']);
});

test('direct guidance carries local craft, motion and UI examples through review without forcing a style', async () => {
  const query = 'AppFoundry 开发者工具落地页 Git 代码 Codex AI verification 交互式演示';
  const build = await optionalDesignGuidance(query, 'build');
  const sources = build.skills.map(item => item.source);
  assert.deepEqual(sources, ['minimal-frontend/SKILL.md', 'motion-design/SKILL.md', 'landing-page-design/SKILL.md']);
  assert.match(build.skills[0].excerpt, /Preserve artwork and motion/);
  assert.ok(build.skills.every(item => !item.excerpt.includes('[Excerpt shortened]')));
  assert.ok(build.benchmarks.some(item => item.title === 'Cursor' && item.motionNotes.includes('step-through')));
  assert.ok(build.patterns.some(item => item.id === 'interactive-showcase' && item.reducedMotion));
  assert.equal(build.images.length, 2);
  const [editor] = build.benchmarks;
  assert.deepEqual([editor.caseId, editor.image, editor.detailImage], ['cursor-ai-editor-code-demo', 1, 2]);
  assert.deepEqual(build.images.map(file => basename(file)), [editor.caseId + '.webp', editor.caseId + '-detail.webp']);
  assert.deepEqual(build.styleIds, []);
  assert.ok(editor.target.matches.includes('codex'));
  const product = await optionalDesignGuidance('A private task dashboard with modal dialogs', 'build');
  assert.equal(product.skills.length, 2);
  assert.ok(product.patterns.some(item => item.id === 'overlay-enter-exit'));
  assert.ok(!product.patterns.some(item => item.id === 'hero-choreography'));
  for (const pass of ['visual-review', 'revision', 'debug', 'verify']) {
    const guidance = await optionalDesignGuidance(query, pass);
    assert.match(guidance.skills[1].excerpt, /Replay rapid input/);
    assert.ok(!guidance.images?.length);
  }
});

test('build guidance pairs the task with its own image and labels any explicit style separately', async () => {
  const { benchmarks, images, methods, styleIds, ...context } = await optionalDesignGuidance('像素手账', 'build');
  const [journal] = benchmarks;
  const original = referenceLibrary.benchmarks.flatMap(b => b.cases).find(row => row.id === journal.caseId);
  for (const key of ['task', 'compositionNotes', 'visualCraftNotes', 'avoidWhen']) assert.equal(journal[key], original[key]);
  assert.equal(journal.image, 1);
  assert.ok(images[0].endsWith(join('case-images', 'product', original.id + '.webp')));
  assert.deepEqual(styleIds, ['pixel-art-retro-arcade']);
  assert.equal(methods[0].image, 2);
  assert.ok(images[1].endsWith(join('style-library', 'images', styleIds[0] + '.webp')));
  assert.doesNotMatch(JSON.stringify({ benchmarks, methods, ...context }), /\.webp|\/Users\/|\/tmp\//);
  const calendar = await optionalDesignGuidance('酒店房态日历', 'build');
  assert.deepEqual(calendar.images.map(file => basename(file)), ['airbnb-stays-dates.webp']);
  assert.deepEqual(calendar.styleIds, []);
  const style = await optionalDesignGuidance('瑞士网格', 'build');
  assert.deepEqual(style.benchmarks, []);
  assert.deepEqual(style.images.map(file => basename(file)), ['swiss.webp']);
  assert.equal(style.methods[0].image, 1);
});

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'appfoundry-design-references-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('the bundled design index and selection guides load from the repository in English', async () => {
  const [style, index] = await loadDesignReferences();
  const [motion] = await loadMotionStyleMatrix();
  assert.equal(index.title, 'Interface and motion references');
  assert.match(index.excerpt, /Minimal Frontend/);
  assert.match(index.excerpt, /third-party credits/);
  for (const guide of [style, index, motion]) {
    assert.ok(guide.excerpt.includes(guide.title));
    assert.doesNotMatch(guide.excerpt, /\p{Script=Han}|\[Excerpt shortened\]/u);
  }
});

test('the design prompt receives a bounded selection of style and motion references', async (t) => {
  const directory = await temporaryDirectory(t);
  await mkdir(join(directory, 'unlisted'));
  await writeFile(join(directory, 'INDEX.md'), '# 参考索引\n设计来源及署名。\n' + '设计约束'.repeat(9_000));
  await writeFile(join(directory, 'style-selection.md'), '# Choosing an interface style\nChoose visual hierarchy for the main task.');
  await writeFile(join(directory, 'unlisted', 'unrelated.md'), '# 未登记资料不进入上下文');
  const references = await loadDesignReferences(directory);
  assert.equal(references[0].title, 'Choosing an interface style');
  assert.match(references[0].excerpt, /Choose visual hierarchy/);
  assert.equal(references[1].title, '参考索引');
  assert.ok(references.every(({ source, excerpt }) => source.endsWith('.md') && !excerpt.includes('\uFFFD')));
  assert.equal(references.length, 2);
  assert.match(references[1].excerpt, /Excerpt shortened/);
  assert.ok(references.reduce((size, { excerpt }) => size + Buffer.byteLength(excerpt), 0) <= 7_500);
});

test('the style library catalog loads a compact, bounded index of UI and motion styles', async (t) => {
  const catalog = await loadStyleLibraryCatalog();
  assert.equal(catalog.source, 'style-library/catalog.json');
  assert.equal(catalog.title, 'AppFoundry 设计库索引');
  assert.match(catalog.excerpt, /## UI Styles \(26\)/);
  assert.match(catalog.excerpt, /## Motion Styles \(15\)/);
  assert.match(catalog.excerpt, /- minimalism \(Minimalism \/ 极简主义, functional\):/);
  assert.match(catalog.excerpt, /- functional-motion \(Minimal \/ Functional Motion \/ 极简功能动效, interaction\):/);
  assert.ok(!catalog.excerpt.includes('[Excerpt shortened]') && !catalog.excerpt.includes('\uFFFD'));
  assert.ok(Buffer.byteLength(catalog.excerpt) <= 27_000);
  assert.match(catalog.excerpt, /warm-minimalism: App heading ChillRoundM.*Landing: H1\/H2 ChillRoundM/);
  assert.match(catalog.excerpt, /playful-memphis-whimsical: App heading Smiley Sans.*Landing: H1 Smiley Sans.*H2 MiSans/);
  assert.doesNotMatch(catalog.excerpt, /Motion example heading/);

  const directory = await temporaryDirectory(t);
  const source = join(directory, 'outside.json');
  await writeFile(source, '[]');
  await mkdir(join(directory, 'style-library'));
  await symlink(source, join(directory, 'style-library', 'catalog.json'));
  await assert.rejects(loadStyleLibraryCatalog(directory), /Design reference must be a regular file/);
});

test('landing references provide stage-specific material and exclude the skill style list', async () => {
  const [[strategy], [sections], [checks]] = await Promise.all(
    ['design', 'screens', 'contracts'].map((stage) => loadLandingPageReferences(stage)),
  );
  assert.match(strategy.excerpt, /Define the visitor/);
  assert.match(strategy.excerpt, /Keep shared brand cues/);
  assert.match(strategy.excerpt, /Default to a shared heading family/);
  assert.match(strategy.excerpt, /system fonts with language-appropriate fallbacks/);
  assert.doesNotMatch(strategy.excerpt, /Page structure|## Acceptance/);
  assert.match(sections.excerpt, /Choose sections based on the user's decision journey/);
  assert.match(checks.excerpt, /phone, tablet, and desktop/);
  assert.match(checks.excerpt, /primary CTA is consistent and has a valid destination/);
});

test('landing font tokens are optional and accept a separate non-empty font stack', async (t) => {
  const cwd = await temporaryDirectory(t);
  await mkdir(join(cwd, '.appfoundry'));
  const base = {
    version: 1, color: { background: '#ffffff', text: '#111111', accent: '#227755' },
    typography: { family: 'system-ui', sizes: { body: '16px' } }, spacing: { medium: '16px' },
  };
  const save = (typography) => writeFile(join(cwd, paths.tokens), JSON.stringify({ ...base, typography }));
  await save(base.typography);
  await validateTokens(cwd);
  await save({ ...base.typography, landingFamily: 'Newsreader, "Noto Serif SC", serif' });
  await validateTokens(cwd);
  await save({
    ...base.typography,
    landingFamily: 'system-ui',
    landing: { heading: 'Newsreader, serif', hero: '"Zhuque Fangsong", serif' },
  });
  await validateTokens(cwd);
  for (const landing of [null, []]) {
    await save({ ...base.typography, landing });
    await assert.rejects(validateTokens(cwd), /typography[.]landing must be an object/);
  }
  for (const role of ['body', 'heading', 'hero']) {
    await save({ ...base.typography, landing: { [role]: ' ' } });
    await assert.rejects(validateTokens(cwd), new RegExp(`typography[.]landing[.]${role} must be a non-empty font stack`));
  }
  for (const landingFamily of [' ', [], null]) {
    await save({ ...base.typography, landingFamily });
    await assert.rejects(validateTokens(cwd), /typography.landingFamily must be a non-empty font stack string/);
  }
});

test('only narrow visual passes cap effort, preserving cheaper settings and model identity', () => {
  const run = { protocolVersion: 34, platforms: ['web'] };
  const model = { model: 'selected', effort: 'xhigh' };
  assert.deepEqual(modelForPass(run, 'visual-focus', model), { ...model, effort: 'medium' });
  assert.deepEqual(modelForPass(run, 'visual-glance', model), { ...model, effort: 'low' });
  for (const pass of ['visual-consistency', 'generation', 'web-task-judge', 'interaction']) {
    assert.equal(modelForPass(run, pass, model), model);
  }
  for (const effort of ['none', 'minimal', 'low', 'invalid']) {
    const setting = { ...model, effort };
    assert.equal(modelForPass(run, 'visual-glance', setting), setting);
  }
  assert.equal(modelForPass({ ...run, protocolVersion: 33 }, 'visual-glance', model), model);
  assert.equal(modelForPass({ ...run, platforms: ['mobile'] }, 'visual-glance', model), model);
});

test('bundled skills select offline rule material by platform and stage', async () => {
  const [web, native, review, nativeReview, backend] = await Promise.all([
    loadUiSkillReferences('frontend', ['web']),
    loadUiSkillReferences('frontend', ['mobile']),
    loadUiSkillReferences('verify', ['web', 'mobile']),
    loadUiSkillReferences('verify', ['mobile']),
    loadUiSkillReferences('backend', ['web']),
  ]);
  const vercel = web.find(({ skill }) => skill === 'web-design-guidelines');
  assert.equal(vercel.source, 'web-design-guidelines/SKILL.md');
  assert.match(vercel.excerpt, /Keep focus visible/);
  assert.match(vercel.excerpt, /github.com\/vercel-labs\/web-interface-guidelines/);
  const motion = (skills) => skills.find(({ skill }) => skill === 'motion-design').excerpt;
  assert.match(motion(web), /prefers-reduced-motion/);
  assert.doesNotMatch(motion(web), /## Expo and React Native/);
  assert.match(motion(native), /## Expo and React Native/);
  assert.doesNotMatch(motion(native), /## Web/);
  assert.match(motion(review), /Replay rapid input and the normal sequence/);
  assert.match(motion(nativeReview), /## Verification/);
  assert.ok(native.every(({ skill }) => !['web-design-guidelines', 'react-best-practices'].includes(skill)));
  const react = web.find(({ skill }) => skill === 'react-best-practices');
  assert.match(react.excerpt, /React code already in the selected target/);
  assert.match(react.excerpt, /independent data requests together/);
  assert.match(motion(web), /## Choreography/);
  assert.deepEqual(nativeReview.map(({ skill }) => skill), [
    'minimal-frontend', 'motion-design', 'interface-design', 'design-system',
  ]);
  assert.ok([...web, ...native, ...review, ...nativeReview].every(({ source }) => source.endsWith('/SKILL.md')));
  assert.deepEqual(backend, []);
});

test('Web skills include only relevant sections for each stage and preserve native guidance', async () => {
  const steps = ['design', 'screens', 'prototype', 'contracts', 'frontend', 'integration', 'verify', 'debug'];
  const minimal = 'minimal-frontend', guidelines = 'web-design-guidelines';
  const find = (entries, key) => entries.find(entry => entry.skill === key)?.excerpt;
  const { skills } = await optionalDesignGuidance('', 'verify', { surfaces: ['product'] });
  const checklist = skills.find(entry => entry.source === minimal + '/SKILL.md').excerpt;
  assert.match(checklist, /Pre-delivery checklist/);
  assert.doesNotMatch(checklist, /Identify the task/);
  for (const step of steps) {
    const web = await loadUiSkillReferences(step, ['web']);
    const mobile = await loadUiSkillReferences(step, ['mobile']);
    if (['prototype', 'frontend', 'verify'].includes(step)) {
      assert.match(find(web, 'react-best-practices'), /independent data requests together/);
      assert.match(find(web, guidelines), /Keep focus visible/);
      assert.equal(find(mobile, 'react-best-practices'), undefined);
    }
    assert.match(find(mobile, minimal), /Identify the task/);
    if (['frontend', 'verify'].includes(step)) assert.equal(find(web, minimal), checklist);
    else if (['design', 'prototype', 'debug'].includes(step)) assert.match(find(web, minimal), /Identify the task/);
    else assert.equal(find(web, minimal), undefined);
    if (['design','screens','contracts'].includes(step)) assert.equal(find(web, guidelines), undefined);
    else if (find(web, guidelines)) assert.match(find(web, guidelines), /Keep focus visible/);
    assert.ok(web.some(item => item.skill === 'motion-design'));
  }
});

test('design and debug routes choose their own skills and evidence tasks', async () => {
  const [plan, debug, contractEvidence, integrationEvidence, reviewEvidence] = await Promise.all([
    loadUiSkillReferences('design', ['web']),
    loadUiSkillReferences('debug', ['web']),
    loadVerificationSkillReferences('contracts'),
    loadVerificationSkillReferences('integration'),
    loadVerificationSkillReferences('verify'),
  ]);
  const excerpt = (skills, id) => skills.find(({ skill }) => skill === id)?.excerpt ?? '';
  assert.match(excerpt(plan, 'interface-design'), /Classify the surface/);
  assert.match(excerpt(plan, 'design-system'), /token a role, value and target/);
  assert.match(excerpt(plan, 'motion-design'), /Find useful motion/);
  assert.doesNotMatch(excerpt(plan, 'motion-design'), /Diagnose motion/);
  assert.equal(excerpt(plan, 'react-best-practices'), '');
  assert.match(excerpt(debug, 'interface-design'), /accepted task from its regular entry point/);
  assert.match(excerpt(debug, 'design-system'), /token source and its consumers/);
  assert.match(excerpt(debug, 'motion-design'), /## Diagnose motion/);
  assert.match(contractEvidence[0].excerpt, /A screenshot demonstrates an observed layout/);
  assert.match(integrationEvidence[0].excerpt, /corresponding response and visible result/);
  assert.match(reviewEvidence[0].excerpt, /findings within the frozen cases/);
  assert.deepEqual(await loadVerificationSkillReferences('backend'), []);
});

test('the reference loader does not follow symlinks for required sources', async (t) => {
  const directory = await temporaryDirectory(t);
  const source = join(directory, 'unrelated.md');
  await writeFile(source, 'Arbitrary text outside the approved source paths.');
  await symlink(source, join(directory, 'style-selection.md'));
  await writeFile(join(directory, 'INDEX.md'), '# Index');
  await assert.rejects(loadDesignReferences(directory), /Design reference must be a regular file/);
});

test('the design stage passes bundled references and ignores files named like its library in target worktrees', {
  skip: process.platform === 'win32' && 'Subprocess fixture requires a POSIX executable script.',
}, async (t) => {
  const directory = await temporaryDirectory(t);
  const cwd = join(directory, 'project');
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), '# Preserve the existing minimalist journal landing page');
  await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(BENCHMARK_CASES['habit-journal-app'].brief));
  const worktreeReferences = join(cwd, 'docs', 'design-guidelines');
  await mkdir(join(worktreeReferences, 'style-library'), { recursive: true });
  await writeFile(join(worktreeReferences, 'INDEX.md'), '# Replaced source sentinel');
  await writeFile(join(worktreeReferences, 'style-library', 'catalog.json'), JSON.stringify([
    { id: 'replaced-style', kind: 'ui', category: 'functional', name: 'Replaced catalog sentinel', zh: '替换', summary: '不应读取' },
  ]));
  await mkdir(join(cwd, 'skills', 'minimal-frontend'), { recursive: true });
  await writeFile(join(cwd, 'skills', 'minimal-frontend', 'SKILL.md'), '# Replaced skill sentinel');
  execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'init.defaultBranch=main', 'init', '-q', cwd,
  ]);
  const cli = join(directory, 'codex-test-cli.cjs');
  await writeFile(cli, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const prompt = fs.readFileSync(0, 'utf8');
assert.doesNotMatch(prompt, /Replaced source sentinel/);
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
assert.equal(data.mode, 'incremental');
assert.doesNotMatch(prompt, /Replaced skill sentinel/);
if (data.platforms.includes('mobile')) {
  assert.match(prompt, /uiSkillReferences as offline design and implementation guidance/);
  assert.ok(data.uiSkillReferences.some(({ skill, excerpt }) => skill === 'minimal-frontend' && excerpt.includes('Identify the task')));
  assert.ok(data.uiSkillReferences.some(({ skill, excerpt }) => skill === 'motion-design' && excerpt.includes('reduced-motion')));
  assert.ok(data.uiSkillReferences.some(({ skill }) => skill === 'design-system'));
} else {
  assert.ok(data.optionalReferences.skills.some(({source}) => source === 'minimal-frontend/SKILL.md'));
  assert.ok(data.optionalReferences.skills.some(({source}) => source === 'motion-design/SKILL.md'));
  const files = args.flatMap((arg, i) => arg === '--image' ? [args[i + 1]] : []);
  if (data.title === 'Legacy journal') {
    const [example] = data.optionalReferences.benchmarks;
    assert.equal(example.caseId, 'day-one-journal-preview');
    assert.ok(example.compositionNotes && example.avoidWhen && example.target.region);
    assert.ok(files[example.image - 1].endsWith(example.caseId + '.webp'));
    assert.equal(example.view, 'first-viewport');
    assert.ok(files.every(file => fs.statSync(file).size > 0 && !prompt.includes(file)));
  } else {
    assert.deepEqual(files, []);
    assert.deepEqual(data.optionalReferences.benchmarks, []);
  }
}
assert.equal(data.verificationSkillReferences, undefined);
assert.doesNotMatch(prompt, /Replaced catalog sentinel/);
assert.equal(data.styleCatalog, undefined);
assert.equal(data.liveReferenceLookup, undefined);
assert.equal(data.visualArtDirection, undefined);
fs.writeFileSync('.appfoundry/DESIGN.md', '# 设计系统\\n保留已有布局，参考极简风格和选择矩阵。');
fs.writeFileSync('.appfoundry/DESIGN-GUIDELINES.md', '# 设计规范\\n提供静态状态提示。');
fs.writeFileSync('.appfoundry/design-tokens.json', JSON.stringify({
  version: 1, color: { background: '#ffffff', text: '#111111', accent: '#227755' },
  typography: { family: 'system-ui', sizes: { body: '16px' } }, spacing: { medium: '16px' },
}));
fs.writeFileSync(option('--output-last-message'), JSON.stringify({ summary: '设计参考已纳入阶段。', questions: [] }));
`, { mode: 0o700 });
  // Treat the target's tracked files as inputs rather than changes made by the stage.
  execFileSync('git', ['-C', cwd, 'add', 'docs', 'skills', '.appfoundry']);
  execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=AppFoundry Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-C', cwd, 'commit', '-qm', 'Record fixture source in target repository',
  ]);

  const result = await executeStage({
    cli,
    cwd,
    stage: 'design',
    run: { title: 'Project', idea: 'Preserve the existing minimalist journal landing page', platforms: ['web'], mode: 'incremental', protocolVersion: 19 },
  });
  assert.equal(result.artifacts.length, 3);
  await executeStage({
    cli, cwd, stage: 'design',
    run: { title: 'Legacy journal', idea: 'Preserve the journal landing page', platforms: ['web'], mode: 'incremental', protocolVersion: 18 },
  });
  await executeStage({
    cli,
    cwd,
    stage: 'design',
    run: { title: 'Project', idea: 'Preserve the existing minimalist journal', platforms: ['mobile'], mode: 'incremental', protocolVersion: 4 },
  });
  assert.match(await readFile(join(cwd, '.appfoundry', 'DESIGN.md'), 'utf8'), /选择矩阵/);
});

test('visual art direction guide stays bounded, untruncated, and rejects symlinks', async (t) => {
  const guide = await loadVisualArtDirection();
  assert.equal(guide.source, 'visual-art-direction.md');
  assert.match(guide.excerpt, /Visual Art Direction Brief/);
  assert.match(guide.excerpt, /Anti-AI-Slop/);
  assert.match(guide.excerpt, /regeneratedVisuals/);
  assert.ok(!guide.excerpt.includes('[Excerpt shortened]') && !guide.excerpt.includes('\uFFFD'));
  assert.ok(Buffer.byteLength(guide.excerpt) <= 4_500);
  const author = await loadVisualArtDirection(undefined, { stage: 'prototype' });
  assert.match(author.excerpt, /Full-Bleed Scenes/);
  assert.doesNotMatch(author.excerpt, /DESIGN\.md|regeneratedVisuals/);
  const review = await loadVisualArtDirection(undefined, { stage: 'review' });
  assert.match(review.excerpt, /regeneratedVisuals/);
  assert.doesNotMatch(review.excerpt, /DESIGN\.md|Brand Logo|Full-Bleed Scenes/);

  const directory = await temporaryDirectory(t);
  const outside = join(directory, 'outside.md');
  await writeFile(outside, '# Outside');
  await symlink(outside, join(directory, 'visual-art-direction.md'));
  await assert.rejects(loadVisualArtDirection(directory), /Design reference must be a regular file/);
});

test('reference library lookup validates style IDs, ranks domain benchmarks accurately, and rejects symlinks', async (t) => {
  const uiIds = new Set(stylesCatalog.filter((entry) => entry.kind === 'ui').map((entry) => entry.id));
  const motionIds = new Set(stylesCatalog.filter((entry) => entry.kind === 'motion').map((entry) => entry.id));
  for (const benchmark of referenceLibrary.benchmarks) {
    assert.ok(benchmark.url.startsWith('https://'), `Expected https URL for ${benchmark.id}`);
    assert.ok(benchmark.styles.every((id) => uiIds.has(id)), `Unknown UI style in ${benchmark.id}`);
    assert.ok(benchmark.motions.every((id) => motionIds.has(id)), `Unknown motion style in ${benchmark.id}`);
  }
  for (const dir of referenceLibrary.directories) {
    assert.ok(dir.url.startsWith('https://'), `Expected https URL for directory ${dir.id}`);
  }

  const devtool = await lookupDesignReferences({
    query: 'Codex spec-driven developer workflow pipeline 开发者 工作台 流水线',
    surfaces: ['landing'],
    audiences: ['tob'],
  });
  assert.equal(devtool.source, 'reference-library.json');
  assert.ok(devtool.matchedBenchmarks.slice(0, 3).some(({ id }) => ['linear-app', 'cursor-ai-editor', 'vercel-platform'].includes(id)));
  assert.ok(devtool.styleExamples.length > 0 && devtool.styleExamples.every(({ observe, url }) => observe && url.startsWith('https://')));
  assert.ok(devtool.directories.some(({ id }) => id === 'land-book'));

  const coffee = await lookupDesignReferences({
    query: '精品手冲咖啡豆节气订阅品牌 single origin coffee roaster subscription',
    surfaces: ['landing'],
    audiences: ['toc'],
  });
  assert.equal(coffee.matchedBenchmarks[0].id, 'blue-bottle-craft');

  const styled = await lookupDesignReferences({
    query: 'enterprise analytics SQL funnel dashboard 埋点 漏斗',
    surfaces: ['product'],
    audiences: ['tob'],
    styleId: 'data-dense',
    motionStyleId: 'real-time-motion',
    limit: 3,
  });
  assert.ok(styled.matchedBenchmarks.length > 0 && styled.matchedBenchmarks.length <= 3);
  assert.ok(styled.matchedBenchmarks.every(entry => entry.matchedOn.some(term => /^(domain|task):/.test(term))));
  assert.ok(styled.styleExamples.some(({ styleId }) => styleId === 'data-dense'));
  assert.ok(styled.directories.some(({ id }) => id === 'mobbin'));

  const directory = await temporaryDirectory(t);
  const outside = join(directory, 'outside.json');
  await writeFile(outside, JSON.stringify({ version: 1, benchmarks: [], directories: [] }));
  await symlink(outside, join(directory, 'reference-library.json'));
  await mkdir(join(directory, 'style-library'));
  await writeFile(join(directory, 'style-library', 'catalog.json'), '[]');
  await assert.rejects(lookupDesignReferences({ query: 'test' }, directory), /Design reference must be a regular file/);
});

test('design uses local guidance even when external lookup flags are present', {
  skip: process.platform === 'win32' && 'Subprocess fixture requires a POSIX executable script.',
}, async (t) => {
  const prevNet = process.env.APPFOUNDRY_CODEX_NETWORK;
  const prevWeb = process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP;
  t.after(() => {
    if (prevNet === undefined) delete process.env.APPFOUNDRY_CODEX_NETWORK;
    else process.env.APPFOUNDRY_CODEX_NETWORK = prevNet;
    if (prevWeb === undefined) delete process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP;
    else process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP = prevWeb;
  });

  const directory = await temporaryDirectory(t);
  const cwd = join(directory, 'project');
  await mkdir(join(cwd, '.appfoundry'), { recursive: true });
  await writeFile(join(cwd, '.appfoundry', 'PRODUCT.md'), '# AppFoundry\nSpec-driven developer pipeline.');
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'init.defaultBranch=main', 'init', '-q', cwd]);
  execFileSync('git', ['-C', cwd, 'add', '.']);
  execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=AppFoundry Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-C', cwd, 'commit', '-qm', 'Seed live lookup fixture',
  ]);
  const probeFile = join(directory, 'probe.json');
  const cli = join(directory, 'codex-live-lookup-cli.cjs');
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const data = JSON.parse(prompt.split('\\nRequest data:\\n')[1]);
fs.writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify({ live: data.liveReferenceLookup ?? null, hasLivePrompt: /Live reference lookup is explicitly enabled/.test(prompt) }));
fs.writeFileSync('.appfoundry/DESIGN.md', '# 设计系统\\n## Visual Art Direction Brief\\nClean workbench.');
fs.writeFileSync('.appfoundry/DESIGN-GUIDELINES.md', '# 设计规范\\nStatic fallback.');
fs.writeFileSync('.appfoundry/design-tokens.json', JSON.stringify({
  version: 1, color: { background: '#ffffff', text: '#111111', accent: '#227755' },
  typography: { family: 'system-ui', sizes: { body: '16px' } }, spacing: { medium: '16px' },
}));
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({ summary: 'Design done.', questions: [] }));
`, { mode: 0o700 });

  const run = { title: 'AppFoundry', idea: 'Spec-driven developer pipeline', platforms: ['web'], mode: 'new', protocolVersion: 7 };

  // Network alone must NOT enable liveReferenceLookup
  process.env.APPFOUNDRY_CODEX_NETWORK = '1';
  delete process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP;
  await executeStage({ cli, cwd, stage: 'design', run });
  let probe = JSON.parse(await readFile(probeFile, 'utf8'));
  assert.equal(probe.live, null);
  assert.equal(probe.hasLivePrompt, false);

  // Web lookup alone without network must NOT enable liveReferenceLookup
  delete process.env.APPFOUNDRY_CODEX_NETWORK;
  process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP = '1';
  await executeStage({ cli, cwd, stage: 'design', run });
  probe = JSON.parse(await readFile(probeFile, 'utf8'));
  assert.equal(probe.live, null);
  assert.equal(probe.hasLivePrompt, false);

  t.mock.method(globalThis, 'fetch', async () => new Response('<title>Design reference</title>', { headers: { 'Content-Type': 'text/html' } }));
  process.env.APPFOUNDRY_CODEX_NETWORK = '1';
  process.env.APPFOUNDRY_DESIGN_WEB_LOOKUP = '1';
  await executeStage({ cli, cwd, stage: 'design', run });
  probe = JSON.parse(await readFile(probeFile, 'utf8'));
  assert.equal(probe.live, null);
  assert.equal(probe.hasLivePrompt, false);
});

test('lookupDesignReferences omits unreachable external directories when includeDirectories is false', async () => {
  const withDirs = await lookupDesignReferences({ query: 'developer tool workbench', styleId: 'modern-saas' });
  assert.ok(Array.isArray(withDirs.directories) && withDirs.directories.length > 0);
  const offline = await lookupDesignReferences({
    query: 'developer tool workbench',
    styleId: 'modern-saas',
    includeDirectories: false,
  });
  assert.ok(offline.matchedBenchmarks.length > 0);
  assert.equal(offline.directories, undefined);
});

test('journals, medical booking and hotel booking retain their own domain references', async () => {
  const journal = BENCHMARK_CASES['habit-journal-app'];
  const queries = [
    [[journal.title, journal.idea, journal.productMarkdown].join(' '), 'day-one-journal', ['duolingo-mobile', 'vitsoe-editorial']],
    ['medical appointment booking', 'zocdoc-care', ['readwise-editorial', 'airbnb-stays']],
    ['travel hotel booking', 'airbnb-stays', ['readwise-editorial', 'zocdoc-care']],
  ];
  for (const [query, expected, unrelated] of queries) {
    const result = await lookupDesignReferences({ query, surfaces: ['landing', 'product'] });
    const ids = result.matchedBenchmarks.map(item => item.id);
    assert.equal(ids[0], expected);
    assert.equal(ids.some(id => unrelated.includes(id)), false);
  }
});

test('each method and task can be found independently of a preset project style', async () => {
  const ids = new Set();
  for (const benchmark of referenceLibrary.benchmarks) {
    assert.deepEqual(new Set(benchmark.cases.map(entry => entry.surface)), new Set(benchmark.surfaces));
    for (const entry of benchmark.cases) {
      assert.match(entry.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.ok(entry.id.startsWith(benchmark.id + '-') && !ids.has(entry.id));
      ids.add(entry.id);
      for (const field of ['task', 'compositionNotes', 'visualCraftNotes', 'motionNotes', 'avoidWhen']) {
        assert.ok(entry[field].trim(), entry.id + ' ' + field);
      }
      const lookup = await lookupDesignReferences({ query: entry.keywords.join(' '), surfaces: [entry.surface] });
      assert.ok(lookup.matchedBenchmarks.some(item => item.caseId === entry.id), entry.id);
    }
  }
  for (const style of stylesCatalog) {
    assert.ok(style.dimensions.length && style.signals.length);
    const result = await lookupDesignReferences({ query: style.id });
    assert.ok(result.methods.some(entry => entry.id === style.id), style.id);
  }
});

test('task and surface outrank aesthetics, unknown domains stay empty, explicit tastes override inferred samples', async () => {
  for (const style of stylesCatalog.filter(item => item.role === 'primary-style')) {
    for (const motionStyleId of style.recommendedMotion.product) {
      const result = await lookupDesignReferences({ query: '酒店预订', surfaces: ['product'], audiences: ['toc'],
        styleId: style.id, motionStyleId, limit: 3 });
      assert.deepEqual(result.matchedBenchmarks.map(item => item.id), ['airbnb-stays']);
    }
  }
  const empty = await lookupDesignReferences({ query: '离线观鸟记录本', surfaces: ['product'], styleId: 'modern-saas' });
  assert.deepEqual(empty.matchedBenchmarks, []);
  const pixel = await optionalDesignGuidance('我想做一个复古像素风的个人手账', 'build');
  assert.deepEqual(pixel.styleIds, ['pixel-art-retro-arcade']);
  assert.equal(pixel.benchmarks[0].title, 'Day One');
  assert.deepEqual((await optionalDesignGuidance('像素手账', 'build')).styleIds, ['pixel-art-retro-arcade']);
  assert.deepEqual((await optionalDesignGuidance('审批工作台，不需要品牌官网', 'build')).benchmarks.map(row => row.caseId),
    ['salesforce-sales-triage']);
  assert.equal((await optionalDesignGuidance('酒店订房日历', 'build')).benchmarks[0].caseId, 'airbnb-stays-dates');
  const mixed = await optionalDesignGuidance('Warm minimalism and frosted glass. No animation. Include a modal.', 'build');
  assert.deepEqual(mixed.styleIds, ['warm-minimalism', 'glassmorphism']);
  assert.deepEqual(mixed.patterns, []);
  const still = await optionalDesignGuidance('酒店预订，完全静态，房态日历', 'build');
  assert.equal(still.benchmarks[0].title, 'Airbnb');
  assert.ok(still.benchmarks.every(item => !item.motionNotes));
  assert.ok(still.methods.every(item => item.kind === 'ui'));
  assert.deepEqual(still.patterns, []);
  const single = await optionalDesignGuidance('不要毛玻璃，采用瑞士网格排版', 'build');
  assert.deepEqual(single.styleIds, ['swiss']);
  const noLibrary = await optionalDesignGuidance('像素风手账，不要使用素材库，点击按钮展开', 'build');
  assert.deepEqual([noLibrary.benchmarks, noLibrary.patterns, noLibrary.images], [[], [], []]);
  const calendar = await optionalDesignGuidance('入住日期和退房日期，酒店房态日历', 'build');
  assert.match(calendar.benchmarks[0].task, /入住区间/);
});

test('each benchmark receives examples for its actual task, with no marketing examples in the two application briefs', async () => {
  for (const [id, item] of Object.entries(BENCHMARK_CASES)) {
    const { spec } = benchmarkRequest(item);
    const query = designQuery(spec.productMarkdown, spec.brief);
    const surface = item.category.endsWith('product') ? 'product' : 'landing';
    assert.deepEqual(designSurfaces(query), [surface], id);
    const draft = await optionalDesignGuidance(query, 'build');
    assert.ok(draft.benchmarks.length && draft.benchmarks.every(row => row.surface === surface), id);
    assert.equal(draft.skills.some(skill => skill.source.startsWith('landing-page-design/')), surface === 'landing');
    assert.ok(draft.patterns.every(pattern => pattern.surfaces.includes(surface)), id);
    if (id === 'ops-approval-workbench') {
      assert.deepEqual(draft.benchmarks.map(row => row.caseId), ['salesforce-sales-triage']);
      assert.ok(draft.patterns.some(entry => entry.id === 'overlay-enter-exit'));
    }
    if (id === 'habit-journal-app') {
      assert.deepEqual(draft.benchmarks.map(row => row.title), ['Day One']);
      assert.ok(draft.patterns.some(entry => entry.id === 'disclosure-expand'));
    }
    const off = await optionalDesignGuidance(query, 'build', { includeLibrary: false });
    assert.deepEqual(off.skills, draft.skills);
    assert.deepEqual([off.benchmarks, off.methods, off.images, off.patterns], [[], [], [], []]);
  }
  for (const query of ['不要落地页或官网', '不需要品牌官网', '无需单独的公开 Landing Page', '不是落地页', 'No landing page or marketing site',
    'without a public landing-page', 'Landing page not required']) assert.deepEqual(designSurfaces(query), ['product'], query);
  assert.deepEqual(designSurfaces('同时需要官网和后台'), ['landing', 'product']);
  const combined = await optionalDesignGuidance('Linear 的官网和后台，支持命令面板', 'build');
  assert.deepEqual(new Set(combined.benchmarks.map(row => row.surface)), new Set(['product', 'landing']));
  assert.ok(combined.benchmarks.some(row => row.caseId === 'linear-app-command-palette'));
  assert.deepEqual(combined.images.map(file => basename(file)), combined.benchmarks.map(row => row.caseId + '.webp'));
  assert.deepEqual(combined.benchmarks.map(row => row.image), [1, 2]);
  assert.ok(combined.benchmarks.every(row => !row.detailImage));
});

test('consumer task search separates actual intent from excluded services and unrelated examples', async () => {
  const sets = [];
  for (const query of ['电影节 影院 购票 不提供真实支付', '街区观鸟图鉴，不含登录、支付或远端服务',
    'A coffee brew timer without login or payment']) {
    const result = await lookupDesignReferences({ query, surfaces: ['product'], explore: true });
    assert.deepEqual(result.matchedBenchmarks, []);
    assert.equal(result.exploration.index.length, stylesCatalog.length);
    assert.equal(result.exploration.scope.length, 1);
    assert.equal(result.methods.length, 4);
    assert.ok(new Set(result.methods.flatMap(row => row.dimensions)).size >= 4);
    sets.push(result.methods[0].id);
  }
  assert.equal(new Set(sets).size, 3);
  assert.deepEqual(designSurfaces('图鉴，不做宣传落地页'), ['product']);
  assert.deepEqual(designSurfaces('支持无障碍和落地页'), ['landing']);
  for (const query of ['不接入第三方支付', '不支持支付', '无登录和支付']) assert.equal(termMatcher(query)('支付'), -1);
  assert.equal(termMatcher('不要在线支付。仍支持现场支付')('支付'), 1);
  assert.equal(termMatcher('novel and payment')('payment'), 1);
});

test('exploration honours explicit styles, accessibility and the reviewed subset during library lookup', async () => {
  const lookup = opts => lookupDesignReferences({ surfaces: ['product'], explore: true, ...opts });
  const filtered = await lookup({ query: '手冲配方，不要动效，不要毛玻璃',
    selection: { mode: 'prefer', approved: {}, excluded: ['soft-industrial'] } });
  const index = filtered.exploration.index.map(([id]) => id);
  assert.ok(index.every(id => stylesCatalog.find(row => row.id === id).kind === 'ui'));
  for (const id of ['soft-industrial', 'glassmorphism']) {
    assert.ok(!index.includes(id));
    assert.ok(!filtered.methods.some(row => row.id === id));
  }
  const only = await lookup({ query: '观鸟图鉴', selection: { mode: 'only', approved: {}, excluded: [] } });
  assert.deepEqual([only.exploration.index, only.methods], [[], []]);
  assert.deepEqual((await lookup({ query: '电影节选票，采用 Swiss' })).methods.map(x => x.id), ['swiss']);
  const direct = await lookupDesignReferences({ query: '手冲配方计时器', surfaces: ['product'] });
  assert.equal(direct.exploration, undefined);
  assert.deepEqual(direct.methods, []);
});

test('custom and composite references load only opted-in material and never resolve unknown user paths', async () => {
  const selection = await loadSelectedDesignReferences({
    meta: { referenceIds: ['swiss', 'data-dense', 'paper-e-ink', 'spring-motion', 'local-only'] },
  }, [{ surface: 'product', layoutArchetype: 'bespoke-canvas' }], { includeImages: true });
  assert.equal(selection.context.style.id, 'swiss');
  assert.equal(selection.context.motion.id, 'spring-motion');
  assert.deepEqual(selection.context.additional.map(item => item.id), ['data-dense', 'paper-e-ink']);
  assert.deepEqual(selection.imageIds, ['swiss', 'data-dense']);
  assert.deepEqual(selection.context.motionRecipes, []);
  assert.deepEqual(selection.context.layouts, []);
  for (const meta of [{}, { styleId: 'original', motionStyleId: '../../outside' }, { referenceIds: ['missing'] }]) {
    const result = await loadSelectedDesignReferences({ meta }, [], { includeImages: true });
    assert.deepEqual(result.images, []);
    assert.equal(result.context.style, undefined);
    assert.equal(result.context.motion, undefined);
    assert.deepEqual(result.context.motionRecipes, []);
  }
});
