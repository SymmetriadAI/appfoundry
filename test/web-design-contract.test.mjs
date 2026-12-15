import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateTokens } from '../lib/stage-validation.mjs';
import styles from '../docs/design-guidelines/style-library/catalog.json' with { type: 'json' };
import { loadSelectedDesignReferences } from '../lib/design-references.mjs';
import { prototypeLocales } from '../lib/stage-prototype.mjs';
import { contrastRatio, validatePageDesign, validateWebTokens } from '../lib/web-design-contract.mjs';

const tokens = {
  meta: { styleId: 'modern-saas', motionStyleId: 'functional-motion', theme: 'light', density: 'comfortable' },
  color: {
    background: '#F3F6FA', surface: '#FFFFFF', surfaceSubtle: '#ECF2F8', text: '#172739', textMuted: '#4E6379',
    border: '#D7E0EA', borderControl: '#71859D', focus: '#306DEA', accent: '#164DB0', onAccent: '#FFFFFF',
    successText: '#1C6951', successBg: '#EDF8F2', warningText: '#885409', warningBg: '#FFF6DF',
    dangerText: '#A02C34', dangerBg: '#FFF0F0',
  },
  typography: {
    family: 'Inter, system-ui',
    sizes: { heading: 28, section: '18px', body: 15, caption: 13 },
    lineHeights: { heading: 1.25, section: 1.3, body: 1.55, caption: 1.4 },
    measure: '66ch', locales: { zh: { bodyLineHeight: 1.6 } },
  },
  motion: { duration: { fast: 100, normal: 160, panel: 200 }, easing: { standard: 'ease', enter: 'ease-out', exit: 'ease-in' },
    reducedMotion: 'static', patterns: ['route-transition'] },
};

test('v12 canonicalizes a numeric draft measure once and keeps saved tokens strict and read-only', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-measure-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const file = join(cwd, '.appfoundry/design-tokens.json');
  const run = { protocolVersion: 12, platforms: ['web'] };
  const set = measure => writeFile(file, JSON.stringify({ version: 1, ...tokens,
    typography: { ...tokens.typography, measure }, spacing: { sm: 8 } }));
  await set(64.5);
  await assert.rejects(validateTokens(cwd, run), /measure/);
  await assert.rejects(validateTokens(cwd, { ...run, protocolVersion: 11 }, { draft: true }), /measure/);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).typography.measure, 64.5);
  await validateTokens(cwd, run, { draft: true });
  assert.equal((await validateTokens(cwd, run)).typography.measure, '64.5ch');
  for (const bad of [0, -1, '32px', null]) {
    await set(bad);
    await assert.rejects(validateTokens(cwd, run, { draft: true }), /measure/);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).typography.measure, bad);
  }
});

test('v33 enforces measurable color pairs in the actual relaxed handoff without imposing a palette', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-color-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const run = { protocolVersion: 33, platforms: ['web'], mode: 'new' };
  const set = color => writeFile(join(cwd, '.appfoundry/design-tokens.json'), JSON.stringify({
    version: 1, typography: tokens.typography, spacing: { sm: 8 },
    color: { text: '#111111', background: '#ffffff', accent: '#ffda00', ...color },
  }));
  await set({});
  await validateTokens(cwd, run);
  await set({ text: '#FFFFFF' });
  await assert.rejects(validateTokens(cwd, run, { draft: true }), /text vs color.background is 1.00/);
  await validateTokens(cwd, { ...run, protocolVersion: 32 });
  await set({ text: '#00000010', background: '#ffffffff' });
  await assert.rejects(validateTokens(cwd, run), /requires 4.5/);
  await set({ focus: '#ffffff', surface: '#ffffff' });
  await assert.rejects(validateTokens(cwd, run), /focus vs color.background/);
  await set({ focus: '#eaeaea', surface: '#eaeaea', background: '#000000', text: '#ffffff' });
  await assert.rejects(validateTokens(cwd, run), /text vs color.surface/);
});

test('standard design permits original and mixed references, static interfaces and custom timing', () => {
  const custom = structuredClone(tokens);
  custom.meta = { theme: 'dark', density: 'compact' };
  delete custom.motion;
  delete custom.typography.measure;
  custom.typography.sizes.heading = 20;
  custom.typography.lineHeights.heading = 1.1;
  assert.doesNotThrow(() => validateWebTokens(custom));

  custom.meta.styleId = 'field-notebook';
  custom.meta.referenceIds = ['swiss', 'bento-grid', 'paper-e-ink', 'local-archive'];
  custom.typography.measure = '82.5ch';
  custom.motion = { reducedMotion: 'static' };
  assert.doesNotThrow(() => validateWebTokens(custom));

  custom.meta.motionStyleId = 'ink-diffusion';
  custom.motion = structuredClone(tokens.motion);
  custom.motion.duration = { fast: 0, normal: 320, panel: 450, narrative: 900 };
  delete custom.motion.patterns;
  assert.doesNotThrow(() => validateWebTokens(custom));
  custom.motion.patterns = ['route-transition', 'ink-spread'];
  assert.doesNotThrow(() => validateWebTokens(custom));
});

