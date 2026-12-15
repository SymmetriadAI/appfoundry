import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { contentDigest } from './assurance.mjs';
import { verifyRanking } from './design-ranking.mjs';
import { hash, sizes } from './audition-playback.mjs';
import { reactPage, reactStyles } from './react-prototype.mjs';
import { assert, artifact, fingerprint, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';

const note = z.string().trim().min(1).max(1500);
const grade = z.int().min(1).max(5);
const critique = z.strictObject({
  desktop: note, narrow: note, clarity: grade, continuity: grade, craft: grade, blocker: z.string().trim().max(800),
});
export const comparisonSchema = z.strictObject({
  first: critique, second: critique, distinct: z.boolean(), winner: z.enum(['first', 'second', 'none']), comparison: note,
});

export const candidates = ['first', 'second'];

export function chosen(decision, tasks = []) {
  if (tasks.some(t => t.market)) {
    if (decision.winner === 'none') return;
    return verifyRanking(candidates, tasks, decision).winner;
  }
  const { winner, distinct } = comparisonSchema.parse(decision);
  if (!distinct || winner === 'none') return;
  const { clarity, continuity, craft, blocker } = decision[winner];
  if (!blocker && clarity >= 4 && continuity >= 4 && craft >= 3) return winner;
}

export function auditionNodes(plan, assignments) {
  return plan.groups.flatMap((group, slot) => {
    const trials = assignments.trials.filter(t => t.owner === group.id);
    const tasks = trials.map(trial => plan.tasks.find(t => t.id === trial.id));
    const compete = tasks.some(task => !task.exploration || task.exploration === 'interaction');
    return trials.length ? [{ id: group.id, slot, group, trials, tasks, compete, requires: [] }] : [];
  });
}

const root = '.appfoundry/web-auditions';
const prefix = (slot, label) => root + '/group-' + slot + '-' + label;
export const sourcePath = (slot, label) => prefix(slot, label) + '.json';
export const framePath = (slot, label, index) => prefix(slot, label) + '-' + index + '.webp';

export function saveBytes(files, path, bytes) {
  files.set(path, bytes);
  return { path, sha256: hash(bytes) };
}

export const sourceFor = (group, views) => ({
  pages: group.pageIds.map(pageId => ({ pageId, jsx: views.get(pageId) })), css: '',
});

async function checkProof(cwd, plan, assignments, report, approved) {
  const nodes = auditionNodes(plan, assignments);
  assert(report.version === 1 && report.inputs === plan.inputs && report.runId === plan.runId &&
    report.trials === contentDigest(assignments) && report.groups.length === nodes.length, 'Stale task comparisons.');
  const required = new Map();
  function expect(file, path) {
    assert(file.path === path && !required.has(path), 'Invalid audition artifact path.');
    required.set(path, file.sha256);
  }
  for (const [index, { id, slot, trials, group, tasks: scope, compete }] of nodes.entries()) {
    const { candidates, decision, winner, final, mode } = report.groups[index];
    assert(report.groups[index].id === id, 'Mismatched audition group.');
    if (compete) {
      assert(!mode && candidates.length === 2 && chosen(decision, scope) === winner &&
        ['first', 'second'].includes(winner), 'Missing qualified task winner for ' + id);
    } else {
      assert(mode === 'replay' && !candidates.length && decision === undefined && winner === undefined,
        'Unexpected competition for an approved visual design.');
    }
    const tasks = trials.flatMap(trial => sizes.map(({ width }) =>
      ({ id: trial.id, width, steps: trial.steps.length, records: Boolean(trial.record), ...(trial.record && { reordered: true }) })));
    const paths = plan.journeys.filter(p => !p.inactive && group.journeyIds.includes(p.id))
      .flatMap(p => sizes.map(({ width }) => ({ id: p.id, steps: p.steps.length, width })));
    for (const [n, label] of (compete ? ['first', 'second', 'final'] : ['final']).entries()) {
      if (label === 'final' && !approved) continue;
      const result = label === 'final' ? final : candidates[n];
      assert(result && contentDigest(result.journeys) === contentDigest(paths) &&
        contentDigest(result.observations.map(({ evidence, ...rest }) => rest)) === contentDigest(tasks),
      'Missing task playback for ' + id);
      result.observations.forEach(({ evidence }, i) => expect(evidence, framePath(slot, label, i)));
      if (label === 'final') {
        for (const pageId of group.pageIds) assert(report.approved[reactPage(pageId)], 'Missing approved task view.');
      } else {
        const path = sourcePath(slot, label);
        expect(result.source, path);
        const source = await readJSON(cwd, path, 20_000_000);
        assert(contentDigest(source) === result.digest && typeof source.css === 'string' &&
          contentDigest(source.pages.map(p => p.pageId)) === contentDigest(group.pageIds),
        'Candidate sources do not match the evaluated pages.');
      }
    }
    if (compete) assert(candidates[0].digest !== candidates[1].digest && candidates[0].observations.some((item, i) =>
      item.evidence.sha256 !== candidates[1].observations[i].evidence.sha256), 'Indistinguishable task alternatives.');
  }
  if (approved) {
    const files = report.approved;
    assert(files[reactStyles] && files[paths.prototype + '/_tokens.css'] && files[paths.webTrials], 'Missing approved task inputs.');
    for (const [name, digest] of Object.entries(files)) {
      assert([paths.tokens, paths.pages, paths.webTrials, paths.webCompositions].includes(name) ||
        name.startsWith(paths.prototype + '/'), 'Unexpected task input.');
      required.set(name, digest);
    }
  }
  const hashes = await fingerprint(cwd, [...required.keys()]);
  for (const [path, digest] of required) assert(hashes.get(path) === digest, 'Stale task proof: ' + path);
  return [...required.keys()].filter(name => name.startsWith(root + '/'));
}

export async function verifyAuditions(cwd, run, plan, trials, { approved = true } = {}) {
  const report = await readJSON(cwd, paths.webAuditions);
  assert(contentDigest(report) === run.webTasks?.auditionDigest, 'Task comparison changed after approval.');
  const files = await checkProof(cwd, plan, trials, report, approved);
  return { report, files: [paths.webAuditions, ...files] };
}

export async function publishAuditions(input, report, files, capture) {
  const { cwd, webTasks: plan, webTrials: trials } = input;
  await mkdir(join(cwd, root)).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await within(cwd, root, { directory: true });
  for (const [name, bytes] of files) await replaceWorkerOutput(cwd, name, bytes);
  const required = await checkProof(cwd, plan, trials, report, true);
  await replaceWorkerOutput(cwd, paths.webAuditions, JSON.stringify(report, null, 2) + '\n');
  capture.artifacts.push(await artifact(cwd, paths.webAuditions,
    report.groups.some(g => g.winner) ? '交互方案对比与任务复验' : '视觉方案任务复验'));
  capture.checkpointPaths.push(...required);
  const groups = [];
  for (const group of report.groups) {
    const sheets = [];
    groups.push({ id: group.id, sheets, ...(group.mode === 'replay' ? { mode: 'replay' } : {
      winner: group.winner, comparison: group.decision.comparison,
      ...(group.decision.totals && { signature: group.decision.signature, totals: group.decision.totals }),
    }) });
    for (const [index, candidate] of [...group.candidates, group.final].entries()) {
      for (const item of candidate.observations) {
        const view = candidate === group.final ? 'final' : index ? 'second' : 'first';
        const label = { first: '方案 A', second: '方案 B', final: '入选复验' }[view];
        sheets.push({ id: item.id, width: item.width, view, path: item.evidence.path });
        capture.artifacts.push(await artifact(cwd, item.evidence.path,
          item.id + ' · ' + label + ' · ' + item.width + 'px', 'image'));
      }
    }
  }
  return { auditionDigest: contentDigest(report), comparisons: groups };
}
