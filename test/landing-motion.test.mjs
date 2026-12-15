import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { landingAuditPath, landingInteractions, landingPlans, motionPlanPath } from '../lib/landing-plan.mjs';
import { measureLandingMotion } from '../lib/landing-motion.mjs';
import { interactionChecks, readInteractionEvidence } from '../lib/interaction-evidence.mjs';
import { measureHeadline } from '../lib/headline.mjs';
import { capturePrototypes } from '../lib/stage-prototype.mjs';
import { reactPage, reactStyles } from '../lib/react-prototype.mjs';
import { paths } from '../lib/stage-files.mjs';
import { reviewPrototypes } from '../lib/visual-selection.mjs';
import { comparisons, reading } from '../test-support/visual-studies.mjs';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { experienceIntent } from '../lib/web-experience.mjs';
import { planPaths, verifyFreeze } from '../lib/stage-plan.mjs';

const run = { protocolVersion: 31, platforms: ['web'], mode: 'new' };
const step = { id: 'steps', trigger: 'switch', pattern: 'move', durationMs: 360, intent: 'Move the selected step into focus while navigation stays still.' };
const reveal = { id: 'result', trigger: 'scroll', pattern: 'fade', durationMs: 360, intent: 'Reveal the final result as it enters the viewport.' };
const pagePlan = { id: 'home', platform: 'web', surface: 'landing', flowIds: ['learn'] };
const acceptance = { cases: [{ id: 'visit', flowIds: ['other', 'learn'], landing: { pageId: 'home' } }] };
const plan = (motionPlan, idea, options) => landingPlans({ ...run, idea, ...options },
  { pages: [{ ...pagePlan, motionPlan }] }, { flows: [] }, '');
const interactions = landingInteractions(plan({ steps: [step, reveal] }), acceptance, { pages: [pagePlan] });

test('v33 scopes normal motion and required triggers independently of neighboring surfaces', () => {
  const still = { steps: [], staticReason: 'A short, quiet introduction.' };
  const mixed = motionPlan => ({ pages: [{ ...pagePlan, motionPlan }, { platform: 'web', surface: 'product' }] });
  const assess = (idea, motionPlan, product = '') => landingPlans({ ...run, protocolVersion: 33, idea },
    mixed(motionPlan), { flows: [] }, product);
  const product = idea => experienceIntent({ ...run, protocolVersion: 33, idea }, {});
  for (const idea of ['官网需要滚动淡入动效。工作台不要动画。', '官网，滚动淡入，工作台保持静态。',
    'Use a scroll reveal on the landing page, but keep the workspace static.']) {
    assert.equal(product(idea).staticOnly, true);
    assert.doesNotThrow(() => assess(idea, { steps: [reveal] }));
    assert.throws(() => assess(idea, still), /visible change/);
    assert.throws(() => assess(idea, { steps: [step] }), /scroll/);
  }
  const idea = '官网不要动画。工作台的模块切换需要动效。';
  assert.equal(product(idea).staticOnly, false);
  assert.equal(product(idea).motionRequested, true);
  assert.doesNotThrow(() => assess(idea, still));
  assert.throws(() => assess(idea, { steps: [step] }), /static/);
  assert.doesNotThrow(() => assess('官网需要滚动淡入动效。', { steps: [reveal] }, '工作台不要动画。'));
  assert.doesNotThrow(() => assess('官网模块切换有动效，工作台有滚动淡入。', { steps: [step] }));
  assert.throws(() => assess('全站不要动画。', { steps: [step] }), /static/);
  assert.equal(product('全站不要动画。').staticOnly, true);
  assert.equal(product('工作台支持减少动态效果。').staticOnly, false);
});

test('landing plans respect static mode, scope, requested triggers and prior frozen protocols', () => {
  const still = { steps: [], staticReason: 'Short single-view article with a single link.' };
  assert.deepEqual(plan(undefined, '', { protocolVersion: 30 }), []);
  assert.deepEqual(plan(undefined, '', { mode: 'incremental' }), []);
  assert.throws(() => plan(), /motionPlan/);
  assert.throws(() => plan({ steps: [] }), /staticReason/);
  assert.throws(() => plan({ steps: [step, step] }), /Duplicate/);
  assert.throws(() => plan({ steps: [{ ...step, durationMs: 5 }] }), /Invalid/);
  assert.throws(() => plan({ steps: [step] }, '不要动画'), /static/);
  assert.throws(() => plan(still, '模块切换加入动效'), /visible change/);
  assert.throws(() => plan({ steps: [reveal] }, '模块切换加入动效'), /reversible/);
  assert.throws(() => plan({ steps: [step] }, '滚动进入时有淡入动效'), /scroll/);
  assert.throws(() => plan({ steps: [step] }, 'Add a scroll reveal'), /scroll/);
  assert.equal(plan(still, '支持减少动态效果')[0].staticReason, still.staticReason);
  assert.equal(plan(still, 'Landing page with reduced motion support')[0].staticReason, still.staticReason);
  const mixed = { pages: [{ ...pagePlan, motionPlan: still }, { platform: 'web', surface: 'product' }] };
  assert.throws(() => landingPlans({ ...run, idea: '官网需要转场' }, mixed, { flows: [] }, ''), /visible change/);
  assert.equal(landingPlans({ ...run, idea: '工作台需要转场' }, mixed, { flows: [] }, '').length, 1);
  assert.deepEqual(interactions.map(s => s.width), [1440, 390, 1440, 390]);
  assert.deepEqual(interactions.map(s => s.frameAudit), ['capture', 'capture', 'capture', 'timing']);
  assert.ok(interactions.every(s => s.caseId === 'visit' && s.flowId === 'learn' && s.pageId === 'home'));
});

