import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assert } from './stage-files.mjs';

// A deliberately small language for *cross-page* recall. Its inputs are
// a reviewable save path and a signed clause. No examples, routes, labels
// or data are learned by inspecting the generated application.
export const recallGuide = 'For automatic cross-page recall checks, link this exact PRODUCT.md sentence to both Web features in one flow, using their real labels and destination feature title: Clicking "Save" adds a link "{Title} {Day|long}" to "Saved events" that restores these fields on "Event details". For a separate, linked calendar description use a link "{Title}" described by "{Day|long}" instead. Provide a full journey that fills the named inputs, clicks Save and observes Saved events. Give the destination fields the same labels. For coexistence, link the following separate sentence to the saving feature and provide exactly two journeys differing only in that input. In "Saved events", records that differ only in "Day" coexist. Use the record actions directly for more complex requirements.';

const en = /^Clicking "([^"]+)" adds a (link|button) "([^"]+)"(?: described by "([^"]+)")? to "([^"]+)" that restores these fields on "([^"]+)"\.?$/iu;
const zh = /^点击“([^”]+)”新增(链接|按钮)“([^”]+)”(?:并以“([^”]+)”为说明)?到“([^”]+)”，打开后在“([^”]+)”恢复这些字段。?$/u;
const field = /^\{([^{}|]+)(?:\|(iso|long|short|short-weekday))?\}$/u;
const unsafe = /password|passcode|secret|密码|口令|密钥|^(\?+|unknown|tbd|待定|未确定)$|[@<>{}$\\]|\d{7,}/i;
const inputs = ['textbox', 'combobox', 'searchbox', 'spinbutton'];
const outputs = ['status', 'heading', 'cell', 'rowheader'];
const collections = ['region', 'group', 'complementary', 'dialog'];
const generated = /^restore-prd-\d+-[a-f0-9]{16}$/;

function parse(text) {
  const match = en.exec(text) ?? zh.exec(text);
  if (!match) return;
  const [, save, token, template, description, collection, destination] = match;
  const locale = ['链接', '按钮'].includes(token) ? 'zh-CN' : 'en';
  const role = /^(?:link|链接)$/i.test(token) ? 'link' : 'button';
  const parts = template.split(/(\{[^{}]*\})/u).filter(Boolean).map(part => {
    const slot = field.exec(part);
    return slot ? { label: slot[1], format: slot[2] } : part;
  });
  const date = description && field.exec(description);
  if (date?.[2]) parts.push({ label: date[1], format: date[2], description: true });
  const keys = parts.filter(p => typeof p !== 'string');
  const labels = [save, collection, destination, ...keys.map(k => k.label)];
  const valid = (!description || date?.[2]) && keys.length > 0 && keys.length <= 8 && keys.filter(k => k.format).length <= 1 &&
    new Set(keys.map(k => k.label)).size === keys.length &&
    labels.every(s => s.trim() && s === s.trim() && s.length <= 160 && !unsafe.test(s)) &&
    parts.every(p => typeof p !== 'string' || p.length <= 80 && !unsafe.test(p));
  return { locale, role, save, collection, destination, parts, valid };
}

function findControl(page, name, locale, roles) {
  const matches = [page.entry, ...(page.controls ?? [])].filter(c => c && (c.names?.[locale] ?? c.name) === name);
  const [c] = matches;
  if (matches.length === 1 && roles.includes(c.role) && !c.transfer &&
      (c === page.entry || c.key)) return c;
}

const ref = (page, c) => c === page.entry ? {} : { control: c.key };
const matches = (page, c, step) => c && (step.control === undefined ? c === page.entry : step.control === c.key);

function coexistence(line) {
  const match = /^In "([^"]+)", records that differ only in "([^"]+)" coexist\.?$/iu.exec(line.text) ??
    /^“([^”]+)”中只有“([^”]+)”不同的记录可以并存。?$/u.exec(line.text);
  return match && { line, collection: match[1], label: match[2], locale: line.text.startsWith('“') ? 'zh-CN' : 'en' };
}

// The two reviewed examples must be identical except for one literal
// input or calendar offset. In particular keep the time zone, operations,
// and control chain fixed. Never invent a second example from the first.
function singleChange(first, second, capture) {
  const index = first.steps.findIndex(s => s.control === capture.control);
  const copy = structuredClone(second.steps);
  const a = first.steps[index], b = copy[index];
  if (!a || !b || a.action !== b.action) return false;
  if (a.action === 'selectDate') {
    if (a.date.daysFromToday === b.date.daysFromToday) return false;
    b.date.daysFromToday = a.date.daysFromToday;
  } else {
    if (a.value.trim() === b.value.trim()) return false;
    b.value = a.value;
  }
  return isDeepStrictEqual(first.steps, copy);
}

function compile(owner, destination, clause, line, policy) {
  const { page, id: feature } = owner;
  const { locale, role, parts } = clause;
  const source = line.id;
  if (!clause.valid || !destination?.page || destination.page.id === page.id ||
      destination.page.route === page.route) return;
  const save = findControl(page, clause.save, locale, ['button']);
  const region = findControl(page, clause.collection, locale, collections);
  const paths = page.journeys?.filter(({ steps, records, preview, locale: language }) =>
    !preview && !records && locale === language && steps.length >= 3 &&
    steps.every(s => s.feature === feature) && steps.at(-1).action === 'observe' &&
    matches(page, region, steps.at(-1)) && steps.at(-2).action === 'click' &&
    matches(page, save, steps.at(-2)) && steps.slice(0, -2).every(s => ['fill', 'selectDate'].includes(s.action)));
  if (paths?.length !== (policy ? 2 : 1)) return;
  const [path, second] = paths;
  const writes = path.steps.slice(0, -2);
  const name = [], captures = [], assertions = [], states = new Set();
  let dateDescription;
  for (const part of parts) {
    if (typeof part === 'string') {
      name.push(part);
      continue;
    }
    const { label, format } = part;
    const before = findControl(page, label, locale, format ? ['button'] : inputs);
    const after = findControl(destination.page, label, locale, format ? outputs : [...inputs, ...outputs]);
    if (!before || !after || before.state !== save.state ||
        writes.filter(s => matches(page, before, s) && s.action === (format ? 'selectDate' : 'fill')).length !== 1) return;
    states.add(after.state);
    const as = 'field-' + (captures.length + 1);
    if (part.description) dateDescription = { capture: as, format };
    else name.push({ capture: as, ...(format && { format }) });
    captures.push({ feature, ...ref(page, before), action: 'capture', as, read: format ? 'date' : 'value' });
    assertions.push({ feature: destination.id, ...ref(destination.page, after), action: 'assert', source,
      read: format ? 'date' : inputs.includes(after.role) ? 'value' : 'text', expect: { sameAs: as } });
  }
  if (writes.length !== captures.length || states.size !== 1) return;
  const at = { feature, ...ref(page, region), source };
  const signature = [feature, destination.id, path.id, line.text];
  if (policy) signature.push(second.id, policy.line.text);
  const suffix = createHash('sha256').update(JSON.stringify(signature)).digest('hex').slice(0, 16);
  const id = 'restore-' + source + '-' + suffix;
  const records = [{ id: 'saved', role, name, ...(dateDescription && { dateDescription }) }];
  const perform = (p, keys) => [...structuredClone(p.steps.slice(0, -2)), ...keys, ...structuredClone(p.steps.slice(-2))];
  const steps = [...perform(path, captures), { ...at, action: 'records', items: ['saved'], match: 'contains' }];
  if (policy) {
    const index = parts.filter(p => typeof p !== 'string').findIndex(p => p.label === policy.label);
    const slot = captures[index];
    if (!slot || save.state !== region.state || !singleChange(path, second, slot)) return;
    const other = key => 'other-' + key;
    const paired = p => p.capture ? { ...p, capture: other(p.capture) } : p;
    records.push({ id: 'second', role, name: name.map(paired),
      ...(dateDescription && { dateDescription: paired(dateDescription) }) });
    const keys = captures.map(c => ({ ...c, as: other(c.as) }));
    steps.push(...perform(second, keys), { ...at, action: 'records', source: policy.line.id,
      items: ['saved', 'second'], match: 'contains', differBy: [slot.as, other(slot.as)] });
  }
  steps.push({ ...at, action: 'openRecord', record: 'saved' }, ...assertions);
  if (steps.length <= 40) return { id, locale, records, steps };
}

export function recordClauses(brief, run, sources, ambiguous = new Set()) {
  const result = new Map();
  if (!(run.protocolVersion >= 32) || !run.platforms.includes('web')) return result;
  const links = new Map(brief.assurance?.links?.map(l => [l.source, l.targets]));
  const flows = brief.flows.filter(f => f.platform === 'web' &&
    (run.mode !== 'incremental' || brief.changedFlowIds.includes(f.id)));
  const policies = sources.filter(line => line.kind === 'prd' && links.get(line.id)).map(coexistence).filter(Boolean);
  for (const line of sources) {
    if (line.kind !== 'prd') continue;
    const clause = parse(line.text);
    const targets = links.get(line.id);
    if (!clause || !targets) continue;
    const owners = flows.flatMap(f => (f.features ?? []).filter(o =>
      o.page && targets.includes(o.id) && o.title !== clause.destination).map(owner => ({ owner, flow: f })));
    assert(owners.length === 1, line.id + ' requires one linked source feature for saved records');
    const [{ owner, flow }] = owners;
    const choices = flow.features.filter(f => f.title === clause.destination);
    const [destination] = choices;
    const linked = choices.length === 1 && targets.includes(destination.id) &&
      targets.every(t => [owner.id, destination.id].includes(t.split('.')[0]));
    const matches = policies.filter(p => p.collection === clause.collection && p.locale === clause.locale &&
      links.get(p.line.id).includes(owner.id));
    const [policy] = matches;
    const unique = !policy || matches.length === 1 && links.get(policy.line.id).every(t => t.split('.')[0] === owner.id);
    const path = linked && unique && !ambiguous.has(owner.id) && !ambiguous.has(destination.id) &&
      compile(owner, destination, clause, line, policy);
    if (!result.has(owner.id)) result.set(owner.id, []);
    result.get(owner.id).push({ line, path, policy, arrival: linked && destination.id, dated: clause.parts.some(p => p.format) });
  }
  return result;
}

export function deriveRecordPaths(feature, requests, { paths, derived, audit, ask, reviews }) {
  for (const { line, path, policy } of requests) {
    const source = line.id;
    const existing = path && feature.page.journeys.find(p => p.id === path.id);
    if (existing && isDeepStrictEqual(existing, path)) continue;
    if (path && !existing && !audit && feature.page.journeys.length < 16) {
      feature.page.journeys.push(path);
      paths.push(path);
      derived.push({ feature: feature.id, source, journey: path.id, action: 'openRecord' });
      continue;
    }
    const key = 'web-record-recall';
    const question = policy ? '请确认两个只差一项的保存示例。两条记录都保留时，打开先保存的那条应看到什么？' :
      '用户点击哪个按钮保存记录？请确认列表名称、识别字段，以及打开后显示原值的页面和对应字段。';
    reviews.push({ feature: feature.id, source: policy?.line.id ?? source, key, question });
    if (!audit) ask(key, question);
  }
}

// Rebuild from the current PRD even when a caller skips the derivation API.
// A renamed template or a removed clause cannot leave a trusted old path.
export function verifyRecordPaths(brief, run, sources) {
  if (!(run.protocolVersion >= 32) || !run.platforms.includes('web')) return;
  const clauses = recordClauses(brief, run, sources);
  for (const flow of brief.flows) {
    if (flow.platform !== 'web' || run.mode === 'incremental' && !brief.changedFlowIds.includes(flow.id)) continue;
    for (const feature of flow.features ?? []) {
      const expected = clauses.get(feature.id) ?? [];
      const actual = feature.page?.journeys?.filter(p => generated.test(p.id)) ?? [];
      assert(expected.length === actual.length && expected.every(({ path }) => path &&
        actual.some(p => isDeepStrictEqual(p, path))), feature.id + ' derive and review the saved record path from PRODUCT.md');
    }
  }
}
