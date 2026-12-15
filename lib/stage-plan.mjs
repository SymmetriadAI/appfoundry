import { readLandingContent, usesLandingContent } from './landing-content.mjs';
import { executionGraph, usesVisualSelection, usesWebTasks } from './catalog.mjs';
import { webTaskPlan } from './web-task-plan.mjs';
import { readTrials } from './web-trials.mjs';
import { canRepairViews, visualProbeFiles } from './visual-repair.mjs';
import { verifyAuditions } from './audition-proof.mjs';
import { contentDigest } from './assurance.mjs';
import { verifyVisualEvidence } from './visual-selection.mjs';
import { isDeepStrictEqual } from 'node:util';
import { addReviewCases } from './review-probes.mjs';
import { readFile } from 'node:fs/promises';
import { loadChecks } from './stage-checks.mjs';
import { scenarioFiles, sealScenarios, usesScenarios } from './scenario-plan.mjs';
import { applicationChecks, scenarioChecks } from './scenario-checks.mjs';
import { bindingsFor, hasModules, sealModules, verifyModules } from './module-handoff.mjs';
import { traceRequirements } from './requirements.mjs';
import { appIconFiles } from './stage-app-icon.mjs';
import { brandLogoFiles, visualAssetFiles } from './stage-brand-logo.mjs';
import { webLanguageCases } from './web-localization.mjs';
import { validateSurfacePlan } from './stage-ui.mjs';
import { planInteractions, usesExperience } from './web-experience.mjs';
import { landingAuditPath, landingInteractions, landingPlans, motionPlanPath } from './landing-plan.mjs';
import { reactComponents, reactPage, reactStyles, usesReactPrototype } from './react-prototype.mjs';
import { productSlices } from './product-slices.mjs';
import { planReactHandoff } from './react-handoff.mjs';
import { assert, describes, fileExists, fingerprint, isRecord, parseIds, paths, readJSON, replaceWorkerOutput, within, work } from './stage-files.mjs';
import { validateBrief, validateInterfaces, validateScreens, validateTokens } from './stage-validation.mjs';

export const planPaths = {
  architecture: `${work}/architecture.json`,
  acceptance: `${work}/acceptance.json`,
  freeze: paths.freeze,
  dag: `${work}/task-dag.json`,
};

const frozenDocuments = [
  paths.product, paths.brief, paths.design, paths.tokens, paths.specification, paths.screenDoc,
  paths.pages, paths.prototypeIndex, paths.api, paths.openapi, paths.fixtures, paths.acceptance,
  paths.implementation, planPaths.architecture, planPaths.acceptance, planPaths.dag,
];

const caseKinds = new Set(['functional', 'security', 'ui']);
const browserKind = { web: 'web-e2e', mobile: 'native-e2e' };

function validWorkspace(path) {
  if (path === '.') return true;
  return describes(path) && !/[\p{Cc}\\:*?]/u.test(path)
    && path.split('/').every((part) => part && !['.', '..', '.git', 'node_modules'].includes(part.toLowerCase()));
}

function distinctIds(items, known, message) {
  assert(Array.isArray(items) && items.length && new Set(items).size === items.length
    && items.every((item) => known.has(item)), message);
}

async function validateArchitecture(cwd, run) {
  const architecture = await readJSON(cwd, planPaths.architecture);
  assert(architecture?.version === 1, 'architecture.json must have version 1.');
  const components = parseIds(architecture.components, 'Architecture components');
  for (const component of architecture.components) {
    assert(describes(component.type) && describes(component.responsibility), `Incomplete architecture component ${component.id}.`);
  }
  const targets = new Set();
  const knownPlatforms = run.mode === 'incremental' ? ['web', 'mobile'] : run.platforms;
  assert(Array.isArray(architecture.targets), 'architecture.json needs a targets array.');
  for (const target of architecture.targets) {
    assert(isRecord(target) && knownPlatforms.includes(target.platform) && !targets.has(target.platform),
      'Architecture targets must be distinct valid platforms.');
    assert(components.has(target.componentId) && describes(target.stack) && validWorkspace(target.workspace)
      && describes(target.build) && describes(target.deployment), `Incomplete ${target.platform} build and deployment target.`);
    targets.add(target.platform);
  }
  assert(run.platforms.every((platform) => targets.has(platform)), 'Architecture must define a build and deployment target for every selected platform.');
  assert(Array.isArray(architecture.adapters), 'architecture.json needs an adapters array.');
  if (architecture.adapters.length) parseIds(architecture.adapters, 'Architecture adapters');
  for (const adapter of architecture.adapters) {
    assert(adapter.source !== adapter.target && components.has(adapter.source) && components.has(adapter.target)
      && describes(adapter.contract), `Invalid topology or interface for adapter ${adapter.id}.`);
  }
  parseIds(architecture.decisions, 'Architecture decisions');
  for (const decision of architecture.decisions) {
    assert(describes(decision.decision) && describes(decision.rationale), `Missing rationale for architecture decision ${decision.id}.`);
  }
  return architecture;
}

