import englishSummaries from './summaries.en.json';
import catalog from '../../../docs/design-guidelines/style-library/catalog.json';
import typefaceCatalog from '../../../docs/design-guidelines/style-library/typefaces.json';

export const groups = [
  { id: 'functional', title: '功能与结构', kind: 'ui' },
  { id: 'surface', title: '材质与空间', kind: 'ui' },
  { id: 'expressive', title: '表现与品牌', kind: 'ui' },
  { id: 'interaction', title: '反馈与交互', kind: 'motion' },
  { id: 'ambient', title: '有机与氛围', kind: 'motion' },
  { id: 'storytelling', title: '编排与叙事', kind: 'motion' },
  { id: 'technical', title: '技术与表现', kind: 'motion' },
] as const;

type GroupId = (typeof groups)[number]['id'];
export type Category = GroupId | 'all';

const dimensionNames: Record<string, string> = {
  typography: '排版', composition: '构图', surface: '材质', color: '色彩',
  hierarchy: '信息层级', density: '信息密度', imagery: '图像', mood: '情绪',
  feedback: '交互反馈', timing: '时间编排', physics: '运动物理', trigger: '触发方式',
};

export function dimensionName(id: string, locale: 'zh-CN' | 'en') {
  return locale === 'zh-CN' && dimensionNames[id] ? dimensionNames[id] : id[0].toUpperCase() + id.slice(1);
}

export function dimensionText(style: Style) {
  return style.dimensions.flatMap(id => [id, dimensionNames[id]]).join(' ');
}

type Guideline = { title: string; text: string };
type Example = { title: string; url: string; observe: string; scope: string };
type Source = { title: string; url: string; note: string };
type Visual = {
  bg: string; surface: string; ink: string; muted: string; accent: string; secondary: string;
  motif: string; frames?: string[];
};

type Typeface = {
  url: string;
  fallbacks: string[];
  weights: number[];
  syntheticWeight?: boolean;
  zhName?: string;
  licenseUrl?: string;
  licenseNote?: string;
};
type FontPair = { zh: string; en: string; weight: string; zhWeight?: string };
type LandingTypography = { heading: FontPair; body: FontPair; hero?: FontPair };
export type Typography = {
  heading: FontPair;
  body: FontPair;
  utility?: FontPair & { label: string };
  landing?: LandingTypography;
  rules: string[];
};

export const typefaces: Record<string, Typeface> = typefaceCatalog;

export function fontRows(typography: Typography, surface: 'product' | 'landing') {
  if (surface === 'landing') {
    const landing = typography.landing;
    if (!landing) return [];
    const rows = landing.hero ? [{ ...landing.hero, label: '首屏标题 H1' }] : [];
    rows.push(
      { ...landing.heading, label: landing.hero ? '章节标题 H2' : '标题 H1 / H2' },
      { ...landing.body, label: '正文与操作' },
    );
    return rows;
  }
  const rows = [
    { ...typography.heading, label: '标题' },
    { ...typography.body, label: '正文与界面文字' },
  ];
  if (typography.utility) rows.push(typography.utility);
  return rows;
}

function allFontRows(typography: Typography) {
  return [...fontRows(typography, 'product'), ...fontRows(typography, 'landing')];
}

export function typographyText(typography: Typography) {
  const names = allFontRows(typography).flatMap(({ label, zh, en, weight, zhWeight }) =>
    [label, zh, typefaces[zh]?.zhName, en, weight, zhWeight]);
  return [...names, typography.landing ? 'Landing Page 落地页' : '', '字体回退与授权', ...typography.rules].join(' ');
}

export type Style = {
  id: string;
  number: number;
  kind: 'ui' | 'motion';
  category: GroupId;
  name: string;
  zh: string;
  summary: string;
  reviewCheck: { zh: string; en: string };
  aliases: string[];
  dimensions: string[];
  signals: string[];
  intent: string;
  fit: string[];
  avoid: string[];
  guidelines: Guideline[];
  typography: Typography;
  examples: Example[];
  sources: Source[];
  visual: Visual;
  role?: 'primary-style' | 'layout-pattern' | 'surface-modifier';
  recommendedMotion?: { product: string[]; landing: string[] };
  grammar?: { radiusScale: number[]; borderTreatment: string; shadowStrategy: string; typeScaleRatio: number; density: string };
};

export const styles = catalog as Style[];

const previews = import.meta.glob<string>('../../../docs/design-guidelines/style-library/images/*.webp', {
  eager: true, query: '?url', import: 'default',
});

export function preview(id: string) {
  return previews[`../../../docs/design-guidelines/style-library/images/${id}.webp`];
}

const summaries: Record<string, string> = englishSummaries;
export function englishSummary(style: Style) {
  return summaries[style.id] ?? style.summary;
}

function normalizeSearch(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[-_–—/]+/g, ' ').trim();
}

export function matches(query: string, content: string) {
  const haystack = normalizeSearch(content);
  return normalizeSearch(query).split(/\s+/).every(term => haystack.includes(term));
}

const searchable = new Map(styles.map(style => [style.id, [
  style.name, style.zh, style.summary, englishSummary(style), ...style.aliases, style.intent, ...style.fit, ...style.avoid,
  dimensionText(style), ...style.signals, ...Object.values(style.reviewCheck),
  groups.find(group => group.id === style.category)?.title,
  ...style.guidelines.flatMap(item => [item.title, item.text]),
  typographyText(style.typography),
  ...style.examples.flatMap(item => [item.title, item.observe, item.url]),
  ...style.sources.flatMap(item => [item.title, item.url, item.note]),
].join(' ')]));

const fontsByName = new Map(Object.entries(typefaces).flatMap(([family, { zhName }]) =>
  [family, zhName].filter((name): name is string => Boolean(name)).map(name => [normalizeSearch(name), family])));

export function searchStyles(query: string) {
  const family = fontsByName.get(normalizeSearch(query));
  return family
    ? styles.filter(style => allFontRows(style.typography).some(row => row.zh === family || row.en === family))
    : styles.filter(style => matches(query, searchable.get(style.id) ?? ''));
}

export function catalogHref(query = '', category: Category = 'all', style?: string, view: 'styles' | Style['kind'] = 'styles') {
  const params = new URLSearchParams({ view });
  if (style) params.set('style', style);
  if (query.trim()) params.set('q', query);
  if (category !== 'all') params.set('category', category);
  const search = params.toString();
  return `./design-library.html${search ? `?${search}` : ''}`;
}