test('standard tokens still reject poor readability, invalid IDs and unsafe motion values', () => {
  assert.doesNotThrow(() => validateWebTokens(tokens));
  const cases = [
    [draft => { draft.color.onAccent = '#71859D'; }, /onAccent vs color.accent/],
    [draft => { draft.color.warningText = '#FAEAC0'; }, /warningText vs color.warningBg/],
    [draft => { draft.color.focus = '#FFFFFF'; }, /focus vs color.background/],
    [draft => { draft.typography.sizes.body = 13; }, /typography.sizes/],
    [draft => { draft.typography.sizes.heading = '20vw'; }, /typography.sizes/],
    [draft => { draft.typography.lineHeights.heading = 0; }, /lineHeights/],
    [draft => { draft.typography.lineHeights.body = 1.1; }, /lineHeights/],
    [draft => { draft.typography.measure = '0ch'; }, /measure/],
    [draft => { draft.typography.locales.zh.bodyLineHeight = 1.4; }, /locales.zh/],
    [draft => { draft.meta.styleId = '../other'; }, /meta.styleId/],
    [draft => { draft.meta.motionStyleId = null; }, /meta.motionStyleId/],
    [draft => { draft.meta.referenceIds = ['swiss', 'swiss']; }, /meta.referenceIds/],
    [draft => { draft.meta.referenceIds = ['swiss', 5]; }, /meta.referenceIds/],
    [draft => { draft.motion.reducedMotion = 'live'; }, /reducedMotion/],
    [draft => { delete draft.motion.easing; }, /motion.easing/],
    [draft => { draft.motion.easing.enter = 'cubic-bezier(0,0,2,1)'; }, /valid standard/],
    [draft => { draft.motion.duration.normal = -1; }, /integer milliseconds/],
    [draft => { draft.motion.duration.narrative = 0.5; }, /integer milliseconds/],
    [draft => { draft.motion.patterns.push('route-transition'); }, /distinct/],
    [draft => { draft.motion.patterns = 'route-transition'; }, /motion.patterns/],
  ];
  const expressive = structuredClone(tokens);
  expressive.motion.patterns = ['hero-choreography', 'interactive-showcase', 'scroll-depth', 'surface-highlight'];
  assert.doesNotThrow(() => validateWebTokens(expressive));
  for (const medium of ['product-ui-stage', 'bespoke-imagery', 'hybrid']) {
    const withMedium = structuredClone(tokens);
    withMedium.meta.visualMedium = medium;
    assert.doesNotThrow(() => validateWebTokens(withMedium));
  }
  const badMedium = structuredClone(tokens);
  badMedium.meta.visualMedium = 'abstract-3d';
  assert.throws(() => validateWebTokens(badMedium), /meta\.visualMedium/);
  for (const [modify, error] of cases) {
    const draft = structuredClone(tokens);
    modify(draft);
    assert.throws(() => validateWebTokens(draft), error);
  }
});

const landing = {
  id: 'welcome', platform: 'web', surface: 'landing', layoutArchetype: 'editorial-landing',
  primaryFocalPoint: 'Headline and example', primaryAction: 'Get started',
  hierarchy: { p0: ['Headline', 'Get started'], p1: ['Proof'], p2: ['FAQ'] },
  transitions: [{ to: 'workspace', pattern: 'cross-document' }],
  sectionChoreography: [
    { section: 'hero', pattern: 'hero-choreography' },
    { section: 'demo', pattern: 'interactive-showcase' },
    { section: 'artwork', pattern: 'scroll-depth' },
  ],
};
const product = { id: 'workspace', platform: 'web', surface: 'product' };

test('static pages can omit choreography and choose original layouts without losing navigation checks', () => {
  const minimal = { id: 'poster', platform: 'web', surface: 'landing', primaryAction: null };
  const pages = [minimal, product];
  assert.doesNotThrow(() => validatePageDesign(minimal, pages));
  assert.doesNotThrow(() => validatePageDesign({
    ...minimal, layoutArchetype: 'vertical-timeline', transitions: [{ to: 'workspace', pattern: 'ink-spread' }],
    sectionChoreography: [{ section: 'excerpt', pattern: 'page-turn' }],
  }, pages));
  assert.throws(() => validatePageDesign(product, pages), /primaryAction/);
  for (const [field, value] of [
    ['layoutArchetype', '   '], ['primaryFocalPoint', []], ['hierarchy', {}], ['transitions', null],
    ['sectionChoreography', 'none'],
  ]) {
    assert.throws(() => validatePageDesign({ ...minimal, [field]: value }, pages), new RegExp(field));
  }
  assert.throws(() => validatePageDesign({
    ...minimal, transitions: [{ to: '/offsite', pattern: 'ink-spread' }],
  }, pages), /route transition/);
  assert.throws(() => validatePageDesign({
    ...minimal, sectionChoreography: [{ section: 'excerpt', pattern: 'page-turn' }, { section: 'excerpt', pattern: 'ink' }],
  }, pages), /duplicate section/);
});

