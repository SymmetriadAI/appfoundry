import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { CURRENT_PROTOCOL_VERSION, usesVisualSelection } from '../lib/catalog.mjs';
import { authorReactSources } from '../lib/parallel-react.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { renderStudies } from '../lib/visual-render.mjs';
import { reviewPrototypes, selectVisuals, selectionFiles, verifyVisualEvidence, visualHandoff } from '../lib/visual-selection.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { conceptFixture, conceptThread, setConceptMode } from '../test-support/landing-concepts.mjs';
import { decision, focus, studies, reading, comparisons } from '../test-support/visual-studies.mjs';
import library from '../docs/design-guidelines/reference-library.json' with { type: 'json' };

const browser = { skip: chromiumUnavailable };
const run = { id: 'visit', protocolVersion: CURRENT_PROTOCOL_VERSION, mode: 'new', platforms: ['web'] };
const task = { ...focus, surface: 'product', searchTerms: '销售线索 跟进', task: '检查销售线索',
  flowId: 'review', copy: { title: '线索跟进', action: '跟进', fact: '待确认的订单' } };

function referenceNotes(prompt) {
  const data = prompt.split('\n\n').find(section => section.startsWith('{') && section.includes('"references"'));
  return JSON.parse(data).references;
}

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-visual-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const brief = { flows: [{ id: 'review', platform: 'web', trigger: '查看订单', steps: ['跟进'], success: '已确认' }] };
  await writeFile(join(cwd, paths.brief), JSON.stringify(brief));
  const events = [];
  return { cwd, run, product: '跟进待确认的订单', events, onEvent: event => events.push(event.type) };
}

test('v22 selection is scoped to new Web design pipelines and preserves historical, native and incremental runs', () => {
  assert.ok(usesVisualSelection(run));
  for (const override of [{ protocolVersion: 21 }, { protocolVersion: 20 },
    { mode: 'incremental' }, { platforms: ['mobile'] }]) assert.equal(usesVisualSelection({ ...run, ...override }), false);
});

