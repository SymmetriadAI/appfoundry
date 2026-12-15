import { deriveRecordPaths } from './record-markdown.mjs';
import { assert } from './stage-files.mjs';

// Interpret only affirmative, source-linked clauses. A history mention
// alone says nothing about ordering, account ownership or a record's key.
const history = /\b(?:search history|recent searches|saved (?:items?|events?|records?|search(?:es)?)|history (?:entries|entry|actions?|list))\b|搜索历史|历史记录|最近搜索|已保存的?(?:活动|记录|搜索)/i;
const recall = /\b(?:restores?|reopens?|reuses?|retrieves?|brings? back)\b|恢复|还原|重新打开|复用|回填/i;
const clear = /\b(?:clear(?:ing|s)?|delet(?:e|ing|es)|remov(?:e|ing|es))\b|清除|清空|删除|移除/i;
const reload = /\b(?:after|across|on) (?:reopening or )?(?:a |the |page )?(?:page )?reload(?:ing)?\b|\b(?:after|across) (?:a )?page refresh\b|刷新(?:页面)?后|重新加载(?:页面)?后/i;
const retention = /\b(?:remains?|stays?|still|keeps?|retains?|persists?|preserves?|survives?|restores?)\b|仍|保留|保持|恢复|不变/i;
const negative = /\b(?:never|cannot|without|not|might|may|could|if|unless)\b|不会|不要|不应|不能|禁止|无需|可能|如果|[?？]/i;
const collision = /\b(?:distinct (?:events|records|entries|items)|coexist|deduplicat\w*|overwrit\w*|replace\w* (?:a |the )?(?:previous|earlier|last)|(?:duplicate|same) (?:entry|name|title|route|date|record))\b|同名|同一(?:名称|线路|路线)|名称相同|覆盖(?:原|历史|旧)|去重|并存|不同记录/i;
const messages = {
  recall: '选择一条历史记录时，用户凭哪些字段认出它？打开后应在哪个页面看到哪些原值？',
  collision: '名称相同、日期不同的两条记录应同时保留还是覆盖？用户如何选中较早的那条？',
  clear: '清除操作针对哪位用户的哪些记录？操作后哪些记录应保留，清空时应显示什么？',
  reload: '刷新页面后哪些数据必须保留或保持为空？用户如何确认刷新前后的结果一致？',
};

function exactRequest(text) {
  const field = text.match(/^After (?:a )?(?:page )?reload, (?:the )?"([^"]+)" field (?:keeps|retains) its saved value\.?$/i) ??
    text.match(/^刷新(?:页面)?后[，,]?“([^”]+)”输入框(?:仍)?保留已保存的值。?$/u);
  if (field) return { name: field[1] };
  const empty = text.match(/^After (?:a )?(?:page )?reload, "([^"]+)" still shows "([^"]+)"\.?$/i) ??
    text.match(/^刷新(?:页面)?后[，,]?“([^”]+)”仍显示“([^”]+)”。?$/u);
  if (empty) return { name: empty[1], empty: empty[2] };
}

function canRepeat(page, feature, path, request) {
  const { steps, locale } = path;
  const length = steps.reduce((n, s) => n + 1 + (s.action === 'reload' ? s.repeat ?? 1 : 0), 0);
  if (path.preview || length > 38 || !steps.length) return false;
  const last = steps.at(-1);
  if (last.feature !== feature) return false;
  const controls = [page.entry, ...(page.controls ?? [])].filter(c => c &&
    (c.names?.[locale] ?? c.name) === request.name && (request.empty
      ? ['region', 'group', 'complementary', 'dialog'] : ['textbox', 'combobox', 'searchbox', 'spinbutton']).includes(c.role));
  if (controls.length !== 1 || (last.control ? controls[0].key !== last.control : controls[0] !== page.entry)) return false;
  if (request.empty) return last.action === 'records' && last.empty === request.empty &&
    last.match === 'exact' && !last.items.length;
  if (last.action !== 'value' && !(last.action === 'assert' && last.read === 'value' && last.expect.sameAs)) return false;
  const write = steps.findLastIndex(s => s.feature === feature && s.control === last.control && s.action === 'fill');
  if (write < 0) return false;
  const commit = steps.findIndex((s, i) => i > write && s.feature === feature && s.action === 'click');
  if (commit < 0) return false;
  if (last.action === 'value') return last.value === steps[write].value;
  return steps.slice(write + 1, commit).some(s => s.feature === feature && s.control === last.control &&
    s.action === 'capture' && s.read === 'value' && s.as === last.expect.sameAs);
}

