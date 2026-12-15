import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { contentDigest } from './assurance.mjs';
import { audienceGuidance } from './audience-design.mjs';
import { verifyRanking } from './design-ranking.mjs';
import { executeTasks } from './task-graph.mjs';
import { taskRubrics } from './web-task-plan.mjs';
import { assert, fingerprint, paths, replaceWorkerOutput, within, MAX_STAGE_IMAGE_BYTES } from './stage-files.mjs';
import { directions, shotPath, widths } from './visual-render.mjs';

const identity = z.string().trim().min(1).max(1200);
const theme = z.strictObject({ signature: identity, typography: identity, palette: identity, layout: identity });
const themes = z.strictObject(Object.fromEntries(directions.map(key => [key, theme])));
export const sceneShot = (index, id, width) => shotPath(index ? 'scene-' + (index + 1) + '-' + id : id, width);
export const boardFiles = size => Array.from({ length: size - 1 }, (_, i) => directions.flatMap(id =>
  widths.map(width => [sceneShot(i + 1, id, width), '场景 ' + (i + 2) + ' · ' + id + (width === 'desktop' ? ' · 桌面' : ' · 窄屏'), 'image']))).flat();

export function visualTask(task, role = task.roles[0]) {
  return { role, roles: task.roles, flowId: task.id, actor: task.actor,
    ...(task.market && { market: task.market, strategy: task.exploration }),
    criteria: task.roles.map(key => taskRubrics[key]).join(' ') };
}

// Spend the comparison budget on contrasting tasks. A second locale or an
// incidental login step does not by itself need another composition study.
export function representativeScenes(plan) {
  if (!plan?.tasks.length) return [];
  const candidates = plan.tasks.filter(task => !task.exploration || task.exploration === 'visual');
  const primary = candidates.filter(task => task.featureIds.length || !/locale|language|语言切换|切换语言/i.test(task.id + ' ' + task.entry));
  const available = primary.length || !candidates[0]?.market ? primary : candidates;
  const result = [];
  for (const role of Object.keys(taskRubrics)) {
    const candidates = available.filter(task => task.roles.includes(role) &&
      !result.some(scene => scene.flowId === task.id && task.pageIds.length < 2));
    const score = task => task.journeyIds.length * 4 + task.featureIds.length + task.steps.length +
      (task.roles.length === 1 ? 2 : 0) + (result.some(scene => scene.flowId === task.id) ? 0 : 10);
    const task = candidates.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))[0];
    if (task) result.push(visualTask(task, role));
  }
  return result;
}

function checkThemes(variants) {
  const values = themes.parse(variants);
  assert(new Set(Object.values(values).map(item => item.signature.toLowerCase())).size === directions.length,
    'The brand directions need distinct signatures.');
  return values;
}

function allows(record, id, accepted) {
  return accepted({ ...record.decision, winner: id }, record.editorial);
}

function boardShots(panels) {
  const images = new Map();
  for (const id of directions) {
    for (const [index, panel] of panels.entries()) {
      for (const width of widths) images.set(sceneShot(index, id, width), panel.shots.get(shotPath(id, width)));
    }
  }
  return images;
}

