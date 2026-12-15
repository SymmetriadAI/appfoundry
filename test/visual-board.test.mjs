import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BENCHMARK_CASES } from '../lib/landing-eval.mjs';
import { fingerprint, paths, readJSON } from '../lib/stage-files.mjs';
import { representativeScenes } from '../lib/visual-board.mjs';
import { selectVisuals, visualHandoff } from '../lib/visual-selection.mjs';
import { compileWebTasks, taskRubrics, webTaskPlan } from '../lib/web-task-plan.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { decision, focus, studies } from '../test-support/visual-studies.mjs';

const run = { id: 'photography', protocolVersion: 33, platforms: ['web'], mode: 'new' };
const product = 'Studio. View the work, browse photos and approve a revision.';
const flows = [
  ['learn', 'guest', 'Open the marketing page', 'Read the offering', 'Request a sample'],
  ['pick', 'client', 'Open the gallery', 'Browse photos', 'Choose a photo'],
  ['approve', 'staff', 'Open the revision queue', 'Approve photo B', 'See the delivered revision'],
].map(([id, audienceId, trigger, step, success]) => ({
  id, platform: 'web', audienceId, trigger, steps: [step], success, edgeCases: ['Unavailable'],
}));
const brief = { version: 1, flows, audiences: flows.map(f => ({ id: f.audienceId, name: f.audienceId, needs: [f.success] })) };
const themes = Object.fromEntries(['A', 'B', 'C'].map(signature => [signature, {
  signature, typography: 'Grotesk and serif', palette: 'Ink blue and sand', layout: 'Asymmetric margin',
}]));

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'af-brand-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.appfoundry'));
  await writeFile(join(cwd, paths.brief), JSON.stringify(brief));
  await writeFile(join(cwd, paths.product), product);
  const webTasks = await webTaskPlan(cwd, run, { write: true });
  const counts = new Map();
  const panels = [];
  const callModel = async (pass, { prompt, parseResponse, images, sandbox, imageGeneration }) => {
    assert.equal(sandbox, 'read-only');
    assert.equal(imageGeneration, false);
    if (pass === 'visual-brand') return parseResponse(themes);
    const request = prompt.split('\n\n').find(item => item.startsWith('{') && item.includes('"scene"'));
    if (pass === 'visual-board') {
      assert.equal(images.length, 18);
      assert.doesNotMatch(prompt, /data-work|<style>|blocked by the task judge/);
      for (const image of images) assert.equal((await readFile(image)).toString('ascii', 1, 4), 'PNG');
      panels.push(images[0]);
      return parseResponse(decision);
    }
    const { scene, themes: constraints } = JSON.parse(request);
    const flow = flows.find(f => f.id === scene.flowId);
    if (pass === 'visual-focus') return parseResponse({
      ...focus, flowId: flow.id, surface: scene.role === 'narrative' ? 'landing' : 'product',
      task: flow.trigger, copy: { title: flow.id, action: flow.success, fact: flow.steps[0] },
    });
    if (pass === 'visual-studies') {
      counts.set(scene.role, (counts.get(scene.role) ?? 0) + 1);
      assert.deepEqual(constraints, themes);
      return parseResponse(studies);
    }
    assert.equal(pass, 'visual-judge');
    assert.equal(images.length, 6);
    const verdict = structuredClone(decision);
    if (scene.role === 'explore' && counts.get('explore') === 1) {
      verdict.winner = 'A';
      verdict.reviews.A.scores.identity = 5;
      verdict.reviews.B.blocker = 'blocked by the task judge';
    }
    return parseResponse(verdict);
  };
  return { cwd, run, webTasks, product, callModel, panels, counts };
}

test('a single composition can require narrative, discovery and transaction criteria together', () => {
  const { brief, productMarkdown } = BENCHMARK_CASES['solstice-roasters'];
  const plan = compileWebTasks(run, brief, productMarkdown);
  const scenes = representativeScenes(plan);
  assert.equal(scenes.length, 1);
  assert.deepEqual(scenes[0].roles, ['narrative', 'explore', 'operate']);
  assert.ok(Object.values(taskRubrics).every(text => scenes[0].criteria.includes(text)));
  // A landing instruction in the product must never turn a second private
  // task into a marketing page.
  const mixed = compileWebTasks(run, { ...brief, flows: [...brief.flows, flows[2]] }, productMarkdown);
  assert.deepEqual(mixed.tasks[1].roles, ['operate']);
});

