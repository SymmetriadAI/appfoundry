import { isDeepStrictEqual } from 'node:util';
import { validateSurfacePages } from './stage-ui.mjs';
import { assert, describes, isRecord, isSlug, parseIds, paths, readJSON } from './stage-files.mjs';
import { readCommittedFile } from './workspace.mjs';

export async function validateBrief(cwd, run) {
  return validateBriefData(await readJSON(cwd, paths.brief), run);
}

export function validateBriefData(brief, run, { partial = false } = {}) {
  const { platforms, mode } = run;
  const knownPlatforms = mode === 'incremental' ? ['web', 'mobile'] : platforms;
  assert(brief?.version === 1, 'brief.json must have version 1.');
  const actors = partial && Array.isArray(brief.audiences) && brief.audiences.length === 0
    ? new Set() : parseIds(brief.audiences, 'Audiences');
  const flowIds = partial && Array.isArray(brief.flows) && brief.flows.length === 0
    ? new Set() : parseIds(brief.flows, 'Flows');
  for (const actor of brief.audiences) {
    assert(describes(actor.name) && Array.isArray(actor.needs) && actor.needs.length && actor.needs.every(describes), `Missing audience details for ${actor.id}.`);
  }
  for (const flow of brief.flows) {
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
  return brief;
}

export async function validateTokens(cwd) {
  const tokens = await readJSON(cwd, paths.tokens);
  assert(tokens?.version === 1 && isRecord(tokens.color) && isRecord(tokens.typography), 'Invalid design token schema.');
  assert(['background', 'text', 'accent'].every((key) =>
    typeof tokens.color[key] === 'string' && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(tokens.color[key])),
  'Design tokens must define hexadecimal background, text, and accent colors.');
  assert(describes(tokens.typography.family) && isRecord(tokens.typography.sizes)
    && Object.keys(tokens.typography.sizes).length && isRecord(tokens.spacing) && Object.keys(tokens.spacing).length,
  'Design tokens must define type sizes, font family, and spacing.');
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
}

function samePageDefinition(previous, page) {
  const fields = ['title', 'route', 'platform', 'visualReferenceAudience'];
  const normalized = values => Array.isArray(values) ? [...new Set(values)].sort() : values;
  return fields.every(key => previous[key] === page[key])
    && (previous.surface === undefined || previous.surface === page.surface)
    && isDeepStrictEqual(normalized(previous.flowIds), normalized(page.flowIds))
    && isDeepStrictEqual(normalized(previous.states), normalized(page.states));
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
    const unchanged = previous && samePageDefinition(previous, page);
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
}

export async function validateScreens(cwd, run) {
  const { flows } = await validateBrief(cwd, run);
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
  assert(flows.every((flow) => covered.has(flow.id)), 'All user flows must link to a page on the matching platform.');
  if (run.mode === 'incremental') {
    assert(Array.isArray(catalog.changedPageIds) && new Set(catalog.changedPageIds).size === catalog.changedPageIds.length
      && catalog.changedPageIds.every((id) => ids.has(id) && run.platforms.includes(catalog.pages.find((page) => page.id === id).platform)), 'changedPageIds must contain only impacted page IDs from the updated catalog.');
  }
  validateSurfacePages(catalog, run);
  if (run.mode === 'incremental' && run.protocolVersion >= 6 && run.baseCommit && !run.planDigest) {
    await validateChangedPages(cwd, run, catalog);
  }
  return catalog;
}

export async function validateInterfaces(cwd) {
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
  const plan = await readJSON(cwd, paths.implementation);
  assert(plan?.version === 1 && Array.isArray(plan.frontend) && plan.frontend.length && Array.isArray(plan.backend),
    'implementation.json must declare frontend and backend owned paths.');
  const normalized = { ...plan };
  for (const owner of ['frontend', 'backend']) {
    normalized[owner] = [...new Set(plan[owner].map((value) => {
      assert(typeof value === 'string', `Expected a repository path in the ${owner} plan.`);
      const path = value.trim().replace(/^\.\//, '').replace(/\/\*\*$/, '').replace(/\/+$/, '');
      const parts = path.split('/');
      assert(path && !/[\x00-\x1f\x7f\\:*?]/.test(path)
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