test('v31 explores art before layout, retries a weak hierarchy with fresh copy and measures both widths', browser, async t => {
  const ctx = await fixture(t);
  setConceptMode(t, '1');
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = ctx.cwd;
  t.after(() => {
    if (previous) process.env.CODEX_HOME = previous;
    else delete process.env.CODEX_HOME;
  });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAV0lEQVR4nO3QQQ0AMAgEQbzUFXIwTjXwIk1nkhNwGwEAAAAwdCp7c9v/BRBAAAEEEEAAAQQQQAABBBBAAAEEEEAAAQQQQAABBBBAAAEEEOCHAAAAAMBzLmjH+GrRUYXRAAAAAElFTkSuQmCC', 'base64');
  await conceptFixture(ctx.cwd, [png]);
  let attempts = 0, generated = 0;
  await selectVisuals({ ...ctx, content: '管理销售线索', async callModel(pass, options) {
    const { prompt, parseResponse, images } = options;
    if (pass === 'visual-focus') return parseResponse({ ...task, surface: 'landing',
      copy: { ...task.copy, title: attempts ? '管理销售线索' : '查看订单' },
      artStudy: { mode: 'generate', reason: 'Try a physical board', prompt: 'A board with paper tickets' } });
    if (pass === 'concept-image') {
      assert.equal(options.imageGeneration, true);
      options.onThreadStarted(conceptThread(0));
      generated++;
      return { questions: [] };
    }
    if (pass === 'visual-studies') {
      assert.deepEqual(await readFile(images.at(-1)), png);
      return parseResponse(studies);
    }
    assert.equal(pass, 'visual-judge');
    assert.equal(images.length, 6);
    assert.match(prompt, /"B-narrow":\{"script":"han"/);
    const result = structuredClone(decision);
    if (!attempts++) result.reviews.B.scores.hierarchy = 3; // still 20/25
    return parseResponse(result);
  } });
  const record = await readJSON(ctx.cwd, paths.visualSelection);
  assert.equal(generated, 1);
  assert.equal(record.focus.copy.title, '管理销售线索');
  assert.equal(Object.keys(record.typography).length, 6);
  assert.equal(record.exploration.sha256, createHash('sha256').update(png).digest('hex'));
  assert.equal(record.rejected.length, 1);
});

test('only explicit eval replays can import a legacy direction without a signature into v29', async t => {
  const { cwd } = await fixture(t);
  const legacy = { ...decision };
  delete legacy.signature;
  const save = d => writeFile(join(cwd, paths.visualSelection), JSON.stringify({ version: 1, runId: 'seed', focus, decision: d }));
  await save(legacy);
  for (const size of ['desktop', 'narrow']) await writeFile(join(cwd, '.appfoundry/visual-b-' + size + '.png'), size);
  await assert.rejects(visualHandoff(cwd, { ...run, id: 'seed' }), /signature/);
  await assert.rejects(visualHandoff(cwd, run, 'other'), /approved visual direction/);
  const replay = await visualHandoff(cwd, run, 'seed');
  const original = await visualHandoff(cwd, { ...run, id: 'seed', protocolVersion: 28 });
  assert.deepEqual(replay, original);
  await save({ ...decision, signature: ' ' });
  await assert.rejects(visualHandoff(cwd, run, 'seed'), /signature/);
});

test('unsupported facts cannot enter the common brief or proceed to rendering', async t => {
  const context = await fixture(t);
  let attempts = 0;
  await assert.rejects(selectVisuals({ ...context, callModel(pass, options) {
    assert.equal(pass, 'visual-focus');
    attempts++;
    return options.parseResponse({ ...task, copy: { ...task.copy, fact: '每周节省 90%' } });
  } }), /supported fact/);
  assert.equal(attempts, 2);
});

test('real responsive comparison carries curated previews, supports a clean rejection and hands off only the winner', browser, async t => {
  const context = await fixture(t);
  let rounds = 0;
  let judged;
  await selectVisuals({ ...context, designLibrary: {}, async callModel(pass, options) {
    assert.equal(options.sandbox, 'read-only');
    assert.equal(options.imageGeneration, false);
    assert.equal(options.responseSchema.additionalProperties, false);
    const { images, prompt, parseResponse } = options;
    if (pass === 'visual-focus') return parseResponse(task);
    const refs = referenceNotes(prompt);
    const example = library.benchmarks.flatMap(b => b.cases).find(row => row.id === 'salesforce-sales-triage');
    assert.equal(refs.length, 1);
    assert.equal(refs[0].image, pass === 'visual-judge' ? 7 : 1);
    assert.equal(basename(images[refs[0].image - 1]), example.id + '.webp');
    for (const key of ['task', 'compositionNotes', 'visualCraftNotes', 'avoidWhen']) assert.equal(refs[0][key], example[key]);
    assert.deepEqual(refs[0].target, { firstLook: task.firstLook, action: task.copy.action });
    assert.doesNotMatch(prompt, /\.webp|motionNotes|reviewCheck/);
    if (pass === 'visual-studies') {
      assert.ok(images.some(path => path.endsWith('salesforce-sales-triage.webp')));
      assert.match(prompt, /待确认的订单/);
      if (rounds) assert.match(prompt, /重新组织主次/);
      return parseResponse(studies);
    }
    assert.equal(pass, 'visual-judge');
    assert.doesNotMatch(prompt, /data-work|重新组织主次/);
    assert.ok(images.length > 6);
    judged = images.slice(0, 6);
    for (const [i, file] of judged.entries()) {
      const bytes = await readFile(file);
      assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], i % 2 ? [390, 844] : [1440, 900]);
    }
    return parseResponse(rounds++ ? decision : { ...decision, winner: 'none', nextSteps: '重新组织主次' });
  } });
  assert.equal(rounds, 2);
  await assert.rejects(readFile(judged[0]), { code: 'ENOENT' });
  const record = await readJSON(context.cwd, paths.visualSelection);
  assert.ok(record.referenceIds.includes('salesforce-sales-triage'));
  assert.equal(record.rejected[0].winner, 'none');
  assert.equal(record.decision.winner, 'B');
  assert.ok(context.events.includes('visual-rejected'));
  const handoff = await visualHandoff(context.cwd, run);
  assert.equal(handoff.guidance.signature, decision.signature);
  assert.deepEqual(handoff.images.map(file => basename(file)), ['visual-b-desktop.png', 'visual-b-narrow.png']);
  await assert.rejects(visualHandoff(context.cwd, { ...run, id: 'another' }), /approved visual direction/);
  assert.deepEqual((await readdir(join(context.cwd, '.appfoundry'))).sort(),
    ['brief.json', ...selectionFiles.map(([file]) => basename(file))].sort());
  const inputs = {
    localInputs: { sources: { [paths.product]: context.product } },
    pagesToPrototype: [{ id: 'orders', prototypeModel: '{count: number}' }],
    visualSelection: handoff.guidance,
  };
  await authorReactSources(context.cwd, inputs, handoff.images, (pass, options) => {
    if (pass === 'interaction') {
      assert.deepEqual(options.images, []);
      assert.doesNotMatch(options.prompt, /"visualSelection"/);
      return options.parseResponse({ body0: 'return {count: 3}' });
    }
    assert.equal(pass, 'generation');
    assert.match(options.prompt, /"visualSelection":\{.*"winner":"B"/);
    assert.deepEqual(options.images, handoff.images);
    return options.parseResponse({
      jsx0: 'export default function Page({locale, ...props}) {return <h1>待确认的订单 {useProduct(locale, props).count}</h1>}',
      css: 'h1 { font-size: 24px }', summary: '订单列表',
    });
  });
  const source = await readFile(join(context.cwd, paths.prototype, 'orders.jsx'), 'utf8');
  assert.match(source, /待确认的订单/);
  assert.doesNotMatch(source, /visual-b-|visualSelection/);
  for (const invalidate of [
    verdict => { verdict.distinct = false; },
    verdict => { verdict.reviews.B.blocker = '操作被挡住'; },
    verdict => { verdict.reviews.B.scores.craft = 2; },
    verdict => { verdict.reviews.B.scores.identity = 3; },
    verdict => { delete verdict.reviews.A; },
  ]) {
    const modified = structuredClone(record);
    invalidate(modified.decision);
    await writeFile(join(context.cwd, paths.visualSelection), JSON.stringify(modified));
    await assert.rejects(visualHandoff(context.cwd, run));
  }
});

