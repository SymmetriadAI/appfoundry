import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { applyPageMarkets } from './product-modules.mjs';
import { checkSliceScope } from './product-slices.mjs';
import { usesReactPrototype } from './react-prototype.mjs';
import { usesExperience, validateExperience } from './web-experience.mjs';
import { landingPlans } from './landing-plan.mjs';
import { contentDigest } from './assurance.mjs';
import { verifySpecImages } from './spec-images.mjs';
import { validateSurfacePages } from './stage-ui.mjs';
import { assert, describes, isRecord, isSlug, parseIds, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';
import { usesWebDesignContract, validateColorPairs, visualPageFields } from './web-design-contract.mjs';
import { readCommittedFile } from './workspace.mjs';
import { inspectRequirements, serviceFlow, traceRequirements } from './requirements.mjs';

export async function validateBrief(cwd, run) {
  const brief = validateBriefData(await readJSON(cwd, paths.brief), run);
  if (run.requirementsPolicy >= 2 && run.specification) {
    const productMarkdown = await readFile(await within(cwd, paths.product), 'utf8');
    assert(run.specification.materialized === contentDigest({ brief, productMarkdown }), '工作区规格偏离了已确认版本。');
    if (run.specification.referenceImages) await verifySpecImages(cwd, run.specification.referenceImages);
  }
  return brief;
}

export function validateBriefData(brief, run, { partial = false, draft = false } = {}) {
  const { platforms, mode } = run;
  const knownPlatforms = mode === 'incremental' ? ['web', 'mobile'] : platforms;
  assert(brief?.version === 2 || (brief?.version === 1 && run.requirements?.version !== 2),
    'brief.json needs version 2 for feature-level requirements.');
  assert(!brief.scope || brief.version === 2, '领域清单需要使用版本 2 的功能规格。');
  const actors = partial && Array.isArray(brief.audiences) && brief.audiences.length === 0
    ? new Set() : parseIds(brief.audiences, 'Audiences');
  const flowIds = partial && Array.isArray(brief.flows) && brief.flows.length === 0
    ? new Set() : parseIds(brief.flows, 'Flows');
  for (const actor of brief.audiences) {
    assert(actor.market === undefined || ['tob', 'toc'].includes(actor.market), actor.id + ' 的受众标签必须是 tob 或 toc。');
    assert(describes(actor.name) && Array.isArray(actor.needs) && actor.needs.length && actor.needs.every(describes), `Missing audience details for ${actor.id}.`);
  }
  for (const flow of brief.flows) {
    assert(brief.version === 2 || (flow.features === undefined && flow.removedFeatures === undefined && brief.assurance === undefined), 'Feature definitions require brief.version=2.');
    const knownAudience = actors.has(flow.audienceId) || (partial && isSlug(flow.audienceId));
    assert(knownAudience && knownPlatforms.includes(flow.platform) && describes(flow.trigger)
      && describes(flow.success) && Array.isArray(flow.steps) && flow.steps.length && flow.steps.every(describes)
      && Array.isArray(flow.edgeCases) && flow.edgeCases.every(describes), `Incomplete user flow ${flow.id}.`);
  }
  for (const target of partial ? [] : platforms) {
    assert(brief.flows.some((flow) => flow.platform === target), `The brief needs a ${target} user flow.`);
  }
  if (mode === 'incremental') {
    assert(Array.isArray(brief.changedFlowIds) && new Set(brief.changedFlowIds).size === brief.changedFlowIds.length
      && brief.changedFlowIds.every((id) => flowIds.has(id) && platforms.includes(brief.flows.find((flow) => flow.id === id).platform)),
    'changedFlowIds must contain only distinct flows on the selected platforms.');
  }
  if (brief.version === 2) {
    const report = inspectRequirements(brief, run, { partial });
    if (!draft) assert(!report.questions.length, report.questions.slice(0, 4).map(q => q.text).join(' '));
  }
  return brief;
}

export async function validateTokens(cwd, run, { draft = false } = {}) {
  const tokens = await readJSON(cwd, paths.tokens);
  assert(tokens?.version === 1 && isRecord(tokens.color) && isRecord(tokens.typography), 'Invalid design token schema.');
  assert(['background', 'text', 'accent'].every((key) =>
    typeof tokens.color[key] === 'string' && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(tokens.color[key])),
  'Design tokens must define hexadecimal background, text, and accent colors.');
  if (usesWebDesignContract(run) && run.protocolVersion >= 33 && run.mode === 'new') validateColorPairs(tokens.color);
  assert(describes(tokens.typography.family) && isRecord(tokens.typography.sizes)
    && Object.keys(tokens.typography.sizes).length && isRecord(tokens.spacing) && Object.keys(tokens.spacing).length,
  'Design tokens must define type sizes, font family, and spacing.');
  const hasMeasure = usesWebDesignContract(run) && tokens.typography.measure !== undefined;
  const measure = tokens.typography.measure;
  // The design contract specifies ch as the only unit. Canonicalize plain numbers
  // at authoring time only. Downstream reads never modify accepted artifacts.
  const normalize = draft && hasMeasure && run.protocolVersion >= 12 && Number.isFinite(measure) && measure > 0;
  if (normalize) tokens.typography.measure = measure + 'ch';
  if (hasMeasure) assert(/^(?:\d+\.?\d*|\.\d+)ch$/.test(tokens.typography.measure) && parseFloat(tokens.typography.measure) > 0, 'Invalid typography.measure.');
  const { landing, landingFamily } = tokens.typography;
  if (landingFamily !== undefined) {
    assert(describes(landingFamily), 'Design tokens typography.landingFamily must be a non-empty font stack string.');
  }
  if (landing !== undefined) {
    assert(isRecord(landing), 'Design tokens typography.landing must be an object.');
    for (const role of ['body', 'heading', 'hero']) {
      if (Object.hasOwn(landing, role)) {
        assert(describes(landing[role]), `Design tokens typography.landing.${role} must be a non-empty font stack string.`);
      }
    }
  }
  if (normalize) await replaceWorkerOutput(cwd, paths.tokens, JSON.stringify(tokens, null, 2) + '\n');
  return tokens;
}

function samePageDefinition(previous, page, run) {
  const fields = ['title', 'route', 'platform', 'visualReferenceAudience'];
  const normalized = values => Array.isArray(values) ? [...new Set(values)].sort() : values;
  return fields.every(key => previous[key] === page[key])
    && (previous.surface === undefined || previous.surface === page.surface)
    && isDeepStrictEqual(normalized(previous.flowIds), normalized(page.flowIds))
    && isDeepStrictEqual(normalized(previous.states), normalized(page.states))
    && (!usesWebDesignContract(run) || page.platform !== 'web' ||
      visualPageFields.every(key => isDeepStrictEqual(previous[key], page[key])))
    && (!usesExperience(run) || page.platform !== 'web' ||
      ['workspace', 'regions', 'outsideWorkspace', 'productSlice'].every(key => isDeepStrictEqual(previous[key], page[key])));
}

async function validateChangedPages(cwd, run, catalog) {
  const changed = new Set(catalog.changedPageIds);
  const selected = new Set(run.platforms);
  const source = await readCommittedFile(cwd, run.baseCommit, paths.pages);
  const previousPages = new Map();
  if (source !== undefined) {
    let baseline;
    try { baseline = JSON.parse(source); } catch {
      throw new Error(`Invalid JSON in baseline ${paths.pages}.`);
    }
    assert(baseline?.version === 1, `Baseline ${paths.pages} must have version 1.`);
    parseIds(baseline.pages, 'Baseline pages');
    for (const page of baseline.pages) previousPages.set(page.id, page);
  }

  const outOfScope = new Set([...previousPages.values()]
    .filter(page => !selected.has(page.platform)).map(page => page.id));
  const missing = [];
  for (const page of catalog.pages) {
    const previous = previousPages.get(page.id);
    const unchanged = previous && samePageDefinition(previous, page, run);
    if (unchanged) {
      outOfScope.delete(page.id);
    } else if (outOfScope.has(page.id) || !selected.has(page.platform)) {
      if (source !== undefined) outOfScope.add(page.id);
    } else if (!changed.has(page.id)) {
      missing.push(page.id);
    }
  }
  assert(!outOfScope.size, `Preserve baseline pages outside the selected platforms: ${[...outOfScope].join(', ')}.`);
  assert(!missing.length, `changedPageIds must include every new or changed page on selected platforms: ${missing.join(', ')}.`);
  if (run.protocolVersion >= 29 && usesReactPrototype(run)) checkSliceScope(previousPages, catalog);
}

export async function validateScreens(cwd, run) {
  const brief = await validateBrief(cwd, run);
  const { flows } = brief;
  const knownPlatforms = run.mode === 'incremental' ? ['web', 'mobile'] : run.platforms;
  const catalog = await readJSON(cwd, paths.pages);
  assert(catalog?.version === 1, 'pages.json must have version 1.');
  const ids = parseIds(catalog.pages, 'Pages');
  const covered = new Set();
  const routes = new Set();
  for (const page of catalog.pages) {
    assert(describes(page.title) && typeof page.route === 'string' && page.route.startsWith('/') && knownPlatforms.includes(page.platform),
      `Incomplete page details for ${page.id}.`);
    assert(page.visualReferenceAudience === undefined || ['tob', 'toc'].includes(page.visualReferenceAudience),
      `Page ${page.id} visualReferenceAudience must be "tob" or "toc".`);
    const route = `${page.platform}:${page.route}`;
    assert(!routes.has(route), `Duplicate page route ${route}.`);
    routes.add(route);
    assert(Array.isArray(page.flowIds) && page.flowIds.length > 0 && Array.isArray(page.states)
      && page.states.includes('default') && page.states.every(isSlug), `Missing states or flow links for ${page.id}.`);
    for (const id of page.flowIds) {
      assert(flows.some((flow) => flow.id === id && flow.platform === page.platform), `Unknown ${page.platform} flow ${id} in ${page.id}.`);
      covered.add(id);
    }
  }
  assert(flows.every((flow) => serviceFlow(flow) || covered.has(flow.id)), 'All user flows must link to a page on the matching platform.');
  if (run.mode === 'incremental') {
    assert(Array.isArray(catalog.changedPageIds) && new Set(catalog.changedPageIds).size === catalog.changedPageIds.length
      && catalog.changedPageIds.every((id) => ids.has(id) && run.platforms.includes(catalog.pages.find((page) => page.id === id).platform)), 'changedPageIds must contain only impacted page IDs from the updated catalog.');
  }
  validateSurfacePages(catalog, run);
  if (usesExperience(run)) {
    const product = await readFile(await within(cwd, paths.product), 'utf8');
    validateExperience(catalog, run, brief, product);
    landingPlans(run, catalog, brief, product);
  }
  if (brief.version === 2) traceRequirements(brief, run, catalog);
  if (usesWebDesignContract(run)) {
    for (const page of catalog.pages.filter(page => page.platform === 'web' &&
      (run.mode !== 'incremental' || catalog.changedPageIds.includes(page.id)))) {
      assert(page.primaryAction === null || describes(page.primaryAction), 'Page ' + page.id + ' needs primaryAction or null.');
    }
  }
  if (run.mode === 'incremental' && run.protocolVersion >= 6 && run.baseCommit && !run.planDigest) {
    await validateChangedPages(cwd, run, catalog);
  }
  applyPageMarkets(catalog, brief, run);
  return catalog;
}

export async function validateInterfaces(cwd, run) {
  const openapi = await readJSON(cwd, paths.openapi);
  assert(typeof openapi?.openapi === 'string' && /^3\.[01]\.\d+$/.test(openapi.openapi)
    && describes(openapi.info?.title) && describes(openapi.info?.version) && isRecord(openapi.paths), 'openapi.json must be an OpenAPI 3 document.');
  const fixtures = await readJSON(cwd, paths.fixtures);
  assert(isRecord(fixtures) && fixtures.version === 1 && isRecord(fixtures.operations), 'fixtures.json must contain a version and an operations map.');
  const operations = new Set();
  for (const [route, path] of Object.entries(openapi.paths)) {
    assert(route.startsWith('/') && isRecord(path), `Invalid OpenAPI path ${route}.`);
    for (const [verb, operation] of Object.entries(path)) {
      if (!['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'trace'].includes(verb)) continue;
      assert(describes(operation?.operationId) && isRecord(operation.responses), `OpenAPI operation ${verb} ${route} needs an operationId and responses.`);
      assert(!operations.has(operation.operationId), `Duplicate OpenAPI operationId ${operation.operationId}.`);
      operations.add(operation.operationId);
      assert(Object.hasOwn(fixtures.operations, operation.operationId), `Missing fixture for ${operation.operationId}.`);
    }
  }
  if (run) {
    const brief = await validateBrief(cwd, run);
    if (brief.version === 2) traceRequirements(brief, run, { operations });
  }
  const plan = await readJSON(cwd, paths.implementation);
  assert(plan?.version === 1 && Array.isArray(plan.frontend) && plan.frontend.length && Array.isArray(plan.backend),
    'implementation.json must declare frontend and backend owned paths.');
  const normalized = { ...plan };
  for (const owner of ['frontend', 'backend']) {
    normalized[owner] = [...new Set(plan[owner].map((value) => {
      assert(typeof value === 'string', `Expected a repository path in the ${owner} plan.`);
      const path = value.trim().replace(/^\.\//, '').replace(/\/\*\*$/, '').replace(/\/+$/, '');
      const parts = path.split('/');
      assert(path && !/[\p{Cc}\\:*?]/u.test(path)
        && parts.every((part) => part && !['.', '..', '.git', '.appfoundry', 'node_modules'].includes(part.toLowerCase())),
      `Invalid owned path in the ${owner} plan: ${JSON.stringify(value).slice(0, 140)}.`);
      return path;
    }))];
  }
  const backendPaths = normalized.backend.map(path => path.toLowerCase());
  for (const front of normalized.frontend) {
    const path = front.toLowerCase();
    assert(!backendPaths.some(back => back === path || path.startsWith(back + '/') || back.startsWith(path + '/')),
      `Parallel work scopes overlap at ${front}.`);
  }
  return normalized;
}
