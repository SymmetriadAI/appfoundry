import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { usesScenarios } from './scenario-schema.mjs';
import { webHandoffOf, webJourneyOf } from './scenario-runner.mjs';
import { changedPaths, fileExists, paths, readJSON, trackedPaths, within } from './stage-files.mjs';

// A visual issue stays with the composition owner. A behavioral issue also
// reaches every owner that can consume or produce the same business data.
// Missing attribution and edits to shared production code widen the scope.
export function impactedTasks(plan, assignments, report, { cases = [], images = [], scenarios = [], changed = [] } = {}) {
  const tasks = new Set(), effects = new Set(), reasons = [];
  const records = report?.webRevision?.pages ?? [];
  const failedScenarios = new Set();
  const known = new Set(plan.tasks.map(task => task.id));
  let global = false;
  function include(ids, reason, behavior = true) {
    const found = ids?.filter(id => known.has(id)) ?? [];
    if (!found.length || found.length !== ids.length) global = true;
    reasons.push(reason);
    for (const id of found) {
      tasks.add(id);
      if (behavior) effects.add(id);
    }
  }
  const byPage = id => plan.tasks.filter(t => t.pageIds.includes(id)).map(t => t.id);
  function scenario(id) {
    const row = scenarios.find(item => item.id === id);
    if (row?.layer === 'web-e2e') failedScenarios.add(id);
    const feature = row && plan.contracts.find(c => c.id === row.featureId);
    const resource = feature && plan.resources.find(r => r.id === feature.entity);
    const assigned = row?.flowIds?.filter(key => known.has(key));
    include(assigned?.length ? assigned : resource?.consumers, 'scenario/' + id);
  }
  for (const item of report?.evidence ?? []) {
    if (item.passed) continue;
    const failed = item.tasks?.filter(task => !task.passed);
    const outcomes = [...(item.scenarios?.failed ?? []), ...(item.scenarios?.missing ?? [])];
    if (failed?.length) include(failed.map(t => t.id), 'task/' + item.id);
    else if (outcomes.length) outcomes.forEach(scenario);
    else if (item.mutation?.scenarioId) scenario(item.mutation.scenarioId);
    else include(item.flowIds, 'check/' + item.id);
  }
  const shots = [...images, ...(report?.evidence ?? []).flatMap(check => check.snapshots ?? [])];
  for (const finding of report?.review?.findings ?? []) {
    const criterion = cases.find(entry => entry.id === finding.criterionId);
    const file = finding.evidencePath;
    const page = shots.find(shot => shot.path === finding.screenshotPath)?.pageId ??
      records.find(record => record.file === file || record.source === file)?.id;
    const visual = finding.kind === 'ui';
    const shared = /(?:^|\/)(?:theme\.css|_tokens\.css|_styles\.css|LocaleRoot\.jsx|design-tokens\.json)$/.test(file);
    const ids = page && visual ? byPage(page) : criterion?.flowIds ?? (page && byPage(page));
    include(shared ? [] : ids, 'criterion/' + finding.criterionId, !visual);
  }
  for (const file of changed) {
    const view = records.find(record => record.file === file || record.file?.replace(/\.jsx$/, '.repair.css') === file);
    if (view) include(byPage(view.id), 'page/' + view.id, false);
    else if (file !== paths.checks && !file.startsWith('tests/')) include([], 'shared-change');
  }
  if (!tasks.size || global) {
    for (const id of known) { tasks.add(id); effects.add(id); }
    global = true;
  }
  const resources = new Set();
  let size;
  do {
    size = tasks.size + effects.size;
    for (const owner of plan.groups) {
      if (!owner.taskIds.some(id => tasks.has(id))) continue;
      const behavioral = owner.taskIds.some(id => effects.has(id));
      for (const id of owner.taskIds) {
        tasks.add(id);
        if (behavioral) effects.add(id);
      }
    }
    for (const resource of plan.resources) {
      const writers = plan.tasks.filter(task => task.featureIds.some(id => resource.writers.includes(id))).map(t => t.id);
      const connected = [...resource.consumers, ...writers];
      if (!connected.some(id => effects.has(id))) continue;
      resources.add(resource.id);
      for (const id of connected) { tasks.add(id); effects.add(id); }
    }
  } while (size !== tasks.size + effects.size);
  const groups = plan.groups.filter(group => group.taskIds.some(id => tasks.has(id)));
  // Trial sessions cannot reproduce a handoff through one shared store.
  // Keep each affected signed path, both handoff widths, visible feedback
  // and any previously failing browser scenario in the rehearsal.
  const scenarioIds = scenarios.filter(row => row.layer === 'web-e2e' && (failedScenarios.has(row.id) ||
    (row.flowIds.some(id => tasks.has(id)) && (webJourneyOf(row) || webHandoffOf(row) || row.view))))
    .map(row => row.id);
  return { inputs: plan.inputs, global, reasons: [...new Set(reasons)], groups: groups.map(group => group.id),
    taskIds: plan.tasks.filter(task => tasks.has(task.id)).map(task => task.id),
    pageIds: groups.flatMap(group => group.pageIds), resources: [...resources], scenarioIds,
    trialIds: assignments.trials.filter(trial => tasks.has(trial.id)).map(t => t.id) };
}

export async function repairTrace(cwd, run, plan, assignments) {
  const { cases } = await readJSON(cwd, '.appfoundry/acceptance.json');
  const { images } = await readJSON(cwd, paths.prototypeIndex);
  const scenarios = usesScenarios(run) ? (await readJSON(cwd, paths.scenarioPlan)).scenarios : [];
  return changed => impactedTasks(plan, assignments, run.verification, { cases, images, scenarios, changed });
}

// A build can rewrite files. Exercise only the current source snapshot in a
// disposable directory, without exposing the Git checkout to a rehearsal.
export async function inRepairSnapshot(cwd, signal, perform) {
  const directory = await mkdtemp(join(tmpdir(), 'appfoundry-task-check-'));
  try {
    const files = new Set([...await trackedPaths(cwd), ...await changedPaths(cwd)]);
    for (const file of files) {
      signal?.throwIfAborted();
      if (!await fileExists(cwd, file)) continue;
      const path = await within(cwd, file, { minBytes: 0, maxBytes: Infinity });
      const dest = join(directory, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(path, dest, constants.COPYFILE_FICLONE);
    }
    signal?.throwIfAborted();
    return await perform(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