async function validateAcceptance(cwd, run) {
  const acceptance = await readJSON(cwd, planPaths.acceptance);
  assert(acceptance?.version === 1, 'acceptance.json must have version 1.');
  parseIds(acceptance.cases, 'Acceptance cases');
  const brief = await validateBrief(cwd, run);
  const flows = new Map(brief.flows.map((flow) => [flow.id, flow.platform]));
  const reviewed = [];
  addReviewCases(reviewed, brief.flows, run.specification?.probes);
  for (const probe of reviewed) {
    const entry = acceptance.cases.find(item => item.id === probe.id);
    assert(entry && Object.entries(probe).every(([key, value]) => isDeepStrictEqual(entry[key], value)),
      'Preserve the independent acceptance case ' + probe.id + ' exactly, adding measurable facts.');
  }
  const functionalCoverage = new Set();
  for (const entry of acceptance.cases) {
    assert(caseKinds.has(entry.kind), `Unknown acceptance kind for ${entry.id}.`);
    assert(Array.isArray(entry.steps) && entry.steps.length && entry.steps.every(describes)
      && describes(entry.expected), `Acceptance case ${entry.id} needs steps and an observable expected result.`);
    distinctIds(entry.flowIds, flows, `Acceptance case ${entry.id} must reference real user flows.`);
    for (const id of entry.flowIds) {
      assert(flows.get(id) === entry.platform, `Acceptance case ${entry.id} references a flow on another platform: ${id}.`);
      if (entry.kind === 'functional') functionalCoverage.add(id);
    }
  }
  if (run.protocolVersion >= 5) {
    const { appIcon, logo } = await readJSON(cwd, paths.prototypeIndex);
    const usesLogo = run.protocolVersion >= 6;
    const asset = usesLogo ? logo : appIcon;
    const label = usesLogo ? 'brand logo' : 'application icon';
    const id = usesLogo ? 'brand-logo' : 'app-icon';
    if (asset?.runId === run.id) {
      for (const platform of run.platforms) {
        assert(acceptance.cases.some((entry) => entry.id === `${id}-${platform}`
          && entry.platform === platform && entry.kind === 'ui'),
        `Missing ${label} acceptance on ${platform}.`);
      }
    }
  }
  if (run.protocolVersion >= 9) {
    const { visualAssets = [] } = await readJSON(cwd, paths.prototypeIndex);
    const catalog = await readJSON(cwd, paths.pages);
    for (const asset of visualAssets) {
      const pages = catalog.pages.filter(page => asset.pageIds?.includes(page.id) &&
        (run.mode !== 'incremental' || catalog.changedPageIds?.includes(page.id) || asset.runId === run.id));
      for (const page of pages.filter(page => run.platforms.includes(page.platform))) {
        assert(acceptance.cases.some(entry => entry.kind === 'ui' && entry.platform === page.platform &&
          entry.flowIds.some(id => page.flowIds.includes(id)) &&
          Array.isArray(entry.visualAssets) && entry.visualAssets.some(item => item && item.id === asset.id && item.pageId === page.id && validWorkspace(item.file) &&
            item.file !== '.' && !item.file.toLowerCase().startsWith('.appfoundry/'))),
        `Missing visual asset placement and acceptance on ${page.id}: ${asset.id}.`);
      }
    }
    for (const entry of acceptance.cases) {
      if (entry.visualAssets === undefined) continue;
      assert(Array.isArray(entry.visualAssets) && entry.visualAssets.every(item => item && visualAssets.some(asset => asset.id === item.id) &&
        validWorkspace(item.file) && item.file !== '.' && !item.file.toLowerCase().startsWith('.appfoundry/') &&
        catalog.pages.some(page => page.id === item.pageId && page.platform === entry.platform)), `Invalid visual asset acceptance mapping on ${entry.id}. Use only prototype visualAssets IDs (${visualAssets.map(asset => asset.id).join(', ') || 'none'}). The brand logo has a separate case.`);
    }
  }
  const requiredFlows = run.mode === 'incremental' ? brief.changedFlowIds : [...flows.keys()];
  for (const id of requiredFlows) {
    assert(functionalCoverage.has(id), `Missing functional acceptance for flow ${id}.`);
  }
  for (const platform of run.platforms) {
    const kinds = new Set(acceptance.cases.filter((entry) => entry.platform === platform).map((entry) => entry.kind));
    for (const kind of caseKinds) {
      assert(kinds.has(kind), `Missing ${kind} acceptance on ${platform}.`);
    }
  }
  if (brief.version === 2) traceRequirements(brief, run, acceptance);
  return acceptance;
}

