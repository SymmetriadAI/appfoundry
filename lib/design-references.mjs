import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const library = fileURLToPath(new URL('../docs/design-guidelines/', import.meta.url));
const skillLibrary = fileURLToPath(new URL('../skills/', import.meta.url));
const sources = [
  { source: 'style-selection.md', limit: 4_000 },
  { source: 'INDEX.md', limit: 3_500 },
];

const visualPromptDirectory = 'visual-reference-prompts/prompts';
const visualPromptModules = {
  foundation: { source: `${visualPromptDirectory}/00_global_design_foundation.txt`, limit: 3_800 },
  tobProduct: { source: `${visualPromptDirectory}/01_tob_application_ui.txt`, limit: 5_200 },
  tocProduct: { source: `${visualPromptDirectory}/02_toc_consumer_product_ui.txt`, limit: 6_100 },
  tobLanding: { source: `${visualPromptDirectory}/03_tob_landing_page.txt`, limit: 4_300 },
  tocLanding: { source: `${visualPromptDirectory}/04_toc_landing_page.txt`, limit: 4_700 },
  frontend: { source: `${visualPromptDirectory}/05_frontend_implementation.txt`, limit: 3_100 },
};

const landingSections = { design: 'Strategy', screens: 'Page structure', contracts: 'Acceptance' };
const uiSkillStages = new Set(['design', 'screens', 'prototype', 'contracts', 'frontend', 'integration', 'verify', 'debug']);
const motionBuildStages = new Set(['frontend', 'debug']);
const designSystemStages = new Set(['design', 'contracts', 'frontend', 'integration', 'verify', 'debug']);
const reactReviewStages = new Set(['frontend', 'integration', 'debug']);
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

async function loadReferences(directory, entries) {
  const root = await realpath(directory);
  return Promise.all(entries.map(async ({ source, limit, select }) => {
    const filename = join(root, source);
    const info = await lstat(filename);
    if (!info.isFile() || await realpath(filename) !== filename) {
      throw new Error(`Design reference must be a regular file in the library: ${source}`);
    }
    const markdown = await readFile(filename, 'utf8');
    const title = excerpt(markdown.match(/^#\s+(.+)$/m)?.[1] ?? source, 180);
    return { source, title, excerpt: excerpt(select ? select(markdown) : markdown, limit) };
  }));
}

const styleCatalogSource = 'style-library/catalog.json';
const styleCatalogLimit = 27_000;

function formatStyleLibraryCatalog(raw) {
  const items = JSON.parse(raw);
  if (!Array.isArray(items)) throw new Error('Style library catalog must be a JSON array.');
  const formatGroup = (kind) => items
    .filter((item) => item?.kind === kind)
    .map((item) => {
      const fit = Array.isArray(item.fit) ? item.fit.slice(0, 2).join('、') : '';
      const avoid = Array.isArray(item.avoid) ? item.avoid.slice(0, 1).join('、') : '';
      return `- ${item.id} (${item.name} / ${item.zh}, ${item.category}): ${item.summary}${fit ? ` 适用：${fit}` : ''}${avoid ? `；慎用：${avoid}` : ''}。`;
    });
  const ui = formatGroup('ui');
  const motion = formatGroup('motion');
  const font = ({ zh, en, weight, zhWeight = weight }) => `${zh} ${zhWeight} / ${en} ${weight}`;
  const typography = items.filter((item) => item.typography).map(({ id, kind, typography: type }) => {
    const purpose = kind === 'motion' ? 'Motion example' : 'App';
    const base = `${purpose} heading ${font(type.heading)}, body ${font(type.body)}`;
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
    ...typography,
  ].join('\n');
}

export function loadDesignReferences(directory = library) {
  return loadReferences(directory, sources);
}

export async function loadStyleLibraryCatalog(directory = library) {
  const [entry] = await loadReferences(directory, [{
    source: styleCatalogSource,
    limit: styleCatalogLimit,
    select: formatStyleLibraryCatalog,
  }]);
  return { ...entry, title: 'AppFoundry 设计库索引' };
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

export async function loadUiSkillReferences(stage, platforms, directory = skillLibrary) {
  if (!uiSkillStages.has(stage) || !platforms.length) return [];
  const web = platforms.includes('web');
  const motionSections = ['Design'];
  if (stage === 'design' || stage === 'screens') motionSections.push('Find useful motion');
  if (stage === 'prototype' || stage === 'frontend') motionSections.push('Choreography');
  if (stage === 'debug') motionSections.push('Diagnose motion');
  if (motionBuildStages.has(stage)) {
    if (web) motionSections.push('Web');
    if (platforms.includes('mobile')) motionSections.push('Expo and React Native');
  }
  if (stage === 'verify') motionSections.push('Verification');
  const entries = [
    { source: 'minimal-frontend/SKILL.md', limit: 3_200, select: markdownBody },
    { source: 'motion-design/SKILL.md', limit: 3_500, select: (markdown) => selectSections(markdown, motionSections) },
  ];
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
    entries.push({ source: 'web-design-guidelines/SKILL.md', limit: 3_500, select: markdownBody });
    if (reactReviewStages.has(stage)) {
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
