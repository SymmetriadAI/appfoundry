import { readFileSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declinesLibrary, designSurfaces, prefersStatic, termMatcher } from './design-intent.mjs';
import { casePreview } from './design-previews.mjs';
import { designPriorities } from './design-reviews.mjs';

let cachedMotionRecipes;
function getMotionRecipes() {
  if (!cachedMotionRecipes) {
    cachedMotionRecipes = JSON.parse(readFileSync(new URL('../docs/design-guidelines/style-library/motion-patterns.json', import.meta.url), 'utf8'));
  }
  return cachedMotionRecipes;
}

const library = fileURLToPath(new URL('../docs/design-guidelines/', import.meta.url));
const skillLibrary = fileURLToPath(new URL('../skills/', import.meta.url));
const sources = [
  { source: 'style-selection.md', limit: 4_000 },
  { source: 'INDEX.md', limit: 4_400, select: markdown => markdown.replace(/\[([^\]]+)\]\((?!https?:)[^)]+\)/g, '$1') },
];

const visualPromptDirectory = 'visual-reference-prompts/prompts';
const visualPromptModules = {
  foundation: { source: `${visualPromptDirectory}/00_global_design_foundation.txt`, limit: 3_800 },
  tobProduct: { source: `${visualPromptDirectory}/01_tob_application_ui.txt`, limit: 5_200 },
  tocProduct: { source: `${visualPromptDirectory}/02_toc_consumer_product_ui.txt`, limit: 6_100 },
  tobLanding: { source: `${visualPromptDirectory}/03_tob_landing_page.txt`, limit: 4_300 },
  tocLanding: { source: `${visualPromptDirectory}/04_toc_landing_page.txt`, limit: 4_700 },
  frontend: { source: `${visualPromptDirectory}/05_appfoundry_frontend.txt`, limit: 3_100 },
};

const landingSections = { design: 'Strategy', screens: 'Page structure', contracts: 'Acceptance', integration: 'Acceptance', verify: 'Acceptance', prototype: 'Page structure', frontend: 'Page structure' };
const uiSkillStages = new Set(['design', 'screens', 'prototype', 'contracts', 'frontend', 'integration', 'verify', 'debug']);
const motionBuildStages = new Set(['frontend', 'debug']);
const designSystemStages = new Set(['design', 'contracts', 'frontend', 'integration', 'verify', 'debug']);
const reactReviewStages = new Set(['prototype', 'frontend', 'integration', 'verify', 'debug']);
const verificationSections = {
  contracts: 'Plan evidence', integration: 'Exercise the flow', debug: 'Diagnose evidence', verify: 'Review evidence',
};

function markdownBody(markdown) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
}