test('contract sealing locks the validated landing plan, executable probes and acceptance mapping', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-motion-plan-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  const spec = { ...run, id: 'publish-steps' };
  const flow = { id: 'learn', platform: 'web', audienceId: 'user', trigger: 'Open the public guide',
    steps: ['Review the next step'], success: 'Identify the publication date', edgeCases: ['Offline'] };
  await writeFile(join(cwd, paths.product), 'Guide for publishing a project');
  await writeFile(join(cwd, paths.brief), JSON.stringify({ version: 1,
    audiences: [{ id: 'user', name: 'Publisher', needs: ['Learn to publish'] }], flows: [flow] }));
  spec.planDigest = await preparePlan(cwd, spec, { landing: true, motionPlan: { steps: [step] } });
  await verifyFreeze(cwd, spec);
  const data = file => readFile(join(cwd, file), 'utf8').then(JSON.parse);
  assert.deepEqual((await data(motionPlanPath)).landing[0].steps, [step]);
  const { interactions } = await data(planPaths.acceptance);
  assert.deepEqual(interactions.map(s => s.id), ['landing-steps-1440', 'landing-steps-390']);
  assert.ok(interactions.every(s => s.caseId === 'ui-review'));
  const file = join(cwd, landingAuditPath);
  await writeFile(file, 'export default null;');
  await assert.rejects(verifyFreeze(cwd, spec), /changed/);
});

const ui = `<style>
  @media(prefers-reduced-motion:no-preference) {
    article {transition: transform 360ms linear}
    article[data-af-view="b"] {transform: translateX(32px)}
    section {opacity: 0; transition:opacity 360ms linear}
    section.visible {opacity: 1}
  }
  section {margin-top:125vh;height:500px}
  h1 {font: 700 60px/1.05 sans-serif}
</style>
<h1>一键生成<span>网站</span><br>吧</h1>
<button data-af-next="steps" onclick="show('b')">Next</button>
<button data-af-back="steps" onclick="show('a')">Back</button>
<article data-af-scene="steps" data-af-view="a">Panel a</article>
<section data-af-scene="result">Result</section>
<script>
function show(name) {
  const scene = document.querySelector('article');
  scene.dataset.afView = name;
  scene.innerText = 'Panel ' + name;
}
new IntersectionObserver(entries => {
  if(entries[0].isIntersecting) entries[0].target.classList.add('visible');
}).observe(document.querySelector('section'));
</script>`;

test('frozen probes exercise real controls and scroll, attach live frames and bind each proof to its mode', { skip: chromiumUnavailable }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-proof-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const target = file => join(cwd, '.appfoundry', file);
  await mkdir(target(''));
  for (const file of ['motion-audit.mjs', 'landing-motion.mjs']) {
    await copyFile(new URL('../lib/' + file, import.meta.url), target(file));
  }
  await writeFile(target('acceptance.json'), JSON.stringify({ interactions }));
  const { recordLandingMotion } = await import(pathToFileURL(target('landing-motion.mjs')));
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const check = { kind: 'web-e2e', caseIds: ['visit'], flowIds: ['learn'] };
  const entries = interactionChecks(interactions, [check]).get(check);
  assert.equal(entries.length, 8);
  let captured = 0;
  for (const entry of entries) {
    const { width, id, trigger } = entry.step;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
      reducedMotion: entry.mode === 'normal' ? 'no-preference' : 'reduce' });
    await page.setContent(ui);
    if (width === 1440) {
      const heading = await page.evaluate(measureHeadline, 'h1');
      assert.deepEqual(heading.counts, [6, 1]);
      assert.deepEqual(heading.risks, ['short-final-line', 'dense-display']);
    }
    await recordLandingMotion(page, id);
    const proof = await readInteractionEvidence(cwd, entry);
    if (proof.trace.midpoint?.status === 'captured') captured++;
    assert.ok(proof.trace.timing.sampledIntervals > 0);
    assert.equal(proof.trace[trigger === 'switch' ? 'spatial' : 'fade'], entry.mode === 'normal');
    if (trigger === 'switch') assert.ok(proof.reversed && proof.back.timing.reversalMs < 360);
    await page.close();
  }
  assert.ok(captured > 0);
  const [first] = entries;
  await assert.rejects(readInteractionEvidence(cwd, { ...first, mode: 'reduced' }), /preference/);
  const file = join(cwd, first.path);
  const bad = JSON.parse(await readFile(file, 'utf8'));
  bad.reversalMs = 1000;
  await writeFile(file, JSON.stringify(bad));
  await assert.rejects(readInteractionEvidence(cwd, first), /rapid reversal/);
  bad.trace.changes = [0, 10000];
  await writeFile(file, JSON.stringify(bad));
  await assert.rejects(readInteractionEvidence(cwd, first), /frame timing/);
});