test('a scoped user image precedes an annotated viewport and detail in both model calls', browser, async t => {
  const context = await fixture(t);
  const { cwd } = context;
  const brief = await readJSON(cwd, paths.brief);
  brief.flows[0] = { ...brief.flows[0], trigger: '打开书榜', steps: ['选择书籍'], success: '查看书籍', features: [{ id: 'read' }] };
  context.product = '查看本周新书';
  await writeFile(join(cwd, paths.brief), JSON.stringify(brief));
  const name = 'narrow.webp';
  const bytes = await readFile(new URL('../docs/design-guidelines/case-images/product/day-one-journal-write.webp', import.meta.url));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await mkdir(join(cwd, '.appfoundry/reference'));
  await writeFile(join(cwd, '.appfoundry/reference', name), bytes);
  const specification = { referenceImages: [{ name, sha256, features: ['read', 'other'] }] };
  const subject = { ...task, task: '查找图书', firstLook: '书榜', searchTerms: '微信读书',
    copy: { title: '书榜', action: '选择书籍', fact: '本周新书' } };
  const id = 'wechat-reading-charts';
  await selectVisuals({ ...context, run: { ...run, specification }, designLibrary: {}, async callModel(pass, { images, prompt, parseResponse }) {
    if (pass === 'visual-focus') return parseResponse(subject);
    const judging = pass === 'visual-judge';
    const offset = judging ? 6 : 0;
    const [user, sample] = referenceNotes(prompt);
    assert.deepEqual(user, { kind: 'specification', id: 'reference/' + name, features: ['read'], flowId: 'review', image: offset + 1 });
    assert.equal(sample.kind, 'case');
    assert.equal(sample.id, id);
    assert.equal(sample.view, 'first-viewport');
    assert.deepEqual([sample.image, sample.detailImage], [offset + 2, offset + 3]);
    assert.deepEqual(images.slice(offset).map(file => basename(file)), [name, id + '.webp', id + '-detail.webp']);
    assert.ok((await readFile(images[offset])).equals(bytes));
    assert.doesNotMatch(prompt, /case-images|viewport-|\.appfoundry\/reference/);
    return parseResponse(judging ? decision : studies);
  } });
  const record = await readJSON(cwd, paths.visualSelection);
  assert.deepEqual(record.referenceIds, ['reference/' + name, id]);
  assert.doesNotMatch(JSON.stringify(record), /compositionNotes|detailImage|viewport-/);
});