export async function validateStagePlan(cwd, run) {
  if ((run.protocolVersion ?? 1) < 2) return null;
  // A single model repair should see independent mistakes in the same draft.
  // Surface and binding validation can run even when acceptance is malformed.
  const architectureTask = validateArchitecture(cwd, run);
  const catalogTask = validateScreens(cwd, run);
  const results = await Promise.allSettled([
    architectureTask, validateAcceptance(cwd, run), catalogTask,
    validateTokens(cwd, run), validateInterfaces(cwd, run),
    architectureTask.then(plan => hasModules(run) && bindingsFor(run, plan.moduleBindings, plan.uiSurfaces ?? [])),
    Promise.all([catalogTask, architectureTask]).then(([pages, plan]) => validateSurfacePlan(pages, plan, run)),
  ]);
  const errors = results.filter(r => r.status === 'rejected').map(r => r.reason);
  if (errors.length) {
    const messages = [...new Set(errors.map(error => error.message))];
    if (messages.length === 1) throw errors[0];
    throw new AggregateError(errors, messages.join('\n'));
  }
  const [architecture, acceptance, catalog, , ownership] = results.map(r => r.value);
  if (usesReactPrototype(run)) {
    const handoff = await planReactHandoff(cwd, architecture, catalog, ownership);
    for (const entry of acceptance.cases.filter(item => item.platform === 'web')) {
      for (const asset of entry.visualAssets ?? []) {
        const copy = handoff.copies.find(item => item.source === paths.prototype + '/visuals/' + asset.id + '.png');
        assert(copy?.file === asset.file, 'Use the approved public asset location for ' + asset.id + ': ' + copy?.file);
      }
    }
  }
  for (const { id, flowIds } of webLanguageCases(run, catalog)) {
    const entry = acceptance.cases.find(item => item.id === id);
    assert(entry?.platform === 'web' && entry.kind === 'ui' && entry.flowIds.some(flow => flowIds.includes(flow)),
      `Missing Web language acceptance ${id} linked to an affected flow on that surface.`);
  }
  if (run.protocolVersion >= 8 && run.platforms.includes('web')) {
    const affected = catalog.pages.filter(page => page.surface === 'landing' &&
      (run.mode !== 'incremental' || catalog.changedPageIds.includes(page.id)));
    for (const page of affected) {
      const matches = acceptance.cases.filter(entry => entry.landing?.pageId === page.id);
      const entry = matches[0], proof = entry?.landing;
      assert(matches.length === 1 && entry.kind === 'ui' && entry.platform === 'web'
        && entry.flowIds.some(id => page.flowIds.includes(id)) && describes(proof.signedOut)
        && (page.primaryAction === null ? proof.primaryAction === null
          : proof.primaryAction?.label === page.primaryAction && describes(proof.primaryAction.expected))
        && Array.isArray(proof.widths) && [390, 768, 1440].every(width => proof.widths.includes(width))
        && describes(proof.normalMotion) && describes(proof.reducedMotion),
      `Landing page ${page.id} needs one linked Web UI acceptance case with landing:{pageId,signedOut,primaryAction,widths:[390,768,1440],normalMotion,reducedMotion}. Set primaryAction:{label,expected} with the exact catalog label and actual destination or completion, or null for a page without a CTA.`);
    }
  }
  return { architecture, acceptance, stageGraph: executionGraph(run, ownership) };
}