test('decoration, missing motion, ignored reduced mode and broken controls fail a landing probe', { skip: chromiumUnavailable }, async t => {
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const probe = () => measureLandingMotion(page, interactions[0]);
  await page.setContent(ui.replace('transition: transform', 'transition: color'));
  await assert.rejects(probe(), /no visible move/);
  await page.setContent(ui.replace('article {transition', 'button {transition').replace('article[data-af-view="b"]', 'button:focus'));
  await assert.rejects(probe(), /no visible move/);
  await page.setContent(ui.replace("show('a')", "show('b')"));
  await assert.rejects(probe(), /no visible move|return lost/);
  await page.setContent(ui.replace("scene.innerText = 'Panel ' + name;", ''));
  await assert.rejects(probe(), /visible content/);
  await page.setContent(ui.replace('no-preference', 'reduce'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await assert.rejects(probe(), /visible and settled|immediate/);
});

test('isolated React preview sends real three-frame sequences to review and requires every locale and width', { skip: chromiumUnavailable }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-preview-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await writeFile(join(cwd, paths.tokens), JSON.stringify({ typography: { sizes: { body: 16 } } }));
  await writeFile(join(cwd, reactStyles), ui.split('<style>')[1].split('</style>')[0] + ' article{width:70%} h1{font-size:26px}');
  await writeFile(join(cwd, reactPage('home')), `import React from 'react';
    export default function Home({locale,setLocale}) {
      const [state,change] = React.useState('a');
      const en = locale === 'en';
      return <main>
        <header><div data-locale-switcher=""><button onClick={()=>setLocale('en')}>English</button>
          <button onClick={()=>setLocale('zh-CN')}>中文</button></div></header>
        <h1>{en ? 'Publish your work' : '发布你的作品'}</h1>
        <button data-af-next="steps" onClick={()=>change('b')}>{en ? 'Next' : '继续'}</button>
        <button data-af-back="steps" onClick={()=>change('a')}>{en ? 'Back' : '返回'}</button>
        <article data-af-scene="steps" data-af-view={state}>{en ? 'Step' : '步骤'} {state}</article>
      </main>
    }`);
  const pages = [{ ...pagePlan, title: 'Home', primaryAction: null, motionPlan: { steps: [step] } }];
  const ctx = { cwd, run: { ...run, id: 'preview' }, catalog: { pages } };
  const capture = await capturePrototypes(ctx);
  const measured = capture.diagnostics.filter(d => d.choreography);
  assert.equal(measured.length, 4);
  for (const d of measured) {
    assert.deepEqual(d.choreography.map(m => m.reduced), [false, true], JSON.stringify(d.findings));
  }
  assert.ok(capture.clips.size >= 1);
  const assess = effect => reviewPrototypes({ ...ctx, ...capture, pages, captures: capture.newImages,
    handoff: { images: [], guidance: {} }, async callModel(pass, { prompt, images, parseResponse }) {
      if (pass === 'visual-glance') {
        assert.equal(images.length, 1);
        assert.doesNotMatch(prompt, /motionEvidence|clipOrder/);
        return parseResponse(reading);
      }
      const { readings, motionEvidence, clipOrder, entranceOrder = [] } = JSON.parse(prompt.split('\n\n').at(-1));
      assert.equal(motionEvidence.length, 4);
      assert.equal(clipOrder.length, capture.clips.size);
      const frames = images.slice(capture.newImages.length + entranceOrder.length);
      const expected = clipOrder.flatMap(c => capture.clips.get(c.path + '#' + c.id));
      assert.equal(frames.length, expected.length);
      for (const [index, file] of frames.entries()) assert.ok((await readFile(file)).equals(expected[index]));
      const motion = motionEvidence.map(({ path }) => ({ path, observation: 'Controls remain visible', verdict: 'uncertain' }));
      effect(motion);
      return parseResponse({ observations: [{ pageId: 'home', desktop: 'wide', narrow: 'stacked' }],
        consistency: 'shared layout', issues: [], comparisons: comparisons(readings).map(item => ({ ...item, hierarchy: 'clear' })), motion });
    } });
  await assert.rejects(assess(items => items.pop()), /Missing landing motion review/);
  const defect = await assess(items => Object.assign(items[0], { verdict: 'defect', observation: 'Text crosses the return control.' }));
  assert.equal(defect.issues[0].defect, 'Text crosses the return control.');
  const revised = await assess(items => { items[0].verdict = 'clear'; });
  assert.deepEqual(revised.issues, []);
});