test('no-library and restricted cases stay empty and two failed rounds publish no selection', browser, async t => {
  const context = await fixture(t);
  for (const designLibrary of [undefined, { selection: { mode: 'only', approved: {}, excluded: [] } }]) {
    let rounds = 0;
    await assert.rejects(selectVisuals({ ...context, designLibrary, callModel(pass, { images, prompt, parseResponse }) {
      if (pass === 'visual-focus') return parseResponse(task);
      assert.deepEqual(referenceNotes(prompt), []);
      if (pass === 'visual-studies') {
        assert.deepEqual(images, []);
        return parseResponse(studies);
      }
      rounds++;
      assert.equal(images.length, 6);
      return parseResponse({ ...decision, winner: 'A' }); // A totals 19.
    } }), /两轮视觉探索/);
    assert.equal(rounds, 2);
    assert.deepEqual(await readdir(join(context.cwd, '.appfoundry')), ['brief.json']);
  }
});

test('inert rendering rejects superficial variants, missing narrow content and executable markup', browser, async () => {
  await assert.rejects(renderStudies({ ...studies, B: studies.A.replace('#183452', '#342145') }, task.copy), /different desktop/);
  await assert.rejects(renderStudies({ ...studies, B: studies.A + '<style>body{padding-top:220px}</style>' }, task.copy), /different desktop/);
  const hidden = studies.A + '<style>@media(max-width:400px){button{display:none}}</style>';
  await assert.rejects(renderStudies({ ...studies, A: hidden }, task.copy), /narrow: action/);
  await assert.rejects(renderStudies({ ...studies, A: studies.A + '<script>alert(0)</script>' }, task.copy), /static HTML/);
  await assert.rejects(renderStudies(studies, task.copy, AbortSignal.abort()), { name: 'AbortError' });
});

test('independent review covers every Web page, rejects invented screenshot citations and honors user feedback', async t => {
  const ctx = await fixture(t);
  const captures = [];
  for (const pageId of ['list', 'detail']) {
    for (const viewport of ['desktop', 'narrow']) {
      const path = pageId + '-' + viewport + '.png';
      await writeFile(join(ctx.cwd, path), 'capture-path-test');
      captures.push({ platform: 'web', pageId, viewport, path });
    }
  }
  const observations = ['list', 'detail'].map(pageId => ({ pageId, desktop: '右栏固定', narrow: '内容折行' }));
  const assess = overrides => reviewPrototypes({ ...ctx, run: { ...run, protocolVersion: 28 }, captures, handoff: { images: [], guidance: {} }, feedback: '保留字号',
    pages: [{ id: 'list', primaryAction: 'View past orders', regions: [{ actions: ['filter'] }, { actions: ['filter'] }] },
      { id: 'detail', primaryAction: null }, { id: 'unrelated', primaryAction: 'Export' }],
    callModel(pass, { images, prompt, parseResponse }) {
      assert.equal(pass, 'visual-consistency');
      assert.match(prompt, /保留字号/);
      assert.deepEqual(JSON.parse(prompt.split('\n\n').at(-1)).pageScope, [
        { id: 'list', primaryAction: 'View past orders', actions: ['filter'] },
        { id: 'detail', primaryAction: null, actions: [] },
      ]);
      assert.equal(images.length, 4);
      return parseResponse({ consistency: '列表与详情均有侧栏', observations, issues: [], ...overrides });
    } });
  assert.equal((await assess({})).observations.length, 2);
  await assert.rejects(assess({ observations: observations.slice(0, 1) }), /each Web page/);
  await assert.rejects(assess({ observations: [observations[0], observations[0]] }), /each Web page/);
  await assert.rejects(assess({ issues: [{ path: 'other.png', defect: '裁切', correction: '调整行高' }] }), /unattached/);
});

