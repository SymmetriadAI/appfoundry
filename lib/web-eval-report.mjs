import { randomInt, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BENCHMARK_CASES } from './landing-eval.mjs';
import { assert, within, MAX_STAGE_IMAGE_BYTES } from './stage-files.mjs';
import { benchmarkGroups, capturesFor, noLibraryGroup } from './web-benchmark.mjs';

const axes = ['信息层级', '品牌辨识度', '内容可信度', '窄屏可用性', '交互反馈'];
export const saveJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

function distribution(values) {
  const data = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = data.length;
  return n ? { n, median: (data[Math.floor((n - 1) / 2)] + data[Math.floor(n / 2)]) / 2, min: data[0], max: data[n - 1] } : null;
}

export function summarize(results) {
  const metrics = ['previewMs', 'firstTaskPassMs', 'firstBrowserPassMs', 'acceptanceMs', 'deliveryMs',
    'elapsedMs', 'repairs', 'calls', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'imageEvents', 'interventions', 'regressions', 'unresolved'];
  return Object.entries(Object.groupBy(results, row => row.caseId + '/' + row.workflow)).map(([group, rows]) => ({
    group, total: rows.length, completed: rows.filter(row => row.status === 'completed').length,
    firstTaskPasses: rows.filter(row => row.firstTaskPassed).length,
    firstVerificationPasses: rows.filter(row => row.firstVerificationPassed).length,
    failures: rows.filter(row => !['completed', 'timeout'].includes(row.status)).length,
    timeouts: rows.filter(row => row.status === 'timeout').length,
    environmentBlocks: rows.filter(row => row.infrastructure).length,
    ...Object.fromEntries(metrics.map(key => [key, distribution(rows.map(row => row[key]))])),
  }));
}

function condition(row) {
  const { specDigest, model, runner, runnerDetails, protocolVersion, probeDigest, settings, baseTree } = row;
  return { specDigest, model, runner, runnerDetails, protocolVersion, probeDigest, settings, baseTree };
}

export function compareGroups(results, selected) {
  const eligible = [], excluded = [];
  for (const [group, rows] of Object.entries(Object.groupBy(results, row => row.caseId + '/' + row.round))) {
    const same = rows.every(row => isDeepStrictEqual(condition(row), condition(rows[0])));
    const complete = rows.length === selected.length && selected.every(name => rows.filter(row => row.workflow === name).length === 1);
    if (!complete || !same || rows.some(row => row.status !== 'completed' || !row.captureDir || !row.acceptanceMs)) {
      excluded.push({ group, reason: !complete ? 'incomplete' : !same ? 'different conditions' : 'missing verified delivery' });
    } else if (rows.length > 1) eligible.push(rows);
  }
  return { eligible, excluded };
}

function shuffled(rows) {
  const list = rows.slice();
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export async function publishReport(root, results, selected) {
  assert(Array.isArray(selected) && selected.length && new Set(selected).size === selected.length
    && selected.every(name => benchmarkGroups.includes(name)), 'Invalid benchmark groups.');
  const { eligible, excluded } = compareGroups(results, selected);
  const out = await mkdtemp(join(root, 'report-'));
  await saveJson(join(out, 'summary.json'), { results, summary: summarize(results), excluded, comparisons: eligible.length });
  if (!eligible.length) return out;
  const blind = join(out, 'blind');
  await mkdir(blind);
  const id = randomUUID();
  const key = {}, cases = [];
  for (const rows of shuffled(eligible)) {
    const { caseId, round } = rows[0];
    assert(Object.hasOwn(BENCHMARK_CASES, caseId), 'Unknown task.');
    const item = BENCHMARK_CASES[caseId];
    const captures = capturesFor(caseId).map(capture => capture.name);
    const options = [];
    for (const row of shuffled(rows)) {
      const code = randomUUID();
      options.push(code);
      key[code] = { caseId, round, workflow: row.workflow, runId: row.runId };
      await mkdir(join(blind, code));
      for (const name of captures) {
        const source = await within(root, row.captureDir + '/' + name, { maxBytes: MAX_STAGE_IMAGE_BYTES });
        await copyFile(source, join(blind, code, name));
      }
    }
    cases.push({ title: item.title, task: item.brief.flows.map(flow => flow.success).join(' · '), options, captures });
  }
  await saveJson(join(out, 'key.json'), { id, key });
  const template = await readFile(new URL('./web-blind.html', import.meta.url), 'utf8');
  const data = JSON.stringify({ id, axes, cases }).replaceAll('<', '\\u003c');
  await writeFile(join(blind, 'index.html'), template.replace('/* DATA */', () => data));
  return out;
}

export function decodeScores({ id, key }, submission) {
  assert(id === submission.id && submission.scores && Object.keys(submission.scores).length === Object.keys(key).length,
    'Submission does not match this report.');
  const results = Object.entries(key).map(([code, row]) => {
    const { ratings, reason } = submission.scores[code] ?? {};
    assert(Array.isArray(ratings) && ratings.length === axes.length &&
      ratings.every(value => Number.isInteger(value) && value >= 1 && value <= 5) &&
      typeof reason === 'string' && reason.trim(), 'Provide five scores and a reason for each option.');
    return { ...row, ratings, reason };
  });
  const byWorkflow = {};
  for (const [name, rows] of Object.entries(Object.groupBy(results, row => row.workflow))) {
    byWorkflow[name] = axes.map((axis, i) => ({ axis, ...distribution(rows.map(row => row.ratings[i])) }));
  }
  const report = { id, axes, results, byWorkflow };
  if (byWorkflow.relaxed && byWorkflow[noLibraryGroup]) {
    // Compare only within a single task and repetition. A tie is a separate outcome.
    const groups = Object.groupBy(results, row => row.caseId + '/' + row.round);
    const pairs = Object.values(groups).map(rows => [
      rows.find(row => row.workflow === 'relaxed'), rows.find(row => row.workflow === noLibraryGroup),
    ]).filter(([withLibrary, withoutLibrary]) => withLibrary && withoutLibrary);
    report.libraryComparison = axes.map((axis, i) => {
      const deltas = pairs.map(([withLibrary, withoutLibrary]) => withLibrary.ratings[i] - withoutLibrary.ratings[i]);
      return {
        axis, pairs: deltas.length, withLibraryWins: deltas.filter(value => value > 0).length,
        ties: deltas.filter(value => value === 0).length, withoutLibraryWins: deltas.filter(value => value < 0).length,
      };
    });
  }
  return report;
}
