import { readFile } from 'node:fs/promises';
import { assert, isSlug, readJSON, within } from './stage-files.mjs';
import { validateLandingTrace } from './landing-motion.mjs';

// Bind each observation to a single command. A supplementary repair check
// may take ownership, but stale samples from a previous command never count.
export function interactionChecks(steps, checks) {
  const plan = new Map(), workspaces = new Set();
  for (const step of steps ?? []) {
    assert(isSlug(step.id) && (!step.workspace || isSlug(step.workspace)), 'Invalid interaction identifier.');
    const flows = step.flowIds === undefined ? [step.flowId] : step.flowIds;
    assert(Array.isArray(flows) && flows.length && flows.every(isSlug) && new Set(flows).size === flows.length,
      'Invalid interaction flows for ' + step.id);
    const check = checks.findLast(c => c.kind === 'web-e2e' && c.caseIds?.includes(step.caseId) && flows.every(id => c.flowIds?.includes(id)));
    assert(check, 'Missing Web E2E for ' + step.id + ' in ' + step.caseId + '/' + flows.join(', '));
    if (!plan.has(check)) plan.set(check, []);
    const add = (name, mode) => plan.get(check).push({ step, mode,
      ...(mode === 'normal' && step.frameAudit === 'capture' && { midpointPath: 'test-results/appfoundry/mid-' + step.id + '.png' }),
      path: 'test-results/appfoundry/' + name + '-' + mode + '.json' });
    for (const mode of ['normal', 'reduced']) add('interaction-' + step.id, mode);
    if (step.kind === 'object' && !workspaces.has(step.workspace)) {
      workspaces.add(step.workspace);
      for (const mode of ['desktop', 'narrow']) add('navigation-' + step.workspace, mode);
    }
  }
  return plan;
}

const integer = n => Number.isSafeInteger(n) && n >= 0;
const properties = new Set(['opacity', 'transform', 'translate', 'scale', 'rotate', 'clipPath', 'filter', 'backgroundColor', 'color']);
const stationary = new Set(['opacity', 'color', 'backgroundColor']);

export function summarizeTiming({ timing, count }) {
  const { firstFrameMs, firstChangeMs, intervals, longTasks, longestTaskMs, shift, unexpectedShift } = timing ?? {};
  const score = n => Number.isFinite(n) && n >= 0;
  assert(integer(firstFrameMs) && (firstChangeMs === null || integer(firstChangeMs)) &&
    Array.isArray(intervals) && intervals.length === Math.min(600, count - 1) && intervals.every(integer) &&
    ((longTasks === null && longestTaskMs === null) || (integer(longTasks) && integer(longestTaskMs))) &&
    ((shift === null && unexpectedShift === null) || (score(shift) && score(unexpectedShift) && unexpectedShift <= shift)),
  'Missing or invalid frame timings.');
  const sorted = intervals.toSorted((a, b) => a - b);
  return { firstFrameMs, firstChangeMs, sampledIntervals: sorted.length, p95FrameMs: sorted[Math.ceil(sorted.length * .95) - 1] ?? null,
    maxFrameMs: sorted.at(-1) ?? null, gapsOver50Ms: sorted.filter(n => n > 50).length, longTasks, longestTaskMs, shift, unexpectedShift };
}

async function reviewFrame(cwd, path, sample) {
  const { status, ms } = sample.midpoint ?? {};
  if (status === 'missed' || status === 'unsupported') return { status };
  assert(status === 'captured' && integer(ms) && ms >= sample.frames[0]?.ms && ms <= sample.frames.at(-1)?.ms,
    'Missing or out-of-range motion frame.');
  const png = await readFile(await within(cwd, path, { maxBytes: 3000000 }));
  assert(png.length >= 33 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    png.subarray(12, 16).toString() === 'IHDR' && png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0 &&
    png.readUInt32BE(16) <= 960 && png.readUInt32BE(20) <= 768, 'Invalid motion frame PNG.');
  return { status, path, ms };
}

function traceSample(step, sample, reduced) {
  assert(sample && sample.reduced === reduced && ['click', 'pointerdown', 'keydown'].includes(sample.input) &&
    integer(sample.count) && sample.count > 0 && Array.isArray(sample.frames) && sample.frames.length <= 16,
  'Missing real input or incomplete samples. Replay the probe in the requested motion mode.');
  assert(sample.stable === true, 'Sidebar or preserved region disappeared, moved or was replaced.');
  assert(sample.blocked === false && sample.settled === true && sample.focusVisible === true,
    'The target remained blocked, unsettled or lost focus.');
  assert(sample.objectMatches === true && sample.sameContext === true && sample.changed === true,
    'The content, selection or retained context does not match the switch.');
  const frames = sample.frames.map(({ ms, progress, properties: keys }) => {
    assert(integer(ms) && integer(progress) && progress <= 1000 && Array.isArray(keys) && keys.length &&
      keys.length <= properties.size && keys.every(k => properties.has(k)), 'Invalid motion frame.');
    return { ms, progress, properties: keys };
  });
  const { input, count, stable, blocked, settled, focusVisible, objectMatches, sameContext, changed, movement } = sample;
  assert(typeof movement === 'boolean', 'Missing movement observation.');
  if (reduced || !step.animated) {
    assert(!movement && frames.every(f => f.properties.every(k => stationary.has(k))),
      'Unexpected spatial motion in reduced or static mode.');
    if (!step.animated) assert(!frames.length, 'The declared instant change still animates.');
  } else if (step.animated !== 'optional' || movement || frames.length) {
    assert(frames.some((f, i) => frames.slice(0, i).some(prev => prev.ms < f.ms && prev.progress !== f.progress &&
      f.properties.some(k => prev.properties.includes(k) && !['color', 'backgroundColor'].includes(k)))),
    'No visible progression on the declared region. Replay before diagnosing a missing transition.');
  }
  return { ...(step.frameAudit && { timing: summarizeTiming(sample) }), input, reduced, count, frames, stable, blocked, settled, focusVisible, objectMatches, sameContext, changed, movement };
}