test('only an editorial capture elevates a dominant example, including on frozen review replay', async t => {
  const ctx = await fixture(t);
  const pages = [{ id: 'intro', surface: 'landing' }, { id: 'library', surface: 'product' }];
  const captures = pages.flatMap(({ id: pageId }) => ['desktop', 'narrow'].map(viewport =>
    ({ pageId, path: pageId + '-' + viewport + '.png', platform: 'web', viewport })));
  for (const shot of captures) await writeFile(join(ctx.cwd, shot.path), shot.path);
  await writeFile(join(ctx.cwd, paths.visualSelection), JSON.stringify({ version: 1, runId: run.id, focus, decision }));
  for (const size of ['desktop', 'narrow']) await writeFile(join(ctx.cwd, '.appfoundry/visual-b-' + size + '.png'), size);
  const handoff = await visualHandoff(ctx.cwd, run);
  const firstViews = new Map(captures.map(c => [c.path, Buffer.from(c.path)]));
  const assess = () => reviewPrototypes({ ...ctx, captures, firstViews, pages, handoff,
    callModel(pass, { prompt, parseResponse }) {
      if (pass === 'visual-glance') return parseResponse(reading);
      const { readings, requireHierarchyOnlyFor } = JSON.parse(prompt.split('\n\n').at(-1));
      assert.deepEqual(requireHierarchyOnlyFor, ['intro-desktop.png', 'intro-narrow.png']);
      const entries = comparisons(readings);
      for (const item of entries.slice(0, 2)) item.hierarchy = 'clear';
      Object.assign(entries[2], { hierarchy: 'example-dominates', verdict: 'advisory' });
      return parseResponse({ observations: pages.map(({ id: pageId }) => ({ pageId, desktop: 'Wide', narrow: 'Compact' })),
        consistency: 'Same brand', issues: [], comparisons: entries });
    } });
  const report = await assess();
  assert.deepEqual(report.issues, []);
  const replay = async () => {
    await writeFile(join(ctx.cwd, paths.visualReview), JSON.stringify(report));
    await verifyVisualEvidence(ctx.cwd, run, captures, pages);
  };
  await replay();
  delete report.comparisons[0].hierarchy;
  await assert.rejects(replay(), /Missing landing hierarchy/);
  report.comparisons[0].hierarchy = 'example-dominates';
  await assert.rejects(replay(), /Unresolved visual hierarchy/);
});

