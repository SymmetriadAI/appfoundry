import { readFile } from 'node:fs/promises';
import { landingCase, landingTargets, validateLandingPlan } from './landing-pipeline.mjs';
import { loadChecks } from './stage-checks.mjs';
import { appIconFiles } from './stage-app-icon.mjs';
import { brandLogoFiles } from './stage-brand-logo.mjs';
import { webLanguageCases } from './web-localization.mjs';
import { validateSurfacePlan } from './stage-ui.mjs';
import { assert, describes, fingerprint, isRecord, parseIds, paths, readJSON, replaceWorkerOutput, within, work } from './stage-files.mjs';
import { validateBrief, validateInterfaces, validateScreens, validateTokens } from './stage-validation.mjs';

export const planPaths = {
  architecture: `${work}/architecture.json`,
  acceptance: `${work}/acceptance.json`,
  freeze: `${work}/frozen-spec.json`,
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
  return describes(path) && !/[\x00-\x1f\x7f\\:*?]/.test(path)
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
    if (run.mode === 'new') assert(asset?.runId === run.id, `Missing ${label} for the new project.`);
    if (asset?.runId === run.id) {
      for (const platform of run.platforms) {
        assert(acceptance.cases.some((entry) => entry.id === `${id}-${platform}`
          && entry.platform === platform && entry.kind === 'ui'),
        `Missing ${label} acceptance on ${platform}.`);
      }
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
  return acceptance;
}

export async function validateStagePlan(cwd, run) {
  if ((run.protocolVersion ?? 1) < 2) return null;
  const [architecture, acceptance, catalog] = await Promise.all([
    validateArchitecture(cwd, run),
    validateAcceptance(cwd, run),
    validateScreens(cwd, run),
    validateTokens(cwd),
    validateInterfaces(cwd),
  ]);
  validateSurfacePlan(catalog, architecture, run);
  for (const page of landingTargets(run, catalog)) {
    const entry = acceptance.cases.find(item => item.id === landingCase(page));
    assert(entry?.platform === 'web' && entry.kind === 'ui' && entry.flowIds.some(id => page.flowIds.includes(id)),
      'Missing landing visual acceptance for ' + page.id + '.');
  }
  for (const { id, flowIds } of webLanguageCases(run, catalog)) {
    const entry = acceptance.cases.find(item => item.id === id);
    assert(entry?.platform === 'web' && entry.kind === 'ui' && entry.flowIds.some(flow => flowIds.includes(flow)),
      `Missing Web language acceptance ${id} linked to an affected flow on that surface.`);
  }
  return { architecture, acceptance };
}

async function filesToFreeze(cwd, run) {
  const prototypes = await readJSON(cwd, paths.prototypeIndex);
  assert(prototypes?.version === 1 && Array.isArray(prototypes.images), 'Prototype screenshot index must have version 1.');
  const expected = new Set([...frozenDocuments, ...appIconFiles(prototypes.appIcon), ...brandLogoFiles(prototypes.logo)]);
  for (const image of prototypes.images) {
    assert(isRecord(image), 'Invalid frozen prototype screenshot entry.');
    for (const [path, extension] of [[image.source, '.html'], [image.path, '.png']]) {
      assert(typeof path === 'string' && path.startsWith(paths.prototype + '/') && path.endsWith(extension),
        'Frozen prototype paths must name render sources and PNG captures in the prototype directory.');
      expected.add(path);
    }
  }
  if (run.protocolVersion >= 8 && run.platforms.includes('web')) {
    const targets = landingTargets(run, await readJSON(cwd, paths.pages));
    for (const file of await validateLandingPlan(cwd, run, targets)) expected.add(file);
  }
  return [...expected].sort();
}

export async function sealStagePlan(cwd, run) {
  if ((run.protocolVersion ?? 1) < 2) return null;
  assert(describes(run.id), 'Cannot freeze a plan without a run ID.');
  const plan = await validateStagePlan(cwd, run);
  const files = await fingerprint(cwd, await filesToFreeze(cwd, run));
  const freeze = { version: 1, runId: run.id, files: Object.fromEntries(files) };
  await replaceWorkerOutput(cwd, planPaths.freeze, JSON.stringify(freeze, null, 2) + '\n');
  const digest = (await fingerprint(cwd, [planPaths.freeze])).get(planPaths.freeze);
  return { ...plan, digest };
}

async function verifyCaseCoverage(cwd, run) {
  const [acceptance, manifest] = await Promise.all([validateAcceptance(cwd, run), loadChecks(cwd, run)]);
  const cases = new Map(acceptance.cases.map((entry) => [entry.id, entry]));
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
      const isPlatformCheck = check.kind === browserKind[entry.platform]
        && entry.flowIds.every((flowId) => check.flowIds.includes(flowId));
      assert(isPlatformCheck || (entry.kind === 'security' && check.kind === 'backend'),
        `Check ${check.id} cannot verify acceptance case ${id} on ${entry.platform}.`);
      const marker = new RegExp(`(?<![a-z0-9-])${id}(?![a-z0-9-])`);
      assert(check.testFiles?.some((path) => marker.test(testSources.get(path))),
        `Case ${id} must appear by ID in a test file declared by check ${check.id}.`);
      covered.add(id);
    }
  }
  for (const entry of acceptance.cases) {
    assert(!run.platforms.includes(entry.platform) || covered.has(entry.id),
      `Acceptance case ${entry.id} has no executable test mapping.`);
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
  assert(Object.keys(freeze.files).length === required.length && required.every((path) => Object.hasOwn(freeze.files, path)),
    'Frozen specification is missing required project files.');
  const files = await fingerprint(cwd, required);
  for (const [path, hash] of files) {
    assert(freeze.files[path] === hash, `Frozen specification changed after it was approved: ${path}.`);
  }
  if (checks) await verifyCaseCoverage(cwd, run);
}
