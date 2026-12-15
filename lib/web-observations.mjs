// Copied with the frozen worker. Read the live UI, never application state.
// Captured values exist only in a single replay and never enter its receipt.
const timeout = 5000;
const symbols = { CNY: ['CNY', '¥', '￥'], USD: ['USD', '$'], EUR: ['EUR', '€'] };

export function minorUnits(text, currency) {
  const match = /^(-?)(CNY|USD|EUR|[¥￥$€])\s*(0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match || !symbols[currency]?.includes(match[2])) return;
  const value = Number(match[1] + match[3].replaceAll(',', '') + (match[4] ?? '').padEnd(2, '0'));
  if (Number.isSafeInteger(value)) return value;
}

// A labelled amount can be printed inline or split into sibling elements.
// Require one visible label and a single price in its nearest containing
// row. Do not search a page for a substring or pick a convenient match.
function displayed(node, label) {
  const clean = value => value.trim().replace(/\s+/gu, ' ');
  const visible = element => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const children = new Map();
  const collect = element => {
    if (!visible(element) && element.ownerDocument.defaultView.getComputedStyle(element).display !== 'contents') return '';
    const parts = [];
    for (const part of element.childNodes) {
      if (part.nodeType === node.TEXT_NODE) parts.push(part.data);
      if (part.nodeType === node.ELEMENT_NODE) parts.push(collect(part));
    }
    const text = clean(parts.join(' '));
    children.set(element, text);
    return text;
  };
  const all = collect(node);
  if (!label) return all;
  const key = clean(label);
  const anchors = [];
  for (const [element, text] of children) {
    if (text !== key && !(text.startsWith(key) && /^\s*[:：]?\s*-?(?:CNY|USD|EUR|[¥￥$€])/.test(text.slice(key.length)))) continue;
    if (!anchors.some(child => element.contains(child))) anchors.push(element);
  }
  // Absence is different from an ambiguous or malformed row. A visible
  // label without a readable price, or an empty region, is inconclusive.
  if (!anchors.length && all && !all.includes(key)) return null;
  if (anchors.length !== 1) return;
  for (let row = anchors[0]; children.has(row); row = row.parentElement) {
    const text = children.get(row);
    if (text === key) continue;
    if (text.startsWith(key)) return text.slice(key.length).replace(/^\s*[:：]?\s*/, '');
    return;
  }
}

function failed(code) {
  const error = new Error('Web observation failed');
  error.observation = code;
  throw error;
}

// Require the visible caption to agree with the machine-readable day.
// A hidden duplicate, a different year or a timestamp cannot stand in for it.
function displayedDay(node, locale) {
  const days = [...(node.matches('time') ? [node] : []), ...node.querySelectorAll('time')]
    .filter(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getClientRects().length);
  if (days.length !== 1) return;
  const iso = days[0].dateTime;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
  const day = new Date(iso + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== iso) return;
  const caption = days[0].innerText.trim().replace(/\s+/gu, ' ');
  if (caption === iso) return iso;
  for (const options of [{ month: 'long' }, { month: 'short' }, { month: 'short', weekday: 'short' }]) {
    const text = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale,
      { ...options, day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(day);
    if (text.replace(/\s+/gu, ' ') === caption) return iso;
  }
}

export async function readValue(control, step, locale) {
  switch (step.read) {
    case 'itemCount': {
      const rows = control.getByRole('listitem');
      await rows.first().waitFor({ timeout }).catch(() => {});
      const visible = control.getByRole('listitem', { includeHidden: true }).filter({ visible: true });
      const size = await rows.count();
      if (!size || await rows.or(visible).count() !== size || !await rows.evaluateAll(nodes =>
        nodes.every(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          node.getClientRects().length))) return;
      return size;
    }
    case 'date': return control.evaluate(displayedDay, locale, { timeout });
    case 'checked': return control.isChecked({ timeout });
    case 'editable': return control.isEditable({ timeout });
    case 'value': {
      if (await control.evaluate(node => node.matches('input[type=password]'), undefined, { timeout })) {
        throw new Error('unsupported field');
      }
      const value = await control.inputValue({ timeout });
      return value.trim() ? value : undefined;
    }
    case 'text':
    case 'amount': {
      const text = await control.evaluate(displayed, step.label, { timeout });
      if (step.read === 'amount' && step.expect?.column && step.expected === null && text === null) return null;
      return step.read === 'amount' ? minorUnits(text ?? '', step.currency) : text || undefined;
    }
    default: throw new Error('unsupported reading');
  }
}

export async function observeWeb(control, step, captures, locale) {
  const value = await readValue(control, step, locale);
  if (value === undefined) failed('unreadable');
  if (step.action === 'capture') {
    captures.set(step.as, value);
    return;
  }
  const { sameAs, plus } = step.expect;
  let expected = sameAs ? captures.get(sameAs) : step.expected;
  if (plus) expected += captures.get(plus);
  const absent = step.read === 'amount' && expected === null && step.expect?.column && step.label;
  if (expected === undefined || (step.read === 'amount' && !absent && !Number.isSafeInteger(expected))) {
    throw new Error('invalid observation contract');
  }
  if (expected !== value) failed('mismatch');
}