// "Summary still shows Total" alone is not an empty collection.
function inScope(request, feature, paths) {
  return !request.empty || history.test(request.name) || paths.some(path => path.steps.some(s =>
    s.feature === feature && s.action === 'records' && s.empty));
}

function repeats(page, feature, path, index, request) {
  const n = path.steps[index].repeat ?? 1;
  for (let end = index; end > 0 && end > index - n; end--) {
    if (canRepeat(page, feature, { ...path, steps: path.steps.slice(0, end) }, request)) return true;
  }
  return false;
}

// A source ID can survive a change in the actual instruction. Recheck
// the exact field or empty message in the block repeated by that source.
export function verifyReloadRequests(brief, run, sources) {
  if (!(run.protocolVersion >= 32) || !run.platforms.includes('web')) return;
  const features = brief.flows.filter(f => f.platform === 'web' &&
    (run.mode !== 'incremental' || brief.changedFlowIds.includes(f.id))).flatMap(f => f.features ?? []);
  const paths = features.flatMap(f => f.page?.journeys ?? []);
  const links = new Map(brief.assurance.links.map(l => [l.source, l.targets]));
  for (const line of sources) {
    const request = line.kind === 'prd' && exactRequest(line.text);
    const targets = links.get(line.id);
    if (!request || !targets) continue;
    const owners = new Set(targets.map(t => t.split('.')[0]));
    const owner = features.find(f => targets.includes(f.id) && f.page);
    if (owners.size !== 1 || !owner || !inScope(request, owner.id, paths)) continue;
    const proofs = paths.flatMap(path => path.steps.flatMap((step, i) =>
      step.source === line.id && step.action === 'reload' && step.feature === owner.id
        ? [repeats(owner.page, owner.id, path, i, request)] : []));
    assert(proofs.length && proofs.every(Boolean), line.id + ' review the field or empty message repeated after reload');
  }
}

export function reviewRecords(feature, lines, options) {
  const { paths, ask, derived, reviews, audit, ambiguous, requests } = options;
  const { page, id } = feature;
  deriveRecordPaths(feature, requests, options);
  const positive = lines.filter(line => exactRequest(line.text) || !negative.test(line.text));
  const related = positive.filter(line => history.test(line.text));
  const cues = [];
  for (const line of positive) {
    const { text } = line;
    const request = exactRequest(text);
    if (request && !inScope(request, id, paths)) continue;
    if (!request && history.test(text) && recall.test(text)) cues.push(['recall', line]);
    if (!request && history.test(text) && clear.test(text)) cues.push(['clear', line]);
    if (!request && (!reload.test(text) || !retention.test(text))) continue;
    if (!request && !related.length) continue;
    const candidates = request && !ambiguous && !audit && paths.filter(path => canRepeat(page, id, path, request));
    // Append to one unambiguous, complete path only. A second pass must
    // preserve that path exactly, including previously resolved decisions.
    if (candidates?.length === 1 && !paths.some(p => p.steps.some(s => s.action === 'reload' && s.source === line.id))) {
      const path = candidates[0];
      const { control } = path.steps.at(-1);
      path.steps.push({ feature: id, ...(control && { control }), action: 'reload', source: line.id });
      derived.push({ feature: id, source: line.id, journey: path.id, action: 'reload' });
    }
    cues.push(['reload', line, request]);
  }
  const dated = requests.find(r => r.dated)?.line ?? (positive.some(l => /\b(?:date|day)\b|日期|哪天/i.test(l.text)) &&
    cues.find(([kind]) => kind === 'recall')?.[1]);
  if (dated && !positive.some(l => collision.test(l.text))) cues.push(['collision', dated]);
  for (const [kind, line, request] of cues) {
    const key = 'web-record-' + kind;
    const decision = feature.decisions[key];
    const bound = paths.some(path => path.steps.some((step, index) => {
      if (step.feature !== id || step.source !== line.id) return false;
      if (kind === 'recall') return step.action === 'openRecord';
      if (kind === 'clear') return step.action === 'removeRecord' || step.action === 'records' && step.empty;
      if (kind === 'reload') return step.action === 'reload' && (!request || repeats(page, id, path, index, request));
      return false;
    }));
    if (bound) continue;
    if (!request && ['fact', 'confirmed', 'excluded', 'na'].includes(decision?.source)) continue;
    const question = messages[kind];
    reviews.push({ feature: id, source: line.id, key, question });
    // External source audits preserve the original input and expose gaps
    // separately. Interactive discovery turns them into pending decisions.
    if (!audit) ask(key, question);
  }
}
