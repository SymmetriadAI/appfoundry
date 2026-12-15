import { assert, describes, isRecord, isSlug } from './stage-files.mjs';

export const usesWebDesignContract = run => run?.protocolVersion >= 8 && run.platforms.includes('web');
export const coreColors = ['background', 'surface', 'surfaceSubtle', 'text', 'textMuted', 'border', 'borderControl', 'accent', 'onAccent', 'focus'];
const states = ['success', 'warning', 'danger'];
export const visualPageFields = ['layoutArchetype', 'primaryFocalPoint', 'primaryAction', 'hierarchy', 'transitions', 'sectionChoreography'];
export const visualMedia = ['product-ui-stage', 'bespoke-imagery', 'hybrid'];
const typeRoles = ['caption', 'body', 'section', 'heading'];
const hex = /^#[\da-f]{6}$/i;

export function contrastRatio(first, second) {
  const luminance = value => {
    const channels = value.slice(1).match(/../g).map(pair => {
      const channel = Number.parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// A saved project can outlive individual catalog entries or name its own treatments.
function distinctIds(values) {
  return Array.isArray(values) && values.every(isSlug) && new Set(values).size === values.length;
}

function validEasing(value) {
  if (['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'].includes(value)) return true;
  const match = typeof value === 'string' && /^cubic-bezier\(\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*\)$/.exec(value);
  if (!match) return false;
  const [x1, y1, x2, y2] = match.slice(1).map(Number);
  return [x1, x2].every(n => n >= 0 && n <= 1) && [y1, y2].every(n => n >= -1 && n <= 2);
}

export function validateColorPairs(color) {
  const pairs = [
    ['text', 'background', 4.5], ['text', 'surface', 4.5], ['text', 'surfaceSubtle', 4.5],
    ['textMuted', 'surface', 4.5], ['onAccent', 'accent', 4.5],
    ['borderControl', 'surface', 3], ...['background', 'surface', 'surfaceSubtle'].map(name => ['focus', name, 3]),
    ...states.map(state => [state + 'Text', state + 'Bg', 4.5]),
  ];
  // A translucent background depends on its real backdrop. Leave those pairs
  // to the rendered contrast audit. A foreground over a solid fill is known.
  for (const [foreground, background, minimum] of pairs) {
    const fg = color[foreground], bg = color[background];
    if (typeof fg !== 'string' || typeof bg !== 'string' ||
        !/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(fg) || !/^#[\da-f]{6}(?:ff)?$/i.test(bg)) continue;
    const alpha = fg.length === 9 ? Number.parseInt(fg.slice(7), 16) / 255 : 1;
    const ink = '#' + [1, 3, 5].map(i => {
      const channel = value => Number.parseInt(value.slice(i, i + 2), 16);
      return Math.round(channel(fg) * alpha + channel(bg) * (1 - alpha)).toString(16).padStart(2, '0');
    }).join('');
    const ratio = contrastRatio(ink, bg.slice(0, 7));
    assert(ratio >= minimum, 'color.' + foreground + ' vs color.' + background + ' is ' + ratio.toFixed(2) + ':1; requires ' + minimum + ':1.');
  }
}

export function validateWebTokens(tokens) {
  const { meta, color, typography, motion } = tokens;
  assert(isRecord(meta) && ['light', 'dark', 'adaptive'].includes(meta.theme)
    && ['compact', 'comfortable', 'spacious'].includes(meta.density), 'Define meta.theme and meta.density.');
  for (const key of ['styleId', 'motionStyleId']) {
    assert(meta[key] === undefined || isSlug(meta[key]), `meta.${key} must be a lowercase kebab-case ID if present.`);
  }
  assert(meta.referenceIds === undefined || distinctIds(meta.referenceIds),
    'meta.referenceIds must contain distinct lowercase kebab-case IDs.');
  assert(meta.visualMedium === undefined || visualMedia.includes(meta.visualMedium),
    'meta.visualMedium must be "product-ui-stage", "bespoke-imagery" or "hybrid".');
  const palette = [...coreColors, ...states.flatMap(state => [state + 'Text', state + 'Bg'])];
  for (const key of palette) assert(typeof color[key] === 'string' && hex.test(color[key]), `color.${key} must be opaque #RRGGBB.`);
  validateColorPairs(color);
  const { sizes, lineHeights, measure, locales } = typography;
  const px = value => typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?px$/.test(value) ? Number.parseFloat(value) : NaN;
  assert(typeRoles.every(role => {
    const size = px(sizes[role]);
    return Number.isFinite(size) && size >= (role === 'caption' ? 12 : 14);
  }),
    'typography.sizes must define caption (≥12px), body, section and heading (each ≥14px).');
  assert(isRecord(lineHeights) && lineHeights.body >= 1.5
    && typeRoles.every(role => Number.isFinite(lineHeights[role]) && lineHeights[role] > 0),
    'typography.lineHeights must define positive unitless caption/body/section/heading with body ≥1.5.');
  if (measure !== undefined) {
    const length = typeof measure === 'string' && /^\d+(?:\.\d+)?ch$/.test(measure) && Number.parseFloat(measure);
    assert(Number.isFinite(length) && length > 0,
      'typography.measure must be a positive length in ch.');
  }
  if (locales !== undefined) {
    assert(isRecord(locales), 'typography.locales must be an object.');
    for (const [locale, value] of Object.entries(locales)) {
      assert(['zh', 'en'].includes(locale) && isRecord(value)
        && (value.family === undefined || describes(value.family))
        && (value.bodyLineHeight === undefined || (Number.isFinite(value.bodyLineHeight)
          && value.bodyLineHeight >= (locale === 'zh' ? 1.55 : 1.5))),
      `Invalid typography.locales.${locale}.`);
    }
  }
  if (motion === undefined) return;
  assert(isRecord(motion) && motion.reducedMotion === 'static', 'motion requires reducedMotion:"static".');
  assert(motion.patterns === undefined || distinctIds(motion.patterns),
    'motion.patterns must contain distinct lowercase kebab-case IDs.');
  if (motion.duration === undefined && motion.easing === undefined && !motion.patterns?.length) return;
  assert(isRecord(motion.duration) && isRecord(motion.easing), 'Animated interfaces require motion.duration and motion.easing.');
  const { fast, normal, panel, narrative = 0 } = motion.duration;
  assert([fast, normal, panel, narrative].every(value => Number.isSafeInteger(value) && value >= 0),
    'motion.duration must define fast, normal, panel and optional narrative in nonnegative integer milliseconds.');
  assert(['standard', 'enter', 'exit'].every(role => validEasing(motion.easing[role])),
    'motion.easing needs valid standard, enter and exit curves.');
}

export function validatePageDesign(page, pages, run = {}) {
  const label = `Page ${page.id}`;
  assert(page.primaryAction === null || describes(page.primaryAction), `${label} needs primaryAction or null.`);
  const { layoutArchetype, primaryFocalPoint, hierarchy, transitions = [], sectionChoreography = [] } = page;
  assert(layoutArchetype === undefined || isSlug(layoutArchetype), `${label} has an invalid layoutArchetype.`);
  assert(primaryFocalPoint === undefined || describes(primaryFocalPoint), `${label} has an invalid primaryFocalPoint.`);
  if (hierarchy !== undefined) {
    assert(isRecord(hierarchy) && ['p0', 'p1', 'p2'].every(key => Array.isArray(hierarchy[key]) && hierarchy[key].every(describes))
      && hierarchy.p0.length, `${label} needs hierarchy.p0/p1/p2 and a nonempty p0.`);
    const priorities = [...hierarchy.p0, ...hierarchy.p1, ...hierarchy.p2].map(value => value.trim());
    assert(new Set(priorities).size === priorities.length, `${label} assigns an item to multiple hierarchy slots.`);
  }
  assert(Array.isArray(transitions), `${label} transitions must be an array.`);
  const destinations = new Set();
  const isSameOriginPath = value => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
    && !/\s|[\p{Cc}\\]/u.test(value) && !value.split('/').includes('..') && value !== page.route;
  // Product v13 has action IDs and in-place changes. validateExperience
  // checks the richer contract including local and repeated destinations.
  for (const entry of run.protocolVersion >= 13 && page.surface === 'product' ? [] : transitions) {
    const none = entry?.pattern === 'none';
    const validTarget = entry?.to === undefined
      ? none && transitions.length === 1
      : pages.some(other => other.platform === page.platform && other.id === entry.to && other.id !== page.id)
        || (entry.pattern === 'cross-document' && isSameOriginPath(entry.to));
    assert(isRecord(entry) && (none ? describes(entry.reason) : isSlug(entry.pattern))
      && validTarget && !destinations.has(entry.to), `${label} has an invalid or duplicate route transition.`);
    destinations.add(entry.to);
  }
  assert(Array.isArray(sectionChoreography), `${label} sectionChoreography must be an array.`);
  const sections = new Set();
  for (const entry of sectionChoreography) {
    assert(isRecord(entry) && isSlug(entry.section) && !sections.has(entry.section)
      && (entry.pattern === 'none' ? describes(entry.reason) : isSlug(entry.pattern)),
    `${label} has invalid or duplicate section choreography.`);
    sections.add(entry.section);
  }
}

// Visual choices are advisory. Product and interface contracts still apply.
export const relaxedStageRequirements = {
  design: 'Write concise .appfoundry/DESIGN.md and .appfoundry/DESIGN-GUIDELINES.md for the real content, accessibility and responsive states. Write .appfoundry/design-tokens.json as {version:1,color:{background,text,accent},typography:{family,sizes},spacing} with hex colors, a font stack and nonempty size and spacing maps. Include onAccent for text over accent and focus for keyboard outlines where used. Use semantic roles in typography.lineHeights (unitless), typography.weights and radius as needed. Numeric spacing, size and radius values use px. No style IDs, layout or timing recipes required. No application code changes.',
  screens: 'Include primaryAction (real label or null) for each page. Describe how each task is completed and how users recover from errors. Choose hierarchy and transitions to suit the task.',
  prototype: 'Link <link rel="stylesheet" href="_tokens.css">. Render one visible H1, one visible data-primary-action control if primaryAction is set, and complete zh and en versions with lang on bilingualPrototypePageIds. Use <id>.html and <id>.en.html. Use real content, test long copy, contrast, focus and reduced motion. No scripts.',
  contracts: 'Declare architecture.json uiSurfaces:[{platform,surface,entryFile}] with distinct entry files. Component library and CSS tokenSource are optional. For every landing page add one Web UI acceptance case with landing:{pageId,signedOut,primaryAction,widths:[390,768,1440],normalMotion,reducedMotion}. State observable outcomes. Use primaryAction:{label,expected} with the exact pages.json label, or null when absent.',
  frontend: 'Reuse useful components without imposing a kit. Preserve agreed interactions, approved artwork and accessibility. Match the reviewed direction using the actual content.',
  integration: 'Test real actions, keyboard, normal and reduced motion and responsive behavior. Declare visualSnapshots:[{pageId,viewport,locale,path,fullPage}] in Web E2E checks. Capture fresh PNGs of the built entry for each representative surface and zh/en locale at desktop 1440×900 and narrow 390×844. For landing also capture tablet 768×1024 and use fullPage:true for all six shots. Use unique test-results/appfoundry/<slug>.png paths, animations disabled, synthetic data. Ignore test-results/.',
};