test('consumer first views must show the signature before interaction in each language and width', async t => {
  const ctx = await fixture(t);
  const pages = [{ id: 'home', surface: 'product' }, { id: 'desk', surface: 'product' }];
  const webTasks = { tasks: [
    { id: 'add', actor: 'reader', market: 'toc', pageIds: ['home'] },
    { id: 'classify', actor: 'staff', market: 'tob', pageIds: ['home', 'desk'] },
  ] };
  const captures = pages.flatMap(({ id: pageId }) => ['desktop', 'narrow'].flatMap(viewport => ['zh', 'en'].map(locale =>
    ({ pageId, path: [pageId, viewport, locale].join('-') + '.png', platform: 'web', viewport, locale }))));
  const firstViews = new Map(captures.map(c => [c.path, Buffer.from(c.path)]));
  for (const shot of captures) await writeFile(join(ctx.cwd, shot.path), shot.path);
  await writeFile(join(ctx.cwd, paths.visualSelection), JSON.stringify({ version: 1, runId: run.id, focus, decision }));
  for (const size of ['desktop', 'narrow']) await writeFile(join(ctx.cwd, '.appfoundry/visual-b-' + size + '.png'), size);
  const handoff = await visualHandoff(ctx.cwd, run);
  // A prototype replay receives the bound plan directly, even without a prior run summary.
  const assess = identity => reviewPrototypes({ ...ctx, webTasks, pages, captures, firstViews, handoff,
    callModel(pass, { prompt, parseResponse }) {
      if (pass === 'visual-glance') {
        assert.doesNotMatch(prompt, /consumerFirstViews|paper tag/);
        return parseResponse(reading);
      }
      const { consumerFirstViews, readings } = JSON.parse(prompt.split('\n\n').at(-1));
      assert.deepEqual(consumerFirstViews, captures.slice(0, 4).map(c => c.path));
      return parseResponse({ observations: pages.map(({ id: pageId }) => ({ pageId, desktop: 'Wide', narrow: 'Compact' })),
        consistency: 'Shared typography', issues: [], comparisons: comparisons(readings).map(item => ({
          ...item, identity: item.path === 'home-narrow-en.png' ? identity :
            consumerFirstViews.includes(item.path) ? 'distinctive' : 'other-audience',
          signatureEvidence: item.path === 'home-narrow-en.png' && identity === 'generic'
            ? 'The paper tag appears only inside the closed form.' : 'The invitation is a folded paper tag.',
        })) });
    } });
  const rejected = await assess('generic');
  assert.deepEqual(rejected.issues.map(item => item.path), ['home-narrow-en.png']);
  assert.match(rejected.issues[0].defect, /paper tag/);
  assert.match(rejected.issues[0].correction, /zero records/);
  await assert.rejects(assess('other-audience'), /Wrong audience/);
  const report = await assess('distinctive');
  const replay = async () => {
    await writeFile(join(ctx.cwd, paths.visualReview), JSON.stringify(report));
    await verifyVisualEvidence(ctx.cwd, { ...run, webTasks: { inputs: 'digest' } }, captures, pages, webTasks);
  };
  await replay();
  report.comparisons[0].identity = 'generic';
  await assert.rejects(replay(), /Unresolved first-view identity/);
  report.comparisons[0].identity = 'distinctive';
  report.comparisons.at(-1).identity = 'distinctive';
  await assert.rejects(replay(), /Wrong audience/);
});

test('blind readings precede the brief, bind to each render and require corroborated corrections', async t => {
  const ctx = await fixture(t);
  const captures = ['desktop', 'narrow', 'tablet'].map(viewport =>
    ({ pageId: 'secret', path: 'secret-' + viewport + '.png', platform: 'web', viewport }));
  const firstViews = new Map();
  for (const shot of captures) {
    await writeFile(join(ctx.cwd, shot.path), 'full page');
    firstViews.set(shot.path, Buffer.from('viewport'));
  }
  await writeFile(join(ctx.cwd, paths.visualSelection), JSON.stringify({ version: 1, runId: run.id, focus, decision }));
  for (const size of ['desktop', 'narrow']) await writeFile(join(ctx.cwd, '.appfoundry/visual-b-' + size + '.png'), size);
  const visited = new Set();
  const entrances = new Map([[captures[1].path, Buffer.from('live frame')]]);
  const motionFiles = [];
  const assess = (modify, pages) => reviewPrototypes({ ...ctx, captures, firstViews, entrances, pages, feedback: 'confidential',
    handoff: awaitHandoff, async callModel(pass, { images, prompt, cwd, parseResponse }) {
      if (pass === 'visual-glance') {
        assert.doesNotMatch(prompt, /secret|confidential|跟进|命令行|firstLook/);
        assert.deepEqual(images, [join(cwd, 'view.png')]);
        assert.equal(await readFile(images[0], 'utf8'), 'viewport');
        visited.add(cwd);
        return parseResponse(reading);
      }
      const { readings, guidance, entranceOrder } = JSON.parse(prompt.split('\n\n').at(-1));
      assert.deepEqual(entranceOrder, [captures[1].path]);
      assert.deepEqual(images.slice(-2), awaitHandoff.images);
      assert.equal(images.length, captures.length + 3);
      assert.equal(await readFile(images.at(-3), 'utf8'), 'live frame');
      motionFiles.push(images.at(-3));
      assert.equal(guidance.signature, decision.signature);
      assert.deepEqual(readings.map(x => x.path), captures.slice(0, 2).map(x => x.path));
      assert.deepEqual(await Promise.all([...visited].map(dir => readdir(dir).catch(e => e.code))), [...visited].map(() => 'ENOENT'));
      const entries = comparisons(readings);
      modify?.(entries);
      return parseResponse({ observations: [{ pageId: 'secret', desktop: 'wide', narrow: 'stacked' }],
        consistency: 'shared detail', issues: [], comparisons: entries });
    } });
  const awaitHandoff = await visualHandoff(ctx.cwd, run);
  const report = await assess();
  assert.equal(visited.size, 2);
  const hierarchy = await assess(rows => {
    for (const row of rows) Object.assign(row, { hierarchy: 'clear' });
    Object.assign(rows[0], { hierarchy: 'example-dominates', verdict: 'advisory' });
  }, [{ id: 'secret', platform: 'web', surface: 'landing' }]);
  assert.equal(hierarchy.issues[0].path, captures[0].path);
  assert.equal(hierarchy.comparisons[0].verdict, 'defect');
  await assert.rejects(assess(rows => rows.pop()), /Missing first impression/);
  await assert.rejects(assess(rows => { rows[0].verdict = 'defect'; }), /targeted correction/);
  for (const file of motionFiles) await assert.rejects(readFile(file), { code: 'ENOENT' });
  await writeFile(join(ctx.cwd, paths.visualReview), JSON.stringify(report));
  await verifyVisualEvidence(ctx.cwd, run, captures);
  await writeFile(join(ctx.cwd, captures[0].path), 'changed');
  await assert.rejects(verifyVisualEvidence(ctx.cwd, run, captures), /outdated/);
});