async function filesToFreeze(cwd, run) {
  const prototypes = await readJSON(cwd, paths.prototypeIndex);
  assert(prototypes?.version === 1 && Array.isArray(prototypes.images), 'Prototype screenshot index must have version 1.');
  const expected = new Set([
    ...frozenDocuments,
    ...appIconFiles(prototypes.appIcon),
    ...brandLogoFiles(prototypes.logo),
    ...visualAssetFiles(prototypes.visualAssets),
  ]);
  const catalog = await readJSON(cwd, paths.pages);
  let bound;
  if (usesWebTasks(run)) {
    await webTaskPlan(cwd, run);
    bound = await webTaskPlan(cwd, run, { catalog });
    assert(!run.webTasks || bound.inputs === run.webTasks.inputs, 'Web task ownership changed after screen planning.');
    expected.add(paths.webBehavior);
    expected.add(paths.webCompositions);
    const trials = await readTrials(cwd, bound, catalog);
    assert(!run.webTasks?.trialDigest || run.webTasks.trialDigest === contentDigest(trials), 'Web trials changed after planning.');
    expected.add(paths.webTrials);
    if (trials.trials.length) {
      expected.add(paths.webTrialRunner);
      if (usesVisualSelection(run)) {
        const { files } = await verifyAuditions(cwd, run, bound, trials);
        for (const file of files) expected.add(file);
      }
    }
  }
  if (usesVisualSelection(run)) {
    // Use verified ownership even when a persisted run only holds a digest.
    const panels = await verifyVisualEvidence(cwd, run, prototypes.images, catalog.pages, bound);
    expected.add(paths.visualReview);
    for (const [name] of panels) expected.add(name);
  }
  const slices = run.protocolVersion >= 29 && usesReactPrototype(run)
    ? productSlices(catalog.pages).map(s => s.source) : [];
  assert(slices.every(source => prototypes.supportFiles?.includes(source)), 'Missing shared product slice in the prototype index.');
  const shared = run.protocolVersion >= 34 && usesReactPrototype(run) && await fileExists(cwd, reactComponents);
  if (shared) assert(prototypes.supportFiles?.includes(reactComponents), 'Missing shared components in the prototype index.');
  for (const name of prototypes.supportFiles ?? []) {
    assert([paths.prototype + '/_tokens.css', paths.prototype + '/readability.json', reactStyles, ...slices,
      ...(shared ? [reactComponents] : [])].includes(name),
      'Invalid frozen prototype support file.');
    expected.add(name);
  }
  for (const image of prototypes.images) {
    assert(isRecord(image), 'Invalid frozen prototype screenshot entry.');
    const jsx = image.platform === 'web' && image.source === reactPage(image.pageId);
    if (jsx) assert(expected.has(reactStyles) && expected.has(paths.prototype + '/_tokens.css'), 'Missing React style sources.');
    for (const [path, extension] of [[image.source, jsx ? '.jsx' : '.html'], [image.path, '.png']]) {
      assert(typeof path === 'string' && path.startsWith(paths.prototype + '/') && path.endsWith(extension),
        'Frozen prototype paths must name render sources and PNG captures in the prototype directory.');
      expected.add(path);
    }
  }
  return [...expected].sort();
}

