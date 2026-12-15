import { createHash } from 'node:crypto';
import { reading, comparisons } from './visual-studies.mjs';
import { prepareComparisons } from './audition-fixture.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { directions, widths, shotPath } from '../lib/visual-render.mjs';
import { STAGE_GRAPH, usesVisualSelection, usesWebTasks } from '../lib/catalog.mjs';
import { webTaskPlan } from '../lib/web-task-plan.mjs';
import { buildTrials, recordChallenges, trialTargets } from '../lib/web-trials.mjs';
import { serverKit } from '../lib/modules/index.mjs';
import { reactPage, reactStyles } from '../lib/react-prototype.mjs';
import { addReviewCases } from '../lib/review-probes.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { planPaths, sealStagePlan } from '../lib/stage-plan.mjs';

// Supply the same design, page, interface and acceptance inputs as the contracts stage.
// Validation, requirement traceability, scenario compilation and freezing all use the worker.
export async function preparePlan(cwd, run, { page, landing = false, motionPlan, moduleBindings } = {}) {
  const put = async (path, data) => {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const { flows } = await readJSON(cwd, paths.brief);
  const flowIds = flows.map(f => f.id);
  const features = flows.flatMap(f => f.features ?? []);
  const surface = landing ? 'landing' : 'product';
  const platform = 'web';
  const ids = [...new Set(features.map(f => f.page?.id ?? f.page).filter(Boolean))];
  if (!ids.length) ids.push(landing ? 'landing' : 'main');
  const shared = run.protocolVersion >= 27 && flowIds.length > 1 ? { flowIds } : {};
  const pages = page ? [page] : ids.map((id, index) => ({
    ...(landing && run.protocolVersion >= 31 && { motionPlan: motionPlan ?? { steps: [], staticReason: 'Single explanatory page.' } }),
    id, title: flows[0].success, platform, surface, route: features.find(f => f.page?.id === id)?.page.route ?? (index ? '/' + id : '/'), flowIds,
    primaryAction: null, states: [...new Set(['default', ...features.flatMap(f => f.page?.states ?? f.states ?? [])])],
    regions: [{ id: 'result', question: flows[0].trigger, shows: ['result'] }],
    workspace: 'results',
    transitions: [{ id: 'switch-' + id, ...shared, kind: 'object', trigger: flows[0].trigger, region: 'result', preserve: [],
      pattern: 'fade', interrupt: 'Last selection wins', reduced: 'Immediate update' }, ...(ids.length > 1 ? [{
      id: 'next-' + id, ...shared, kind: 'view', to: ids[(index + 1) % ids.length], trigger: 'Next view', region: 'result',
      preserve: [], pattern: 'fade', interrupt: 'Last selection wins', reduced: 'Immediate update',
    }] : [])],
  }));
  const cases = flows.map(({ id, trigger, steps, success, features }) => ({
    id, kind: 'functional', platform, flowIds: [id], steps: [trigger, ...steps], expected: success,
    ...(features && { featureIds: features.map(f => f.id) }),
  }));
  addReviewCases(cases, flows, run.specification?.probes);
  cases.push({ id: 'ui-review', platform, kind: 'ui', flowIds, steps: flows[0].steps, expected: 'Result visible',
    ...(run.protocolVersion >= 27 && { pageIds: pages.map(p => p.id) }),
    ...(landing && { landing: { pageId: pages[0].id, signedOut: 'No login needed', primaryAction: null,
      widths: [390, 768, 1440], normalMotion: 'Content visible', reducedMotion: 'Content immediately visible' } }) },
  { id: 'privacy', platform, kind: 'security', flowIds, steps: flows[0].steps, expected: 'No disclosure' },
  { id: 'web-i18n-' + surface, platform, kind: 'ui', flowIds, steps: ['Switch locale'], expected: 'Translated result' });
  for (const entry of cases) entry.facts = { result: true };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const images = [];
  for (const { id } of pages) {
    const source = reactPage(id);
    await put(source, 'export default function Result(){return <main>' + id + '</main>}');
    for (const viewport of usesVisualSelection(run) ? widths : [undefined]) {
      const path = paths.prototype + '/' + id + (viewport ? '-' + viewport : '') + '.png';
      await put(path, png);
      images.push({ pageId: id, platform, source, path, viewport });
    }
  }
  if (usesVisualSelection(run)) {
    const { id, trigger, success } = flows[0];
    const focus = { flowId: id, surface, task: trigger, audience: flows[0].audienceId, firstLook: success,
      searchTerms: id, copy: { title: id, action: 'Continue', fact: 'Saved' } };
    const scores = { composition: 4, hierarchy: 4, craft: 4, identity: 4, fit: 4 };
    const reviews = Object.fromEntries(directions.map(key => [key,
      { scores, desktop: trigger, narrow: success, weakness: key, blocker: '' }]));
    for (const key of directions) for (const width of widths) await put(shotPath(key, width), png);
    await put(paths.visualSelection, { version: 1, runId: run.id, focus,
      decision: { reviews, ...(run.protocolVersion >= 29 && { signature: trigger }), winner: directions[0], distinct: true, comparison: trigger, nextSteps: success } });
    await put(paths.visualReview, { version: 1, ...(run.protocolVersion >= 29 && {
      version: 2, comparisons: comparisons(images).map(item =>
        run.protocolVersion >= 31 && landing ? { ...item, hierarchy: 'clear' } : item),
      ...(motionPlan?.steps.length && { motion: images.map(({ path }) => ({ path, observation: trigger, verdict: 'clear' })) }),
      readings: images.map(({ path }) => ({ path, reading, sha256: createHash('sha256').update(png).digest('hex') })),
    }), runId: run.id, issues: [], consistency: success,
      observations: pages.map(({ id }) => ({ pageId: id, desktop: trigger, narrow: success })) });
  }
  const supportFiles = [paths.prototype + '/_tokens.css', reactStyles];
  await put(supportFiles[0], ':root { --color-text: #222 }');
  await put(reactStyles, 'main { color: var(--color-text) }');
  await put(paths.prototypeIndex, { version: 1, supportFiles, images });
  await put(paths.tokens, { version: 1, color: { background: '#ffffff', text: '#222222', accent: '#0000ff' },
    typography: { family: 'system-ui', sizes: { body: 16 } }, spacing: { gap: 12 } });
  await put(paths.pages, { version: 1, pages });
  await put(paths.design, flows[0].trigger);
  await put(paths.specification, 'Show the result in the selected language.');
  await put(paths.screenDoc, pages.map(p => p.title).join('\n'));
  await put(paths.acceptance, cases.map(c => c.expected).join('\n'));
  const operations = [...new Set(features.map(f => f.operationId).filter(Boolean))];
  await put(paths.api, operations.join('\n') || 'Browser only');
  await put(paths.openapi, { openapi: '3.1.0', info: { title: 'App', version: '1' },
    paths: Object.fromEntries(operations.map(operationId => ['/' + operationId, { get: { operationId, responses: {} } }])) });
  await put(paths.fixtures, { version: 1, operations: Object.fromEntries(operations.map(id => [id, {}])) });
  await put(paths.implementation, { version: 1, frontend: ['src'], backend: ['service.mjs'] });
  await put(planPaths.architecture, { version: 1, components: [{ id: 'app', type: platform, responsibility: flows[0].success }],
    targets: [{ platform, componentId: 'app', workspace: '.', stack: 'React', build: 'vite build', deployment: 'static' }],
    adapters: [], decisions: [{ id: 'client', decision: 'React', rationale: 'Reuse prototype' }],
    moduleBindings: moduleBindings ?? run.modulePlan?.modules.map(m => ({ id: m.id, entry: 'service.mjs',
      source: serverKit(m.id, run.protocolVersion) ? 'bundled' : 'existing', reason: m.provider })),
    uiSurfaces: [{ platform, surface, entryFile: 'src/main.jsx', tokenSource: 'src/approved/theme.css' }] });
  await put(planPaths.acceptance, { version: 1, cases });
  await put(planPaths.dag, STAGE_GRAPH);
  if (usesWebTasks(run)) {
    await webTaskPlan(cwd, run, { write: true });
    const tasks = await webTaskPlan(cwd, run, { write: true, catalog: { pages } });
    const consumer = new Set(tasks.tasks.filter(t => t.market === 'toc').flatMap(t => t.pageIds));
    if (consumer.size && usesVisualSelection(run)) {
      const review = await readJSON(cwd, paths.visualReview);
      for (const item of review.comparisons) {
        const image = images.find(shot => shot.path === item.path);
        item.identity = consumer.has(image.pageId) ? 'distinctive' : 'other-audience';
      }
      await put(paths.visualReview, review);
    }
    const proposals = trialTargets(tasks, { pages }).map(task => {
      const features = tasks.contracts.filter(c => task.featureIds.includes(c.id));
      const challenge = recordChallenges(features, task.actor)[0];
      const pageId = challenge?.pageId ?? features[0]?.pageId ?? task.pageIds[0];
      const route = pages.find(page => page.id === pageId).route;
      const record = challenge ? { feature: challenge.id, target: 'b',
        nextState: challenge.effects[challenge.entity] === 'remove' ? null : 'done',
        items: ['A', 'B'].map(label => ({ label, key: label.toLowerCase(), state: 'pending' })) } : null;
      const target = { pageId, value: '', within: [] };
      return { taskId: task.id, setup: task.entry, route, locale: 'en', record, steps: [
        { ...target, action: 'click', role: 'button', name: challenge ? challenge.title + ' B' : task.steps[0] },
        { ...target, action: 'visible', role: '', name: task.goal },
      ] };
    });
    const assignments = buildTrials(tasks, { pages }, proposals);
    await put(paths.webTrials, assignments);
    await prepareComparisons(cwd, run, { pages }, tasks, assignments);
  }
  return (await sealStagePlan(cwd, run)).digest;
}
