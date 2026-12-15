import { isDeepStrictEqual } from 'node:util';
import { assert } from './stage-files.mjs';
import { contentDigest } from './assurance.mjs';
import { minorUnits } from './web-observations.mjs';
import { sameLocator } from './web-assertions.mjs';

const key = (...parts) => 'measure-' + contentDigest(parts).slice(0, 14);
const controlsOf = page => [page.entry, ...(page.controls ?? [])].filter(Boolean);

// Only complete, singly attributed statements can create expected values.
// Product examples, adjacent clauses and implementation labels are not data.
function parse(text, labels) {
  const locale = /\p{Script=Han}/u.test(text) ? 'zh-CN' : 'en';
  if (labels.length === 1) {
    const initial = text.match(/^(?:the )?# textbox is initially (editable|read-only)\.?$/i)
      ?? text.match(/^#(?:输入框|文本框)(?:初始|默认)(?:为)?(可编辑|只读)。?$/);
    if (initial) return { locale, field: labels[0], value: /^(?:editable|可编辑)$/i.test(initial[1]) };
    if (/^(?:users can edit (?:the )?# textbox\.?|(?:用户)?可以编辑#(?:输入框|文本框)。?)$/i.test(text)) {
      return { question: 'web-edit-mode', field: labels[0] };
    }
  }
  if (labels.length !== 3 && labels.length !== 4) return;
  let line;
  if (labels.length === 4) {
    // Only an explicit same-amount clause justifies a second comparison.
    const clause = locale === 'en' ? / and shows # for the same amount\.?$/i : /，并显示等额的#明细。?$/;
    if (clause.test(text)) {
      text = text.replace(clause, '');
      line = labels[3];
    }
  }
  const en = text.match(/^checking (?:the )?# checkbox increases # in (?:the )?# region by (.+?)\.?$/i);
  const zh = text.match(/^勾选#复选框后，#区域中(?:的)?#增加(.+?)。?$/);
  if (!en && !zh) return;
  const amount = (en ?? zh)[1].trim();
  const currency = /^(CNY|USD|EUR)\s*/.exec(amount)?.[1];
  const value = currency && minorUnits(amount, currency);
  if (!(value > 0)) return { question: 'web-amount' };
  const label = labels[en ? 1 : 2];
  if (line && line.replace(/\s+/gu, ' ') === label.replace(/\s+/gu, ' ')) return { question: 'web-scope' };
  return { locale, choice: labels[0], label, scope: labels[en ? 2 : 1], value, currency, line };
}

function attachFact(rule, fact, value, source, currency) {
  const next = { source, value, ...(currency && { currency }) };
  const previous = rule.webFacts?.[fact];
  assert(!previous || isDeepStrictEqual(next, previous), rule.feature + ' conflicting Web fact ' + fact + ' at ' + source);
  (rule.webFacts ??= {})[fact] = next;
}

function matches(page, name, locale) {
  return controlsOf(page).filter(c => (c.names?.[locale] ?? c.name) === name);
}

function bindInitial({ page, id }, rule, { field, value, locale }, source, ask) {
  const found = matches(page, field, locale);
  const [target] = found;
  if (found.length !== 1 || target.role !== 'textbox' || (!target.key && target !== page.entry)) {
    return ask('web-scope');
  }
  const paths = (page.journeys ?? []).filter(path => path.locale === locale &&
    path.steps[0]?.feature === id && controlsOf(page).some(c => c.state === target.state &&
      (path.steps[0].control ? c.key === path.steps[0].control : c === page.entry)));
  if (!paths.length) return ask('web-initial');
  const fact = key(id, 'editable', field, target.state);
  attachFact(rule, fact, value, source);
  const assertion = { feature: id, action: 'assert', ...(target !== page.entry && { control: target.key }),
    read: 'editable', source, expect: { fact } };
  for (const path of paths) {
    const index = path.steps.findIndex(step => isDeepStrictEqual(step, assertion));
    if (index === -1) path.steps.unshift(assertion);
    else assert(path.steps.slice(0, index).every(step => ['observe', 'capture', 'assert', 'value'].includes(step.action)),
      id + ' check initial editability before the first action');
  }
}

function bindPrice({ page, id }, rule, item, source, derived, ask) {
  const { choice, scope, currency, value, label, locale } = item;
  const candidates = [[choice, 'checkbox'], [scope, 'region']].map(([name, role]) => {
    const found = matches(page, name, locale);
    if (!found.length && page.states.length === 1) return { name, role, state: page.states[0], key: key(id, name, role) };
    if (found.length === 1 && found[0].role === role && found[0].key) return found[0];
  });
  const [trigger, result] = candidates;
  if (!trigger || !result || trigger.state !== result.state) return ask('web-scope');
  const fact = key(id, choice, scope, label, locale);
  const pathId = 'price-' + fact;
  const price = { feature: id, control: result.key, read: 'amount', currency, label };
  const path = { id: pathId, locale, steps: [
    { ...price, action: 'capture', as: 'before' },
    { feature: id, control: trigger.key, action: 'check' },
    { ...price, action: 'assert', source, expect: { fact, plus: 'before' } },
    ...(item.line ? [{ ...price, label: item.line, action: 'assert', source, expect: { fact } }] : []),
  ] };
  const previous = page.journeys?.find(j => j.id === pathId);
  assert(!previous || (previous.locale === locale &&
    isDeepStrictEqual(previous.steps.slice(-path.steps.length), path.steps) &&
    previous.steps.slice(0, -path.steps.length).every(step => step.action === 'assert')),
  id + ' conflicting price path ' + pathId);
  attachFact(rule, fact, value, source, currency);
  if (previous) return;
  for (const control of candidates) {
    if (!controlsOf(page).includes(control)) {
      (page.controls ??= []).push(control);
      derived.push({ feature: id, source, control, journey: pathId });
    }
  }
  (page.journeys ??= []).push(path);
}

// Infer a return path only when both choices and the changing output are
// already bound. A bare "reveals" clause never authorizes an absence.
function returnPath({ id, page }, rule, lines, { quoted, unsafe, ask, derived }) {
  const controls = page.controls ?? [];
  if (controls.filter(c => c.role === 'radio').length < 2) return;
  const nameOf = m => (m[1] ?? m[2] ?? m[3]).trim();
  const candidates = [];
  const statements = lines.map(({ id, text }) => {
    const labels = [...text.matchAll(quoted)].map(nameOf);
    let next = 0;
    return { id, labels, plain: text.replace(quoted, () => labels[next++]).replace(/[.。]$/, '') };
  });
  for (const { id: source, text } of lines) {
    if (text.includes('#')) continue;
    const pattern = text.replace(quoted, '#');
    const en = /^# is initially selected, with (?:# available and )?# absent\.?$/i.test(pattern);
    const zh = /^初始选中#，(?:#可用，)?#不可见。?$/.test(pattern);
    if (!en && !zh) continue;
    const labels = [...text.matchAll(quoted)].map(nameOf);
    const initial = labels[0], output = labels.at(-1);
    const locale = en ? 'en' : 'zh-CN';
    if (labels.some(name => !name || unsafe.test(name))) continue;
    for (const { id: change, labels: names, plain } of statements) {
      if (names.length !== 1 && !(names.length === 3 && names[1] === output && names[2] === initial)) continue;
      const other = names[0];
      if (!other || unsafe.test(other) || new Set([initial, other, output]).size !== 3) continue;
      const expected = en ? 'Selecting ' + other + ' reveals ' + output + ', while returning to ' + initial + ' hides it'
        : '选择' + other + '后显示' + output + '，切回' + initial + '后隐藏它';
      if (plain === expected) candidates.push({ source, change, initial, output, locale, other });
    }
  }
  if (!candidates.length) return;
  if (candidates.length > 1) return ask('web-scope');
  const { source, change, initial, output, locale, other } = candidates[0];
  const name = control => control.names?.[locale] ?? control.name;
  const state = page.states[0];
  const radios = label => controls.filter(c => c.state === state && c.role === 'radio' && name(c) === label);
  const start = radios(initial), next = radios(other);
  const shown = controls.filter(c => name(c) === output);
  if ([start, next, shown].some(group => group.length !== 1 || !group[0].key) || shown[0].state === state) {
    return ask('web-scope');
  }
  const active = shown[0].state;
  const journey = 'restore-' + (id.length <= 72 ? id : key(id));
  if (page.interaction && !page.journeys?.some(path => path.id === journey)) return;
  const reverse = controls.filter(c => c.state === active && name(c) === initial);
  if (reverse.length > 1 || (reverse.length && (!reverse[0].key || !sameLocator(reverse[0], start[0], locale)))) {
    return ask('web-scope');
  }
  const back = reverse[0] ?? { ...start[0], key: key(id, initial, active), state: active };
  const fact = key(id, state, initial, locale);
  const interaction = { initial: state, transitions: [
    { from: state, event: 'reveal', to: active }, { from: active, event: 'restore', to: state },
  ] };
  const selected = () => ({ feature: id, control: start[0].key, action: 'assert', read: 'checked', source, expect: { fact } });
  const hidden = () => ({ feature: id, control: start[0].key, action: 'observe', absent: [shown[0].key] });
  const choose = (control, event) => ({ feature: id, control: control.key, action: 'check',
    transition: { model: 'page', from: control.state, event, source: change } });
  const path = { id: journey, locale, steps: [
    selected(), hidden(), choose(next[0], 'reveal'), { feature: id, control: shown[0].key, action: 'observe' },
    choose(back, 'restore'), hidden(), selected(),
  ] };
  const existing = page.journeys?.find(p => p.id === journey);
  assert(!existing || (isDeepStrictEqual(existing, path) && isDeepStrictEqual(page.interaction, interaction)),
    id + ' conflicting return path ' + journey);
  attachFact(rule, fact, true, source);
  if (existing) return;
  if (!reverse.length) page.controls.push(back);
  page.interaction = interaction;
  (page.journeys ??= []).push(path);
  derived.push({ feature: id, source: change, control: back, journey, absenceSource: source });
}

export function deriveMeasurements(feature, rule, lines, { quoted, unsafe, derived, ask }) {
  if (rule) returnPath(feature, rule, lines, { quoted, unsafe, ask, derived });
  const items = [];
  for (const { id: source, text } of lines) {
    if (text.includes('#')) continue;
    const labels = [...text.matchAll(quoted)].map(m => (m[1] ?? m[2] ?? m[3]).trim());
    if (!labels.length || labels.some(name => !name || unsafe.test(name))) continue;
    const parsed = parse(text.replace(quoted, '#'), labels);
    if (parsed) items.push({ ...parsed, source });
  }
  for (const item of items) {
    if (item.question === 'web-edit-mode' && items.some(other => !other.question && other.field === item.field)) continue;
    if (item.question === 'web-edit-mode' && feature.page.journeys?.some(path => {
      const initial = path.steps.slice(0, path.steps.findIndex(s => !['assert', 'observe', 'capture', 'value'].includes(s.action)));
      return initial.some(step => step.action === 'assert' && step.read === 'editable' && step.feature === feature.id &&
        matches(feature.page, item.field, path.locale).some(c => step.control ? c.key === step.control : c === feature.page.entry));
    })) continue;
    if (item.question) ask(item.question);
    else if (rule && item.choice) bindPrice(feature, rule, item, item.source, derived, ask);
  }
  if (rule) for (const item of items) {
    if (!item.question && item.field) bindInitial(feature, rule, item, item.source, ask);
  }
}