export async function sealStagePlan(cwd, run) {
  if ((run.protocolVersion ?? 1) < 2) return null;
  assert(describes(run.id), 'Cannot freeze a plan without a run ID.');
  const plan = await validateStagePlan(cwd, run);
  await replaceWorkerOutput(cwd, planPaths.dag, JSON.stringify(plan.stageGraph, null, 2) + '\n');
  if (usesWebTasks(run) && (await readJSON(cwd, paths.webTrials)).trials.length) {
    plan.trialFiles = [paths.webTrialRunner];
    await replaceWorkerOutput(cwd, paths.webTrialRunner, await readFile(new URL('./web-trial-runner.mjs', import.meta.url)));
    if ((await readJSON(cwd, paths.brief)).version !== 2) {
      plan.trialFiles.push(paths.featureProbe);
      await replaceWorkerOutput(cwd, paths.featureProbe, await readFile(new URL('./feature-probe.mjs', import.meta.url)));
    }
  }
  const required = await filesToFreeze(cwd, run);
  if (plan.trialFiles?.includes(paths.featureProbe)) required.push(paths.featureProbe);
  const brief = await validateBrief(cwd, run);
  if (usesLandingContent(run)) {
    delete plan.acceptance.landingContent;
    const content = await readLandingContent(cwd, run);
    const caseIds = plan.acceptance.cases.filter(entry => entry.landing)
      .map(entry => entry.id);
    if (content && caseIds.length) {
      plan.acceptance.landingContent = { caseIds, sectionIds: content.ids };
      required.push(paths.landingContent);
    }
  }
  if (usesExperience(run)) {
    const catalog = await readJSON(cwd, paths.pages);
    const product = await readFile(await within(cwd, paths.product), 'utf8');
    const interactions = planInteractions(run, brief, product, catalog, plan.acceptance);
    const landing = landingPlans(run, catalog, brief, product);
    if (landing.length) {
      const probes = landingInteractions(landing, plan.acceptance, catalog);
      if (probes.length) {
        interactions.push(...probes);
        parseIds(interactions, 'Motion probes');
        await replaceWorkerOutput(cwd, landingAuditPath, await readFile(new URL('./landing-motion.mjs', import.meta.url)));
        required.push(landingAuditPath);
      }
      await replaceWorkerOutput(cwd, motionPlanPath, JSON.stringify({ version: 1, landing }, null, 2) + '\n');
      required.push(motionPlanPath);
      plan.landingMotion = probes.length ? [motionPlanPath, landingAuditPath] : [motionPlanPath];
    }
    // Only the worker determines mandatory proof from the validated page plan.
    delete plan.acceptance.interactions;
    if (interactions.length) {
      plan.acceptance.interactions = interactions;
      await replaceWorkerOutput(cwd, paths.motionAudit, await readFile(new URL('./motion-audit.mjs', import.meta.url)));
      required.push(paths.motionAudit);
    }
    await replaceWorkerOutput(cwd, planPaths.acceptance, JSON.stringify(plan.acceptance, null, 2) + '\n');
  }
  if (hasModules(run)) {
    plan.moduleFiles = await sealModules(cwd, run, plan);
    required.push(...plan.moduleFiles);
  }
  if (brief.version === 2) {
    plan.requirements = traceRequirements(brief, run, plan.acceptance);
    assert(!plan.requirements.webJourneys || usesScenarios(run), 'Web journeys require executable scenarios');
    if (run.requirementsPolicy >= 2) {
      assert(run.specification?.materialized && brief.assurance, '缺少已确认的规格或规则，无法冻结。');
      plan.requirements.approval = run.specification;
    }
    await replaceWorkerOutput(cwd, paths.requirements, JSON.stringify(plan.requirements, null, 2) + '\n');
    required.push(paths.requirements);
    if (usesScenarios(run)) {
      await sealScenarios(cwd, run, brief, plan);
      required.push(...scenarioFiles(run));
    }
    if (run.platforms.includes('web')) {
      await replaceWorkerOutput(cwd, paths.featureProbe, await readFile(new URL('./feature-probe.mjs', import.meta.url)));
      required.push(paths.featureProbe);
    }
  }
  if (canRepairViews(run)) {
    plan.visualFiles = visualProbeFiles.filter(file => !required.includes(file));
    for (const file of plan.visualFiles) {
      await replaceWorkerOutput(cwd, file, await readFile(new URL('./' + file.slice(work.length + 1), import.meta.url)));
      required.push(file);
    }
  }
  const files = await fingerprint(cwd, required);
  const freeze = { version: 1, runId: run.id, files: Object.fromEntries(files) };
  await replaceWorkerOutput(cwd, planPaths.freeze, JSON.stringify(freeze, null, 2) + '\n');
  const digest = (await fingerprint(cwd, [planPaths.freeze])).get(planPaths.freeze);
  return { ...plan, digest };
}

// A case can describe a server assertion for a page interaction. Its optional
// layer hint does not make a server assertion sufficient to cover that page.
export function caseCheckKinds(brief, acceptance) {
  const services = new Set(brief.flows.flatMap(flow => (flow.features ?? []).filter(f => !f.page).map(f => f.id)));
  return Object.fromEntries(acceptance.cases.map(entry => {
    const kinds = entry.flowIds.length ? [browserKind[entry.platform]] : [];
    if (entry.kind === 'security' || (entry.kind === 'functional' &&
        entry.featureIds?.length && entry.featureIds.every(id => services.has(id)))) kinds.push('backend');
    return [entry.id, kinds];
  }));
}