function navigationSample({ step, mode }, sample) {
  const desktop = mode === 'desktop';
  const expected = desktop ? ['expanded', 'collapsed', 'collapsed', 'peek', 'collapsed', 'peek', 'collapsed', 'expanded']
    : ['closed', 'open', 'closed'];
  assert(sample?.workspace === step.workspace && integer(sample.width) &&
    (desktop ? sample.width >= 1024 : sample.width > 0 && sample.width <= 480) &&
    Array.isArray(sample.samples) && sample.samples.length === expected.length, 'Missing sidebar observations.');
  const samples = sample.samples.map(({ state, width, x, content }, i) => {
    assert(state === expected[i] && integer(width) && width <= sample.width && (state === 'closed' || width > 0) &&
      Number.isSafeInteger(x) && integer(content) && content > 0, 'Unexpected sidebar state or dimensions.');
    return { state, width, x, content };
  });
  if (desktop) {
    const collapsed = samples[1];
    for (const s of samples) {
      assert(s.state === 'collapsed' ? Math.abs(s.width - collapsed.width) <= 2 : s.width > collapsed.width + 2,
        'The desktop sidebar did not actually collapse, expand or persist.');
      if (s.state === 'peek') assert(Math.abs(s.x - collapsed.x) <= 2 && Math.abs(s.content - collapsed.content) <= 2,
        'Temporary expansion must overlay the content without shifting it.');
    }
  }
  return { workspace: step.workspace, mode, width: sample.width, samples };
}

export async function readInteractionEvidence(cwd, entry) {
  const data = await readJSON(cwd, entry.path, 48 * 1024);
  const { step, mode } = entry;
  if (mode === 'desktop' || mode === 'narrow') return navigationSample(entry, data);
  const { id, caseId, region } = step;
  if (step.kind === 'landing') {
    const reduced = mode === 'reduced';
    assert(data?.id === id && data.caseId === caseId && data.region === region && data.width === step.width &&
      data.reduced === reduced, 'Incorrect landing scene, viewport or motion preference.');
    const inspect = sample => {
      validateLandingTrace(step, sample, reduced);
      return { spatial: sample.spatial, fade: sample.fade, timing: summarizeTiming(sample) };
    };
    const trace = inspect(data.trace);
    if (entry.midpointPath) {
      const frames = data.trace.changes.map(ms => ({ ms }));
      trace.midpoint = await reviewFrame(cwd, entry.midpointPath, { ...data.trace, frames });
    }
    if (step.trigger === 'switch') {
      assert(data.changed === true && data.reversed === true && integer(data.reversalMs) &&
        data.reversalMs < (reduced || !step.durationMs ? 250 : step.durationMs), 'Missing switch or rapid reversal evidence.');
      const back = inspect(data.back);
      back.timing.reversalMs = data.reversalMs;
      return { id, caseId, region, mode, trace, back, reversed: true };
    }
    return { id, caseId, region, mode, trace };
  }
  assert(data?.id === id && data.caseId === caseId && data.region === region && data.restored === true,
    'Wrong interaction, target or failed return to the original object.');
  const trace = traceSample(step, data.trace, mode === 'reduced');
  const back = step.kind === 'object' ? traceSample(step, data.back, mode === 'reduced') : undefined;
  if (back) assert(data.reversed === true, 'Rapid A → B → A lost the final object or its context.');
  if (entry.midpointPath) trace.midpoint = await reviewFrame(cwd, entry.midpointPath, data.trace);
  if (back && step.frameAudit) {
    assert(Array.isArray(data.burst) && data.burst.length === 2 && data.burst.every(integer),
      'Missing rapid reversal frame timings.');
    back.timing.rapidClickFrameMs = data.burst;
  }
  const repeated = Array.isArray(data.repeated) ? data.repeated.slice(0, 64)
    .filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(isSlug)) : [];
  return { id, caseId, region, mode, trace, ...(back && { back, reversed: true }), restored: true,
    ...(repeated.length && { regionReview: { repeated } }) };
}