async function compare(panels, sceneList, context, review, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'af-brand-'));
  try {
    const files = [];
    for (const [path, bytes] of boardShots(panels)) {
      const file = join(dir, basename(path));
      await writeFile(file, bytes, { mode: 0o600 });
      files.push(file);
    }
    const order = panels.map(({ record }, index) => ({ ...sceneList[index], focus: record.focus }));
    // The joint judge sees no code, author reasoning or other judges' scores.
    return await review('visual-board', [
      'Compare three brand directions across real tasks. Attachments are grouped A, B, C. For each direction follow the scene order below, desktop then narrow. Judge one coherent identity across all of these views. Check consistent typography, spacing, color roles, signature, responsive framing and meaningful adaptation to different densities. A visible task failure is a blocker even on one screen.',
      sceneList[0].market ? 'Explain how each identity adapts to every scene at both widths.' :
        'Return scores 1 to 5 and concrete visual evidence for each direction at both widths, weakness and blocker (empty for no blocker). Require three distinct compositions, all dimensions >=3, total >=20, and a viable design for every scene. Return winner none if none qualify. Describe the winning signature and explain adaptations by scene.',
      JSON.stringify({ product: context.product, order }),
    ], files, signal, id => panels.every(({ record }) => record.decision.totals[id].eligible));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function selectBoard(context, sceneList, { selectScene, askBrand, review, accepted }) {
  const { cwd, run, signal, webTasks, onEvent } = context;
  const nodes = [{ id: 'brand', input: webTasks.inputs, requires: [] },
    ...sceneList.map((scene, i) => ({ id: 'study-' + i, requires: ['brand'], scene, index: i })),
    { id: 'compare', requires: sceneList.map((_, i) => 'study-' + i) }];
  const panels = [];
  const rejected = [];
  let previous, invalidate = [];
  for (let round = 1; round <= 2; round++) {
    const jobs = await executeTasks(nodes, async (node, deps, active) => {
      if (node.id === 'brand') {
        await onEvent?.({ type: 'visual-brand', message: '为 ' + sceneList.length + ' 个代表任务制定三套可跨场景使用的品牌方向。' });
        return checkThemes(await askBrand(themes, [
          'Direct the visual identity of one product. Design A, B and C as substantially different visual systems. Specify a recognizable signature, typography, palette, spatial composition and how each adapts to the tasks. Respect existing brand and content constraints. Use no fictional copy or business claims.',
          JSON.stringify({ product: context.product, scenes: sceneList, ...audienceGuidance(sceneList), previous: rejected.at(-1) }),
        ], active));
      }
      if (node.scene) {
        const panel = await selectScene({ ...context, signal: active, scene: node.scene, themes: deps.brand,
          boardFeedback: rejected.at(-1), content: node.scene.role === 'narrative' ? context.content : undefined });
        panels[node.index] = panel;
        return { ...panel.record, sha256: [...panel.shots.values()].map(bytes => createHash('sha256').update(bytes).digest('hex')) };
      }
      await onEvent?.({ type: 'visual-board', message: '正在横向比较 ' + (panels.length * 6) + ' 张画面，逐项检查品牌与任务适配。' });
      return compare(panels, sceneList, context, review, active);
    }, { signal, invalidate, previous });
    const decision = jobs.at(-1).value;
    const incompatible = panels.flatMap(({ record }, i) =>
      decision.winner !== 'none' && !allows(record, decision.winner, accepted) ? ['study-' + i] : []);
    if (accepted(decision) && !incompatible.length) {
      signal?.throwIfAborted();
      const shots = boardShots(panels);
      for (const [path, bytes] of shots) await replaceWorkerOutput(cwd, path, bytes);
      const hashes = Object.fromEntries(await fingerprint(cwd, [...shots.keys()]));
      const scenes = panels.map(({ record }, index) => ({ ...sceneList[index], ...record }));
      const record = { version: 2, protocolVersion: run.protocolVersion, runId: run.id, inputs: webTasks.inputs,
        focus: scenes[0].focus, themes: jobs[0].value, decision, rejected, scenes, hashes,
        tasks: jobs.map(({ value, ...receipt }) => receipt) };
      await replaceWorkerOutput(cwd, paths.visualSelection, JSON.stringify(record, null, 2) + '\n');
      await onEvent?.({ type: 'visual-selected', message: '跨场景共同选用方向 ' + decision.winner + '。' + decision.comparison });
      return boardFiles(scenes.length);
    }
    // A local failure keeps the other panels and the shared brand stable.
    // A failed joint identity forces a fresh set of dependent studies.
    invalidate = accepted(decision) && incompatible.length ? incompatible : ['brand'];
    rejected.push({ decision, incompatible });
    previous = jobs;
    await onEvent?.({ type: 'visual-rejected', message: '跨场景评审未通过。' + decision.nextSteps });
  }
  throw new Error('No direction passed every task and the cross-scene brand review.');
}

export async function boardHandoff(cwd, record, { accepted, parseDecision, parseFocus, plan, decision = record.decision }) {
  const { scenes, hashes } = record;
  assert(Array.isArray(scenes) && scenes.length >= 2 && scenes.length <= 3 && hashes, 'Invalid visual board.');
  const expected = representativeScenes(plan);
  assert(record.inputs === plan.inputs && expected.length === scenes.length, 'Stale visual task scope.');
  const variants = checkThemes(record.themes);
  const names = [], images = [], order = [];
  for (const [i, scene] of scenes.entries()) {
    const focus = parseFocus(scene.focus);
    const { role, flowId, actor } = expected[i];
    assert(focus.flowId === flowId && scene.flowId === flowId && scene.role === role && scene.actor === actor &&
      scene.market === expected[i].market && scene.strategy === expected[i].strategy &&
      scene.criteria === expected[i].criteria && contentDigest(scene.roles) === contentDigest(expected[i].roles) &&
      Boolean(scene.editorial) === (focus.surface === 'landing'), 'Mismatched visual task.');
    assert(allows({ ...scene, decision: parseDecision(scene.decision, expected[i]) }, decision.winner, accepted),
      'The chosen visual direction failed an individual scene.');
    for (const id of directions) for (const width of widths) names.push(sceneShot(i, id, width));
    for (const width of widths) {
      images.push(await within(cwd, sceneShot(i, decision.winner, width), { maxBytes: MAX_STAGE_IMAGE_BYTES }));
      order.push({ ...expected[i], width, focus });
    }
  }
  if (expected[0].market) verifyRanking(directions, expected, record.decision, id =>
    scenes.every(scene => scene.decision.totals[id].eligible));
  assert(contentDigest(hashes) === contentDigest(Object.fromEntries(await fingerprint(cwd, names))) &&
    contentDigest(record.focus) === contentDigest(scenes[0].focus), 'Visual board evidence changed.');
  return { images, evidence: boardFiles(scenes.length), guidance: {
    focus: record.focus, winner: decision.winner, signature: decision.signature, comparison: decision.comparison,
    nextSteps: decision.nextSteps, direction: variants[decision.winner], order, ...audienceGuidance(expected),
    instructions: 'The last ' + images.length + ' images are the approved cross-scene direction in order. Derive a single product identity and adapt hierarchy, interaction density and art placement per task. Use approved content, preserve later feedback and never ship study images.',
  } };
}