test('rechecks reuse only byte-identical readings and still review every task in context', async t => {
  const ctx = await fixture(t);
  const captures = ['desktop', 'narrow'].map(viewport =>
    ({ pageId: 'queue', path: viewport + '.png', platform: 'web', viewport }));
  const firstViews = new Map(captures.map(shot => [shot.path, Buffer.from('viewport')]));
  for (const shot of captures) await writeFile(join(ctx.cwd, shot.path), 'full page');
  const task = { id: 'approval', actor: 'manager', market: 'tob', roles: ['operate'], pageIds: ['queue'],
    goal: 'Decide', exploration: 'interaction' };
  const interactionChoices = [{ owner: 'queue', taskIds: ['approval'], signature: 'Inline evidence comparison' }];
  const readingCache = new Map();
  let glances = 0, reviews = 0;
  const assess = () => reviewPrototypes({ ...ctx, run: { ...run, protocolVersion: 34, webTasks: { tasks: [task] } },
    captures, firstViews, pages: [{ id: 'queue' }], handoff: { guidance: {}, images: [] }, interactionChoices, readingCache,
    async callModel(pass, { images, prompt, parseResponse }) {
      if (pass === 'visual-glance') {
        glances++;
        assert.doesNotMatch(prompt, /Inline evidence|manager/);
        return parseResponse(reading);
      }
      reviews++;
      const data = JSON.parse(prompt.split('\n\n').at(-1));
      assert.match(prompt, /No static studies/);
      assert.deepEqual(data.interactionChoices, interactionChoices);
      assert.equal(data.pageScope[0].tasks[0].actor, 'manager');
      assert.equal(data.audiences.tob.weights.modernity, 20);
      assert.equal(images.length, 2);
      assert.equal(data.readings.length, 2);
      return parseResponse({ observations: [{ pageId: 'queue', desktop: 'wide', narrow: 'stacked' }],
        consistency: 'shared comparison', issues: [], comparisons: comparisons(data.readings) });
    } });
  await assess();
  const report = await assess();
  assert.deepEqual(report.interactionChoices, interactionChoices);
  assert.equal(glances, 2);
  firstViews.set(captures[0].path, Buffer.from('new viewport'));
  await assess();
  assert.equal(glances, 3);
  await writeFile(join(ctx.cwd, captures[1].path), 'new below the fold');
  await assess();
  assert.equal(glances, 4);
  assert.equal(reviews, 4);
});