test('the single approval study compares browsing and decisions and protects every rendered direction',
  { skip: chromiumUnavailable }, async t => {
    const { cwd } = await setup(t);
    const { brief, productMarkdown: product } = BENCHMARK_CASES['ops-approval-workbench'];
    await writeFile(join(cwd, paths.brief), JSON.stringify(brief));
    await writeFile(join(cwd, paths.product), product);
    const webTasks = await webTaskPlan(cwd, run, { write: true });
    const flow = brief.flows[0];
    const passes = [];
    const callModel = async (pass, { prompt, parseResponse }) => {
      passes.push(pass);
      for (const role of ['explore', 'operate']) assert.ok(prompt.includes(taskRubrics[role]));
      if (pass === 'visual-focus') return parseResponse({ ...focus, surface: 'product', flowId: flow.id,
        copy: { title: 'Release', action: 'Approve', fact: flow.steps[0] } });
      return parseResponse(pass === 'visual-studies' ? studies : decision);
    };
    await selectVisuals({ cwd, run, callModel, product, webTasks });
    assert.deepEqual(passes, ['visual-focus', 'visual-studies', 'visual-judge']);
    const selectionDigest = (await fingerprint(cwd, [paths.visualSelection])).get(paths.visualSelection);
    const resume = () => visualHandoff(cwd, { ...run, webTasks: { selectionDigest } });
    const selected = await resume();
    assert.equal(selected.images.length, 2);
    assert.deepEqual(selected.guidance.task.roles, ['explore', 'operate']);
    const record = await readJSON(cwd, paths.visualSelection);
    const files = Object.keys(record.hashes);
    assert.equal(files.length, 6);
    await writeFile(join(cwd, files.find(file => file.endsWith('-a-narrow.png'))), 'stale');
    await assert.rejects(resume(), /evidence changed/);
    await writeFile(join(cwd, paths.visualSelection), JSON.stringify({ ...record, decision: { ...decision, winner: 'C' } }));
    await assert.rejects(resume(), /decision changed/);
  });

test('cross-scene choice rejects a single-task blocker and re-renders only the affected scene',
  { skip: chromiumUnavailable }, async t => {
    const ctx = await setup(t);
    assert.deepEqual(representativeScenes(ctx.webTasks).map(s => s.flowId), ['learn', 'pick', 'approve']);
    assert.equal((await selectVisuals(ctx)).length, 12);
    assert.equal(ctx.panels.length, 2);
    for (const file of ctx.panels) await assert.rejects(readFile(file), { code: 'ENOENT' });
    assert.deepEqual(Object.fromEntries(ctx.counts), { narrative: 1, explore: 2, operate: 1 });
    const record = await readJSON(ctx.cwd, paths.visualSelection);
    assert.equal(record.scenes.length, 3);
    assert.equal(record.decision.winner, 'B');
    assert.deepEqual(record.rejected[0].incompatible, ['study-1']);
    const selected = await visualHandoff(ctx.cwd, run);
    assert.equal(selected.images.length, 6);
    assert.deepEqual(selected.guidance.direction, themes.B);
    assert.equal(selected.guidance.order[4].role, 'operate');
    assert.ok(selected.images.every(name => /-b-(desktop|narrow)\.png$/.test(name)));
    const file = join(ctx.cwd, paths.visualSelection);
    const altered = structuredClone(record);
    altered.scenes[1].decision.reviews.B.scores.fit = 1;
    await writeFile(file, JSON.stringify(altered));
    await assert.rejects(visualHandoff(ctx.cwd, run), /failed an individual scene/);
    await writeFile(file, JSON.stringify(record));
    await writeFile(selected.images[2], 'changed');
    await assert.rejects(visualHandoff(ctx.cwd, run), /evidence changed/);
  });

test('repeated signatures stop before rendering and never publish a partial choice', async t => {
  const ctx = await setup(t);
  await assert.rejects(selectVisuals({ ...ctx, callModel(pass, { parseResponse }) {
    assert.equal(pass, 'visual-brand');
    return parseResponse({ ...themes, B: themes.A });
  } }), /distinct signatures/);
  await assert.rejects(readJSON(ctx.cwd, paths.visualSelection), /missing/);
});
