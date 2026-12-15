// Translate the approved roles to the exact same custom properties for the
// prototype and shipping app. A design document supplies data, never CSS rules.
const kebab = key => key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const stack = /^(?:"[^"\r\n]+"|'[^'\r\n]+'|[\p{L}\p{N}_ -]+)(?:\s*,\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|[\p{L}\p{N}_ -]+))*$/u;

function scalar(value, unit, family) {
  if (Number.isFinite(value)) return family ? undefined : value + unit;
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (!text || text.length > 2048 || /[;{}<>@!\\\p{Cc}]|\/\*|\*\//u.test(text)) return;
  if (family) return stack.test(text) ? text : undefined;
  if (!/^[\w +%.,#()*/-]+$/.test(text)) return;
  // Whitelist CSS functions used by tokens. Do not admit URLs, arbitrary
  // resource references or syntax that can consume a following declaration.
  let depth = 0;
  for (const match of text.matchAll(/([\w-]*)\(|\)/g)) {
    if (match[0] === ')') {
      if (--depth < 0) return;
    } else {
      if (!/^(?:calc|clamp|min|max|var|rgb|rgba|hsl|hsla|oklch|oklab|color-mix|cubic-bezier|steps|linear)$/i.test(match[1])) return;
      depth++;
    }
  }
  if (!depth) return text + (number.test(text) ? unit : '');
}

export function designVariables(tokens) {
  const { typography: type, motion } = tokens;
  const variables = new Map();
  function add(prefix, key, value, unit = '') {
    if (!/^[\w-]+$/.test(key)) return;
    const css = scalar(value, unit, prefix === 'font');
    if (css !== undefined) variables.set('--' + prefix + '-' + kebab(key), css);
  }
  function group(prefix, values, unit) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return;
    for (const [key, value] of Object.entries(values)) add(prefix, key, value, unit);
  }
  group('color', tokens.color);
  group('type', type.sizes, 'px');
  group('space', tokens.spacing, 'px');
  group('radius', tokens.radius ?? tokens.radii, 'px');
  group('weight', type.weights);
  group('leading', type.lineHeights);
  group('tracking', type.letterSpacing, 'px');
  group('motion', motion?.duration, 'ms');
  group('ease', motion?.easing);
  group('layout', tokens.layout, 'px');
  group('breakpoint', tokens.layout?.breakpoints, 'px');
  group('density', tokens.density, 'px');
  add('type', 'measure', type.measure, 'ch');
  add('font', 'family', type.family);
  add('font', 'body', type.family);
  for (const [key, value] of Object.entries(type)) {
    if (key.endsWith('Family')) add('font', key.slice(0, -6), value);
  }
  group('font', type.families);
  for (const [role, family] of Object.entries(type.landing ?? {})) add('font', 'landing-' + role, family);
  for (const [locale, settings] of Object.entries(type.locales ?? {})) {
    add('font', locale, settings?.family);
    add('leading', locale + '-body', settings?.bodyLineHeight);
  }
  return [...variables].map(([name, value]) => name + ':' + value + ';');
}