function selectSections(markdown, titles) {
  return markdown.split(/(?=^## )/m)
    .filter((section) => titles.includes(section.split(/\r?\n/, 1)[0].slice(3)))
    .join('\n\n');
}

function excerpt(text, byteLimit) {
  const bytes = Buffer.from(text.trim());
  if (bytes.length <= byteLimit) return bytes.toString();
  const marker = '\n\n[Excerpt shortened]';
  let end = byteLimit - Buffer.byteLength(marker);
  if (end <= 0) return '';
  // Take whole UTF-8 characters when the byte boundary falls inside a character.
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString().trimEnd() + marker;
}

async function regularLibraryFile(root, source) {
  const filename = join(root, source);
  const info = await lstat(filename);
  if (!info.isFile() || await realpath(filename) !== filename) {
    throw new Error(`Design reference must be a regular file in the library: ${source}`);
  }
  return filename;
}

async function loadReferences(directory, entries) {
  const root = await realpath(directory);
  return Promise.all(entries.map(async ({ source, limit, select }) => {
    const markdown = await readFile(await regularLibraryFile(root, source), 'utf8');
    const title = excerpt(markdown.match(/^#\s+(.+)$/m)?.[1] ?? source, 180);
    return { source, title, excerpt: excerpt(select ? select(markdown) : markdown, limit) };
  }));
}

const styleCatalogSource = 'style-library/catalog.json';
const styleCatalogLimit = 27_000;
const visualArtDirectionSource = 'visual-art-direction.md';
const visualArtDirectionLimit = 4_500;
const referenceLibrarySource = 'reference-library.json';

function formatStyleLibraryCatalog(raw, ids) {
  const catalog = JSON.parse(raw);
  const items = ids ? catalog.filter(item => ids.includes(item.id)) : catalog;
  if (!Array.isArray(items)) throw new Error('Style library catalog must be a JSON array.');
  const formatGroup = (kind) => items
    .filter((item) => item?.kind === kind)
    .map((item) => {
      const fit = Array.isArray(item.fit) ? item.fit.slice(0, 2).join('、') : '';
      const avoid = Array.isArray(item.avoid) ? item.avoid.slice(0, 1).join('、') : '';
      const role = item.role && !ids ? ` ${item.role}; motion: ${item.recommendedMotion.product.join(', ')} / ${item.recommendedMotion.landing.join(', ')}.` : '';
      return `- ${item.id} (${item.name} / ${item.zh}, ${item.category}): ${item.summary}${fit ? ` 适用：${fit}` : ''}${avoid ? `；慎用：${avoid}` : ''}。${role}`;
    });
  const ui = formatGroup('ui');
  const motion = formatGroup('motion');
  const font = ({ zh, en, weight, zhWeight = weight }) => `${zh} ${zhWeight} / ${en} ${weight}`;
  const typography = items.filter((item) => item.kind === 'ui' && item.typography).map(({ id, typography: type }) => {
    const base = `App heading ${font(type.heading)}, body ${font(type.body)}`;
    const utility = type.utility ? `, ${type.utility.label} ${font(type.utility)}` : '';
    const landing = type.landing;
    if (!landing) return `- ${id}: ${base}${utility}`;
    const headline = landing.hero
      ? `H1 ${font(landing.hero)}, H2 ${font(landing.heading)}`
      : `H1/H2 ${font(landing.heading)}`;
    return `- ${id}: ${base}${utility}. Landing: ${headline}, body ${font(landing.body)}`;
  });
  return [
    '# AppFoundry 设计库索引',
    '',
    `## UI Styles (${ui.length})`,
    ...ui,
    '',
    `## Motion Styles (${motion.length})`,
    ...motion,
    '',
    '## Font recommendations (Chinese / English)',
    'When a Chinese face ships only one weight, use that weight and font-synthesis-weight: none; select a real alternate weight or use size/spacing for hierarchy.',
    ...typography,
  ].join('\n');
}

export function loadDesignReferences(directory = library) {
  return loadReferences(directory, sources);
}

export async function loadStyleLibraryCatalog(directory = library, ids) {
  const [entry] = await loadReferences(directory, [{
    source: styleCatalogSource,
    limit: styleCatalogLimit,
    select: raw => formatStyleLibraryCatalog(raw, ids),
  }]);
  return { ...entry, title: 'AppFoundry 设计库索引' };
}

export async function loadVisualArtDirection(directory = library, { logoOnly = false, stage } = {}) {
  function select(markdown) {
    if (logoOnly) return markdown.split('\n').filter(line =>
      line.startsWith('# ') || line.includes('**Brand Logo (') || line.startsWith('- Never ask')).join('\n');
    if (!stage) return markdown;
    const sections = stage === 'review' ? [3, 4] : [2, 3];
    return markdown.split(/(?=^## )/m).filter(section => sections.includes(Number(/^## (\d+)\./.exec(section)?.[1])))
      .join('\n').split('\n').filter(line => stage !== 'visual' || !line.includes('**Brand Logo (')).join('\n');
  }
  const [entry] = await loadReferences(directory, [{
    source: visualArtDirectionSource, limit: visualArtDirectionLimit, select,
  }]);
  if (!entry.excerpt) throw new Error('Missing visual art direction for ' + stage);
  return entry;
}

// A task lens describes a design problem. It never invents a product or URL
// when the library has no actual benchmark for a domain.
const lenses = [
  ['相册与私密分享', 'Keep the actual image and its author prominent. Make the current audience visible, show pending and revoked access clearly, and preserve the browsing position when returning from a photo.',
    ['相册','图库','私密图文','关注流','关注者','私密照片','photo album','photo gallery','private photo','followers only','photo sharing'],
    ['editorial','warm-minimalism','swiss','paper-e-ink','quiet-luxury']],
  ['节目单与选场', 'Keep dates, prices and availability comparable. Make the selected work recognisable.',
    ['电影节','影院','选票','影票','演唱会','购票','票务','展演','音乐节','剧场','cinema','film festival','concert','ticketing','tickets'],
    ['editorial','swiss','retro-futurism-y2k-vaporwave','brutalism','maximalism-collage','bauhaus-geometric']],
  ['自然观察与图鉴', 'Prioritise identification, specimen scale and provenance. Keep observation controls within reach.',
    ['图鉴','野鸟','观鸟','自然观察','植物识别','野外观察','物种','birding','birdwatching','field guide','wildlife','species'],
    ['organic-biophilic','paper-e-ink','editorial','bauhaus-geometric','swiss','playful-memphis-whimsical']],
  ['日常配方与计时', 'Surface current quantities, units, progress and the next action without competing with the controls.',
    ['冲煮','手冲','计时器','倒计时','咖啡豆','烘焙','配方','食谱','coffee','brew','countdown','timer','recipe'],
    ['soft-industrial','warm-minimalism','skeuomorphism','bauhaus-geometric','quiet-luxury','minimalism']],
  ['训练与习惯', 'Make the current effort, next step and recovery obvious without overloading progress feedback.',
    ['健身','训练课','跑步','瑜伽','运动记录','打卡','fitness','workout','running','exercise','habit tracker'],
    ['flat-design','swiss','warm-minimalism','pixel-art-retro-arcade','soft-industrial']],
  ['收听与播放', 'Preserve transport, position and queue when switching context.',
    ['播客','播放器','在线电台','音频播放','podcast','media player','playlist','music player'],
    ['skeuomorphism','editorial','minimalism','retro-futurism-y2k-vaporwave','glassmorphism']],
  ['参观与预约', 'Help visitors compare times, locations and remaining capacity.',
    ['参观预约','博物馆','美术馆','展览预约','门票预约','museum','gallery visit'],
    ['swiss','editorial','bauhaus-geometric','paper-e-ink','quiet-luxury']],
];

function relevantLenses(match) {
  return lenses.map(([name, guidance, terms, styles]) => ({
    name, guidance, styles, hits: terms.filter(term => match(term) > 0),
  })).filter(row => row.hits.length).sort((a, b) => b.hits.length - a.hits.length).slice(0, 2);
}

function selectMethods(catalog, match, chosen, benchmarks, isStatic, priorityFor, tasks) {
  // Broad catalog aliases (e.g. "dashboard") are useful in the browser, but
  // should not override explicit visual requests in a project description.
  const excluded = new Set();
  const requested = [];
  for (const entry of catalog) {
    const terms = [entry.id, entry.zh, ...(entry.signals ?? [])];
    const hits = terms.filter(term => match(term) > 0);
    if (priorityFor(entry.id) < 0 || terms.some(term => match(term) < 0)
      || isStatic && entry.kind === 'motion') excluded.add(entry.id);
    if (hits.length) requested.push({ id: entry.id, hits });
  }
  // "Warm Minimalism" expresses one preference. Don't also suggest its suffix.
  const explicit = requested.filter(a => a.hits.some(hit => !requested.some(b =>
    a !== b && b.hits.some(other => other.toLowerCase().includes(hit.toLowerCase()) && other.length > hit.length))));
  const ids = [...new Set([...explicit.map(row => row.id), ...chosen])];
  const byId = new Map(catalog.map(item => [item.id, item]));
  const preferReviewed = (a, b) => priorityFor(b) - priorityFor(a);
  if (!ids.length && !tasks.length) {
    for (const item of benchmarks) {
      const id = item.styles.find(id => !excluded.has(id) && !ids.includes(id));
      if (id) ids.push(id);
    }
    for (const id of benchmarks.flatMap(item => item.styles)) {
      if (!excluded.has(id) && !ids.includes(id)) ids.push(id);
    }
  }
  if (!ids.length && tasks.length) {
    // Interleave plausible directions. Prefer new visual dimensions before
    // filling out similar options. Explicit tastes always take precedence.
    const pool = new Set([...benchmarks.map(row => row.styles[0]), ...tasks.flatMap(row => row.styles),
      ...benchmarks.flatMap(row => row.styles)].filter(id => byId.has(id) && !excluded.has(id)));
    const covered = new Set();
    while (pool.size && ids.length < 4) {
      const score = id => byId.get(id).dimensions.filter(d => !covered.has(d)).length;
      const best = [...pool].sort((a, b) => preferReviewed(a, b) || (ids.length ? score(b) - score(a) : 0))[0];
      ids.push(best);
      for (const dimension of byId.get(best).dimensions) covered.add(dimension);
      pool.delete(best);
    }
  }
  return ids.filter(id => !excluded.has(id) && byId.has(id)).sort(preferReviewed).slice(0, 4).map(id => {
    const { kind, zh, dimensions, summary, avoid, reviewCheck } = byId.get(id);
    return { id, kind, zh, dimensions, summary, avoid: avoid?.[0], reviewCheck: reviewCheck?.zh,
      ...(explicit.some(row => row.id === id) && { requested: true }) };
  });
}

export async function lookupDesignReferences({
  query = '',
  surfaces = [],
  audiences = [],
  styleId,
  motionStyleId,
  referenceIds = [],
  selection,
  limit = 4,
  includeDirectories = true,
  explore = false,
} = {}, directory = library) {
  const root = await realpath(directory);
  const [rawLibrary, rawCatalog] = await Promise.all([
    readFile(await regularLibraryFile(root, referenceLibrarySource), 'utf8'),
    readFile(await regularLibraryFile(root, styleCatalogSource), 'utf8'),
  ]);
  const referenceData = JSON.parse(rawLibrary);
  const catalog = JSON.parse(rawCatalog);
  if (!referenceData || !Array.isArray(referenceData.benchmarks) || !Array.isArray(referenceData.directories)) {
    throw new Error('Reference library must define benchmarks and directories arrays.');
  }
  if (!Array.isArray(catalog)) throw new Error('Style library catalog must be a JSON array.');

  const match = termMatcher(query);
  const surfaceList = [...new Set(surfaces.filter(Boolean))];
  const generic = new Set(['web', 'app', 'mobile', 'product', 'software', 'consumer-app', 'landing', 'saas', 'b2b', 'b2c', '品牌', '产品', '设计', '移动端']);
  const hits = terms => [...new Set(terms)].filter(term => !generic.has(term) && match(term) > 0);
  const priorityFor = designPriorities(selection);
  const tasks = explore && selection?.mode !== 'only' && surfaceList.includes('product') ? relevantLenses(match) : [];
  const candidates = [];
  const knownAudience = audiences[0];
  const singleMarket = ['tob', 'toc'].includes(knownAudience) && audiences.every(tag => tag === knownAudience);
  for (const item of referenceData.benchmarks) {
    // A pending follow request is not evidence for an enterprise sales queue.
    // Keep all candidates for mixed and unresolved audiences.
    if (singleMarket && !item.audiences.includes(knownAudience)) continue;
    const domain = hits([...item.domains, ...item.keywords]);
    const audience = item.audiences.filter(id => audiences.includes(id));
    const caseHits = item.cases.map(example => ({ example, task: hits(example.keywords) }));
    // Do not substitute a sibling task when the specific match was excluded.
    const exactSurfaces = new Set(caseHits.filter(row => row.task.length).map(row => row.example.surface));
    for (const { example, task } of caseHits) {
      if (surfaceList.length && !surfaceList.includes(example.surface)) continue;
      const priority = priorityFor(example.id);
      if (priority < 0 || (!task.length && exactSurfaces.has(example.surface))) continue;
      // Aesthetic similarity alone is never evidence of a related task.
      if (!domain.length && !task.length) continue;
      const rank = domain.length + task.length * 2;
      // Do not let an incidental word (随手记录 contains 手记) displace
      // multiple independent task matches when there is no matching case.
      if (rank === 1 && !priority && tasks[0]?.hits.length > 1 && domain[0].length <= 2) continue;
      const matchedOn = [
        ...task.slice(0, 3).map(term => 'task:' + term),
        ...domain.slice(0, 4).map(term => 'domain:' + term),
        'surface:' + example.surface,
        ...audience.map(id => 'audience:' + id),
      ];
      candidates.push({ item, example, rank, priority, audience: audience.length, matchedOn });
    }
  }
  candidates.sort((a, b) => b.rank - a.rank || b.priority - a.priority || b.audience - a.audience || a.item.id.localeCompare(b.item.id));
  const selected = [];
  const maxItems = Math.max(1, Math.min(Number(limit) || 4, 8));
  // One task per brand and surface. Mixed projects should see both surfaces.
  for (const surface of surfaceList) {
    const best = candidates.find(row => row.example.surface === surface);
    if (best) selected.push(best);
  }
  for (const row of candidates) {
    if (selected.length >= maxItems) break;
    // A single incidental domain word ("reading" in a journal brief) should
    // not fill spare slots when the same surface has a clear task or domain.
    if (row.rank === 1 && selected.some(s => s.example.surface === row.example.surface && s.rank >= 3)) continue;
    if (!selected.some(s => s.item === row.item && s.example.surface === row.example.surface)) selected.push(row);
  }
  const catalogById = new Map(catalog.map(entry => [entry.id, entry]));
  const isStatic = prefersStatic(query);
  const matches = candidates.filter(row => selected.includes(row)).slice(0, maxItems);
  const matchedBenchmarks = matches.map(({ item, example, matchedOn }) => ({
    id: item.id, title: item.title, url: example.sourceUrl ?? item.url, domains: item.domains,
    caseId: example.id, surface: example.surface, task: example.task, avoidWhen: example.avoidWhen,
    captureKind: example.capture?.kind,
    compositionNotes: example.compositionNotes,
    visualCraftNotes: example.visualCraftNotes,
    reviewCheck: example.reviewCheck,
    ...(!isStatic && { motionNotes: example.motionNotes }),
    matchedOn,
  }));
  const chosen = [styleId, motionStyleId, ...referenceIds].filter(Boolean);
  const methods = selectMethods(catalog, match, chosen, matches.map(row => row.item), isStatic, priorityFor, tasks);
  const styleExamples = methods.flatMap(({ id }) => {
    const entry = catalogById.get(id);
    return entry.examples.slice(0, 2).map(({ title, url, observe, scope }) => ({
      styleId: id, styleName: entry.name, role: entry.role, kind: entry.kind, title, url, observe, scope,
    }));
  }).slice(0, 6);

  const matchingDirectories = referenceData.directories
    .filter((entry) => !surfaceList.length || (entry.surfaces ?? []).some((surface) => surfaceList.includes(surface)))
    .sort((a, b) => {
      if (surfaceList.length === 1) {
        const aExact = a.surfaces?.length === 1 && a.surfaces[0] === surfaceList[0] ? 1 : 0;
        const bExact = b.surfaces?.length === 1 && b.surfaces[0] === surfaceList[0] ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
      }
      return 0;
    })
    .slice(0, 6)
    .map(({ id, name, url, purpose, surfaces: entrySurfaces }) => ({
      id, name, url, purpose, surfaces: entrySurfaces,
    }));

  return {
    source: referenceLibrarySource,
    ...(explore && {
      exploration: {
        scope: tasks.map(({ name, guidance, hits }) => ({ name, guidance, hits })),
        index: catalog.filter(entry => priorityFor(entry.id) >= 0 && !(isStatic && entry.kind === 'motion') &&
          ![entry.id, entry.zh, ...(entry.signals ?? [])].some(term => match(term) < 0))
          .map(entry => [entry.id, entry.zh, entry.dimensions.join('/'), entry.fit?.[0]]),
        instructions: 'Use the compact index and shortlisted methods as optional studies. Compare distinct compositions mentally, including an original approach. Commit to one direction that fits these users and this content. Avoid defaulting to a generic dashboard. State why briefly in DESIGN.md. Record only borrowed methods in meta.referenceIds, separate from any custom styleId. Respect all exclusions.',
      },
    }),
    matchedBenchmarks,
    methods,
    styleExamples,
    ...(includeDirectories && selection?.mode !== 'only' && { directories: matchingDirectories }),
  };
}

export function loadMotionPatterns(surfaces, patternIds, { examples = true } = {}) {
  const motionRecipes = getMotionRecipes();
  const selected = patternIds ? new Set(patternIds) : null;
  return {
    tokens: motionRecipes.tokens,
    patterns: motionRecipes.patterns.filter(item => item.surfaces.some(surface => surfaces.includes(surface))
      && (!selected || selected.has(item.id))).map(({ example, ...item }) => examples ? { ...item, example } :
      { id: item.id, surfaces: item.surfaces, trigger: item.trigger, timing: item.timing }),
  };
}

export function suggestedMotionPatterns(query, surfaces, options) {
  const match = termMatcher(query);
  const ids = prefersStatic(query) ? [] : getMotionRecipes().patterns
    .filter(item => item.surfaces.some(surface => surfaces.includes(surface)))
    .filter(item => item.keywords.some(term => match(term) > 0))
    .map(item => item.id);
  return loadMotionPatterns(surfaces, ids, options);
}

export function loadMotionStyleMatrix() {
  return loadReferences(library, [{ source: 'motion-selection.md', limit: 2_400 }]);
}

export function loadLayoutPatterns(archetypes = []) {
  const labels = {
    dashboard: 'Dashboard', detail: 'Detail', 'list-triage': 'List triage', 'master-detail': 'Master–detail', 'focused-form': 'Focused form',
    'editorial-landing': 'Editorial landing', 'reading-canvas': 'Reading canvas', 'catalog-grid': 'Catalog grid',
  };
  const requested = [...archetypes];
  const layoutRows = requested.filter(id => Object.hasOwn(labels, id)).map(id => labels[id]);
  if (requested.length && !layoutRows.length) return Promise.resolve([]);
  return loadReferences(library, [{
    source: 'layout-patterns.md', limit: 4_000,
    select: markdown => layoutRows.length ? markdown.split('\n').filter(line => !line.startsWith('|') ||
      ['| Archetype', '| ---', ...layoutRows.map(label => '| ' + label + ' |')].some(prefix => line.startsWith(prefix))).join('\n')
      : markdown,
  }]);
}

export async function loadSelectedDesignReferences(tokens, pages, {
  includeImages = false,
  includeMotionExamples = false,
  selection,
} = {}) {
  const [styles, typefaces] = await Promise.all([styleCatalogSource, 'style-library/typefaces.json'].map(async source =>
    JSON.parse(await readFile(await regularLibraryFile(library, source), 'utf8'))));
  const meta = tokens.meta ?? {};
  const ids = new Set([meta.styleId, meta.motionStyleId, ...(meta.referenceIds ?? [])]);
  const priorityFor = designPriorities(selection);
  const chosen = [...ids].filter(id => priorityFor(id) >= 0)
    .map(id => styles.find(item => item.id === id)).filter(Boolean);
  const ui = chosen.filter(item => item.kind === 'ui');
  const style = ui[0];
  const motion = chosen.find(item => item.kind === 'motion');
  const summarize = ({ id, name, dimensions, intent, guidelines, avoid, visual, typography, grammar, examples, sources, reviewCheck }) =>
    ({ id, name, dimensions, intent, guidelines, avoid, visual, typography, grammar, examples, sources, reviewCheck: reviewCheck?.zh });
  const additional = chosen.filter(item => item !== style && item !== motion);
  const fonts = new Set();
  if (style) {
    const type = style.typography;
    for (const row of [type.heading, type.body, type.utility, ...Object.values(type.landing ?? {})]) {
      if (row) { fonts.add(row.zh); fonts.add(row.en); }
    }
  }
  const projectType = tokens.typography ?? {};
  for (const stack of [projectType.family, projectType.landingFamily, ...Object.values(projectType.landing ?? {}),
    ...Object.values(projectType.locales ?? {}).map(locale => locale?.family)]) {
    if (typeof stack !== 'string') continue;
    for (const family of stack.split(',')) fonts.add(family.trim().replace(/^["']|["']$/g, ''));
  }
  const patterns = new Set(tokens.motion?.patterns ?? []);
  for (const page of pages) {
    for (const entry of [...(page.transitions ?? []), ...(page.sectionChoreography ?? [])]) patterns.add(entry.pattern);
  }
  const surfaces = pages.length ? pages.map(({ surface }) => surface) : ['product', 'landing'];
  const layouts = pages.length && selection?.mode !== 'only' ? await loadLayoutPatterns(new Set(pages.map(page => page.layoutArchetype))) : [];
  const imageIds = includeImages ? ui.slice(0, 2).map(item => item.id) : [];
  const images = await Promise.all(imageIds.map(id => regularLibraryFile(library, 'style-library/images/' + id + '.webp')));
  return {
    context: {
      ...(style && { style: summarize(style) }),
      ...(motion && { motion: summarize(motion) }),
      ...(additional.length && { additional: additional.map(({ id, dimensions, summary, guidelines, avoid }) =>
        ({ id, dimensions, summary, guidelines: guidelines.slice(0, 2), avoid: avoid[0] })) }),
      layouts,
      typefaces: Object.fromEntries([...fonts].filter(name => Object.hasOwn(typefaces, name)).map(name => [name, typefaces[name]])),
      motionRecipes: selection?.mode === 'only' ? [] : loadMotionPatterns(surfaces, patterns, { examples: true }).patterns
        .map(({ id, trigger, timing, implementation, static: reducedMotion, properties, avoidWhen, example }) => ({
          id, trigger, timing, implementation, reducedMotion,
          ...(properties && { properties }),
          ...(avoidWhen && { avoidWhen }),
          ...(includeMotionExamples && example && { example }),
        })),
    },
    images, imageIds,
  };
}

export async function loadVisualReferencePrompts(modules, directory = library) {
  const references = await loadReferences(directory, modules.map((module) => visualPromptModules[module]));
  return Object.fromEntries(modules.map((module, index) => [module, references[index]]));
}

export function loadLandingPageReferences(stage, directory = skillLibrary) {
  return loadReferences(directory, [{
    source: 'landing-page-design/SKILL.md', limit: 2_500,
    select: (markdown) => selectSections(markdown, [landingSections[stage]]),
  }]);
}

const frontendChecklist = markdown => selectSections(markdown, ['Pre-delivery checklist']);

export async function loadUiSkillReferences(stage, platforms, directory = skillLibrary, run) {
  if (!uiSkillStages.has(stage) || !platforms.length) return [];
  const web = platforms.includes('web');
  // Debug receives the full context for an unknown failure, as do native-only runs.
  const compact = web && stage !== 'debug';
  const motionSections = ['Design'];
  if (stage === 'design' || stage === 'screens') motionSections.push('Find useful motion', 'Choreography');
  if (stage === 'prototype' || stage === 'frontend') motionSections.push('Choreography');
  if (stage === 'debug') motionSections.push('Diagnose motion');
  if (motionBuildStages.has(stage)) {
    if (web) motionSections.push('Web');
    if (platforms.includes('mobile')) motionSections.push('Expo and React Native');
  }
  if (stage === 'verify') motionSections.push('Verification');
  const entries = [];
  if (!compact || ['design', 'prototype', 'frontend', 'verify'].includes(stage)) {
    const checklist = compact && ['frontend', 'verify'].includes(stage);
    entries.push({ source: 'minimal-frontend/SKILL.md', limit: 4_000, select: checklist ? frontendChecklist : markdownBody });
  }
  entries.push({ source: 'motion-design/SKILL.md', limit: 3_500, select: markdown => selectSections(markdown, motionSections) });
  entries.push({
    source: 'interface-design/SKILL.md', limit: 2_000,
    select: (markdown) => selectSections(markdown, ['design', 'screens', 'contracts'].includes(stage)
      ? ['Choose the interface'] : ['Review the result']),
  });
  if (designSystemStages.has(stage)) {
    entries.push({
      source: 'design-system/SKILL.md', limit: 2_000,
      select: (markdown) => selectSections(markdown, ['design', 'contracts'].includes(stage)
        ? ['Specify'] : ['Implement and check']),
    });
  }
  if (web) {
    if (!compact || ['prototype', 'frontend', 'integration', 'verify'].includes(stage)) {
      entries.push({ source: 'web-design-guidelines/SKILL.md', limit: 3_500, select: markdownBody });
    }
    if (reactReviewStages.has(stage) && (stage !== 'verify' || !run || run.protocolVersion >= 34)) {
      entries.push({ source: 'react-best-practices/SKILL.md', limit: 2_500, select: markdownBody });
    }
  }

  const references = await loadReferences(directory, entries);
  return references.map((reference) => ({
    skill: reference.source.split('/', 1)[0],
    ...reference,
  }));
}

export async function loadVerificationSkillReferences(stage, directory = skillLibrary) {
  const section = verificationSections[stage];
  if (!section) return [];
  return loadReferences(directory, [{
    source: 'flow-verification/SKILL.md', limit: 2_500,
    select: (markdown) => selectSections(markdown, [section]),
  }]);
}

// References are optional at every pass. Independent verification only receives the skills.
export async function optionalDesignGuidance(query, pass, { includeLibrary = true, surfaces = designSurfaces(query), selection, audiences } = {}) {
  const landing = surfaces.includes('landing');
  const building = pass === 'build';
  const reviewing = pass === 'verify';
  const motion = building ? ['Design', 'Find useful motion', 'Choreography', 'Web', 'Verification']
    : reviewing ? ['Verification'] : ['Choreography', 'Diagnose motion', 'Verification'];
  const skills = await loadReferences(skillLibrary, [
    { source: 'minimal-frontend/SKILL.md', limit: 4_000, select: building ? markdownBody : frontendChecklist },
    { source: 'motion-design/SKILL.md', limit: 3_800, select: markdown => selectSections(markdown, motion) },
    ...(landing ? [{ source: 'landing-page-design/SKILL.md', limit: 4_500, select: markdown =>
      selectSections(markdown, building ? ['Strategy', 'Page structure'] : ['Acceptance']) }] : []),
  ]);
  if (reviewing) return { skills };
  if (!includeLibrary || declinesLibrary(query)) {
    return { skills, benchmarks: [], patterns: [], methods: [], styleIds: [], images: [] };
  }
  const { matchedBenchmarks, methods } = await lookupDesignReferences({ query, surfaces, selection, audiences, limit: 3, includeDirectories: false });
  const patterns = selection?.mode === 'only' ? [] : suggestedMotionPatterns(query, surfaces).patterns
    .map(({ id, surfaces, trigger, implementation, static: reducedMotion, avoidWhen }) =>
      ({ id, surfaces, trigger, implementation, reducedMotion, avoidWhen }));
  if (!building) return { skills, benchmarks: matchedBenchmarks.map(benchmarkNotes), patterns, methods, styleIds: [], images: [] };
  const samples = await libraryPreviews(matchedBenchmarks, methods);
  const { images, notes } = referenceAttachments(selectPreviews(samples, 2));
  const styles = notes.filter(row => !row.caseId);
  return {
    skills, patterns, images,
    benchmarks: notes.filter(row => row.caseId),
    methods: methods.map(item => styles.find(row => row.id === item.id) ?? item),
    styleIds: styles.map(row => row.id),
    ...(images.length && { instructions: 'Image numbers start at 1. Each detailImage shows the same case below the fold. Study the indicated region and heed avoidWhen. Style cards illustrate a treatment only. Never copy branding, content or assets.' }),
  };
}

function benchmarkNotes({ title, caseId, task, surface, compositionNotes, visualCraftNotes, motionNotes, avoidWhen, reviewCheck, matchedOn }) {
  const matches = matchedOn.filter(term => /^(task|domain):/.test(term)).map(term => term.split(':')[1]);
  const region = surface === 'landing' ? 'Opening claim, product demonstration and action' : 'Primary task area and controls';
  return { title, caseId, task, surface, compositionNotes, visualCraftNotes, motionNotes, avoidWhen, reviewCheck,
    target: { region, matches } };
}

// Resolve previews from reviewed catalog records only. Search text never becomes a path.
async function previewFile(root, directory, id) {
  if (!/^[a-z0-9-]+$/.test(id)) return;
  return regularLibraryFile(root, directory + '/' + id + '.webp').catch(() => undefined);
}

async function caseImages(root, { caseId, surface, captureKind }, scratch) {
  if (!['product', 'landing'].includes(surface)) return {};
  const source = await previewFile(root, 'case-images/' + surface, caseId);
  return casePreview(source, captureKind, scratch);
}

async function libraryPreviews(benchmarks, methods, scratch) {
  const root = await realpath(library);
  return {
    cases: await Promise.all(benchmarks.map(async item => ({
      ...benchmarkNotes(item), ...await caseImages(root, item, scratch),
    }))),
    methods: await Promise.all(methods.map(async item => ({
      ...item, preview: await previewFile(root, 'style-library/images', item.id),
    }))),
  };
}

// Give each surface a real example before spending a slot on a requested
// treatment or a second view. Inferred style cards are a fallback only.
export function selectPreviews({ cases, methods }, limit) {
  const tasks = cases.filter(row => row.preview);
  const primary = tasks.filter((row, i) => tasks.findIndex(other => other.surface === row.surface) === i);
  const styles = methods.filter(row => row.preview && row.kind === 'ui' && (!tasks.length || row.requested));
  const choices = [...primary, ...styles];
  const detail = choices.length < limit ? primary[0]?.detail : undefined;
  choices.push(...tasks.filter(row => !primary.includes(row)));
  return choices.slice(0, limit - (detail ? 1 : 0)).map((row, i) => ({
    ...row, detail: i === 0 ? detail : undefined,
  }));
}

// Build the one-based caption numbers from the exact file order sent to the model.
export function referenceAttachments(references, offset = 0) {
  const images = [];
  const notes = references.map(({ preview, detail, ...fields }) => {
    const image = offset + images.push(preview);
    return { ...fields, image, ...(detail && { detailImage: offset + images.push(detail) }) };
  });
  return { images, notes };
}

async function queryGuide(topic, selection, staticOnly) {
  // A guide can mention several methods. Under a restricted policy only
  // return an individually authorized style with its own typography.
  const broad = !staticOnly && selection?.mode !== 'only' && !selection?.excluded?.length;
  if (topic === 'overview') return { guides: broad ? await loadDesignReferences() : [] };
  if (topic === 'motion') return { guides: broad ? await loadMotionStyleMatrix() : [] };
  if (Object.hasOwn(visualPromptModules, topic)) {
    return { guides: broad ? [(await loadVisualReferencePrompts([topic]))[topic]] : [] };
  }
  if (!/^[a-z][a-z0-9-]{0,79}$/.test(topic)) throw new Error('Expected a guide topic or a style ID.');
  const { context } = await loadSelectedDesignReferences({ meta: { styleId: topic } }, [], { selection });
  const method = context.style ?? (!staticOnly && context.motion);
  if (!method) return { guides: [] };
  return { guides: [await loadStyleLibraryCatalog(library, [method.id])], method, typefaces: context.typefaces };
}

export async function queryDesignLibrary(args, { selection, staticOnly } = {}, scratch) {
  const [surface, terms] = args;
  if (surface === 'guide' && args.length === 2 && typeof terms === 'string') {
    return queryGuide(terms, selection, staticOnly);
  }
  if (args.length !== 2 || !['product', 'landing', 'any'].includes(surface) || !terms?.trim() || terms.length > 500) {
    throw new Error('Expected product, landing or any followed by a quoted query (1–500 characters).');
  }
  const surfaces = surface === 'any' ? ['product', 'landing'] : [surface];
  const query = staticOnly ? 'static only. ' + terms : terms;
  const { matchedBenchmarks, methods } = await lookupDesignReferences({
    query, surfaces, selection, limit: 3, includeDirectories: false, explore: true,
  });
  return libraryPreviews(matchedBenchmarks, methods, scratch);
}