test('page hierarchy and choreography link to real page IDs and choose one bilingual example per surface', () => {
  assert.doesNotThrow(() => validatePageDesign(landing, [landing, product]));
  assert.doesNotThrow(() => validatePageDesign({
    ...landing, route: '/', transitions: [{ to: '/app', pattern: 'cross-document' }],
  }, [{ ...landing, route: '/' }]));
  assert.throws(() => validatePageDesign({
    ...landing, route: '/', transitions: [{ to: '//evil.example/app', pattern: 'cross-document' }],
  }, [{ ...landing, route: '/' }]), /route transition/);
  assert.throws(() => validatePageDesign({
    ...landing, route: '/', transitions: [{ to: '/', pattern: 'cross-document' }],
  }, [{ ...landing, route: '/' }]), /route transition/);
  assert.throws(() => validatePageDesign({
    ...landing, route: '/', transitions: [{ to: '/app', pattern: 'route-transition' }],
  }, [{ ...landing, route: '/' }]), /route transition/);
  assert.throws(() => validatePageDesign(landing, [landing]), /route transition/);
  assert.throws(() => validatePageDesign({ ...landing, hierarchy: { ...landing.hierarchy, p2: ['Headline'] } }, [landing, product]), /multiple hierarchy/);
  assert.throws(() => validatePageDesign({ ...landing, sectionChoreography: [{ section: 'hero', pattern: 'none' }] }, [landing, product]), /invalid or duplicate section/);
  const pages = [landing, { ...landing, id: 'story' }, product];
  assert.deepEqual(prototypeLocales(pages, { protocolVersion: 8, platforms: ['web'] }), ['workspace', 'welcome']);
  assert.equal(prototypeLocales(pages, { protocolVersion: 7, platforms: ['web'] }).length, 3);
});

test('selected references deliver full style guidance, real font weights and only matching recipes', async () => {
  const { context, images } = await loadSelectedDesignReferences(tokens, [landing], { includeImages: true });
  assert.equal(context.style.id, 'modern-saas');
  assert.equal(context.style.guidelines.length, 5);
  assert.ok(Array.isArray(context.style.examples) && context.style.examples.length > 0);
  assert.ok(context.style.examples.every(({ title, url, observe }) => title && url.startsWith('https://') && observe));
  assert.ok(Array.isArray(context.style.sources) && context.style.sources.length > 0);
  assert.deepEqual(context.motion.guidelines, styles.find(item => item.id === context.motion.id).guidelines);
  assert.ok(Array.isArray(context.motion.examples) && context.motion.examples.length > 0);
  assert.ok(Array.isArray(context.motion.sources) && context.motion.sources.length > 0);
  assert.ok(context.typefaces.Inter.weights.includes(700));
  assert.ok(context.typefaces.Inter.fallbacks.length);
  assert.deepEqual(context.motionRecipes.map(({ id }) => id), [
    'route-transition', 'cross-document', 'hero-choreography', 'interactive-showcase', 'scroll-depth',
  ]);
  assert.ok(context.motionRecipes.every(({ properties, avoidWhen, example }) =>
    Array.isArray(properties) && properties.length > 0 && typeof avoidWhen === 'string' && example === undefined));
  const withExamples = await loadSelectedDesignReferences(tokens, [landing], {
    includeImages: false, includeMotionExamples: true,
  });
  assert.ok(withExamples.context.motionRecipes.every(({ example, properties, avoidWhen }) =>
    typeof example === 'string' && example.length > 0 && Array.isArray(properties) && typeof avoidWhen === 'string'));
  assert.match(images[0], /\/modern-saas\.webp$/);
  for (const style of styles.filter(entry => entry.kind === 'ui')) {
    for (const palette of Object.values(style.grammar.themes)) {
      for (const [fg, bg] of [['onBg', 'bg'], ['onSurface', 'surface'], ['onAccent', 'accent']]) {
        assert.ok(contrastRatio(palette[fg], palette[bg]) >= 4.5, `${style.id}: ${fg}`);
      }
    }
    assert.ok(Object.values(style.recommendedMotion).flat().every(id => styles.some(item => item.kind === 'motion' && item.id === id)));
  }
});