async function verifyCaseCoverage(cwd, run) {
  const [acceptance, manifest] = await Promise.all([validateAcceptance(cwd, run), loadChecks(cwd, run)]);
  await applicationChecks(cwd, run, manifest);
  const cases = new Map(acceptance.cases.map((entry) => [entry.id, entry]));
  const brief = await validateBrief(cwd, run);
  const kinds = caseCheckKinds(brief, acceptance);
  const testSources = new Map();
  const covered = new Set();
  for (const check of manifest.checks) {
    if (check.caseIds === undefined) continue;
    assert(Array.isArray(check.caseIds), `Check ${check.id} needs an array for caseIds.`);
    if (check.caseIds.length === 0) continue;
    distinctIds(check.caseIds, cases, `Check ${check.id} has unknown or duplicate acceptance case IDs.`);
    for (const testFile of check.testFiles ?? []) {
      if (!testSources.has(testFile)) testSources.set(testFile, await readFile(await within(cwd, testFile), 'utf8'));
    }
    for (const id of check.caseIds) {
      const entry = cases.get(id);
      const flows = entry.flowIds;
      const eligible = kinds[id].includes(check.kind) &&
        (check.kind === 'backend' || flows.every(flowId => check.flowIds.includes(flowId)));
      // A server assertion may supplement an end-to-end flow. Only the check on
      // the target platform can satisfy a page's functional coverage requirement.
      const supplement = run.protocolVersion >= 12 && entry.kind === 'functional' && check.kind === 'backend';
      assert(eligible || supplement,
        `Check ${check.id} cannot verify acceptance case ${id} on ${entry.platform}.`);
      const marker = new RegExp(`(?<![a-z0-9-])${id}(?![a-z0-9-])`);
      assert(check.testFiles?.some(path => {
        const projectTest = !/^(?:\.appfoundry|appfoundry-kit)\/|\.(?:json|md|txt)$/i.test(path);
        return (!entry.appfoundryModule || projectTest) && marker.test(testSources.get(path));
      }),
        `Case ${id} must appear by ID in a test file declared by check ${check.id}.`);
      if (eligible) covered.add(id);
    }
  }
  for (const entry of acceptance.cases) {
    assert(!run.platforms.includes(entry.platform) || covered.has(entry.id),
      `Acceptance case ${entry.id} has no executable test mapping. Require ${kinds[entry.id].join(' or ')}` +
      ` covering all linked flows. Keep supplementary backend assertions.`);
  }
}

export async function verifyFreeze(cwd, run, { checks = false } = {}) {
  if ((run.protocolVersion ?? 1) < 2) return;
  assert(typeof run.planDigest === 'string' && /^[\da-f]{64}$/.test(run.planDigest),
    'The approved specification is missing its trusted digest.');
  const digest = (await fingerprint(cwd, [planPaths.freeze])).get(planPaths.freeze);
  assert(digest === run.planDigest, 'Frozen specification manifest changed after it was approved.');
  const freeze = await readJSON(cwd, planPaths.freeze);
  assert(freeze?.version === 1 && freeze.runId === run.id && isRecord(freeze.files),
    'Invalid frozen specification manifest for this run.');
  const required = await filesToFreeze(cwd, run);
  if (usesLandingContent(run) && Object.hasOwn(freeze.files, paths.landingContent)) required.push(paths.landingContent);
  if (usesExperience(run) && Object.hasOwn(freeze.files, paths.motionAudit)) required.push(paths.motionAudit);
  if (run.protocolVersion >= 31) {
    for (const file of [motionPlanPath, landingAuditPath]) if (Object.hasOwn(freeze.files, file)) required.push(file);
  }
  if (hasModules(run)) required.push(...await verifyModules(cwd, run, checks));
  if (Object.hasOwn(freeze.files, paths.requirements) || run.requirements?.version === 2) {
    required.push(paths.requirements);
    if (usesScenarios(run)) required.push(...scenarioFiles(run));
    if (run.platforms.includes('web')) required.push(paths.featureProbe);
  } else if (required.includes(paths.webTrialRunner)) required.push(paths.featureProbe);
  if (canRepairViews(run)) required.push(...visualProbeFiles.filter(file => !required.includes(file)));
  assert(Object.keys(freeze.files).length === required.length && required.every((path) => Object.hasOwn(freeze.files, path)),
    'Frozen specification is missing required project files.');
  const files = await fingerprint(cwd, required);
  for (const [path, hash] of files) {
    assert(freeze.files[path] === hash, `Frozen specification changed after it was approved: ${path}.`);
  }
  if (checks) {
    await verifyCaseCoverage(cwd, run);
    if (usesScenarios(run)) await scenarioChecks(cwd, run);
  }
}
