import { contentDigest, decisionId, sourceLedger } from './assurance.mjs';
import { priceCombinations } from './price-combinations.mjs';
import { deriveFees, feeTables } from './decision-markdown.mjs';
import { recordClauses } from './record-markdown.mjs';
import { reviewRecords } from './web-record-mapping.mjs';
import { deriveMeasurements } from './web-measurements.mjs';
import { outputRoles } from './web-assertions.mjs';
import { assert } from './stage-files.mjs';

// Only literal UI labels and their local grammar can create controls. Keep
// data examples, credentials, arbitrary HTML and selectors out of the plan.
const quoted = /"([^"\r\n]{1,160})"|“([^”\r\n]{1,160})”|「([^」\r\n]{1,160})」/gu;
const unsafe = /password|passcode|secret|密码|口令|密钥|^(\?+|unknown|tbd|待定|未确定)$|[@<>{}]|\d{7,}/i;
const action = /\b(?:click(?:ing)?|press(?:ing)?|tap(?:ping)?|activat(?:e|ing)|enter(?:ing)?|choos(?:e|ing)|select(?:ing)?|fill(?:ing)?|submit(?:ting)?|open(?:ing)?|switch(?:ing)?|sav(?:e|ing)|check(?:ing)?)\b|点击|点按|按下|输入|选择|勾选|切换|提交|打开|保存|删除/i;
const outcome = /\b(?:show|appear|opens|close|reveal|display|return|remain|filter|dismiss|navigate|remove|redirect|update|restore|expose|replace|retain|advance|reject|clear|hide|load)s?\b|visible|hidden|checked|disabled|enabled|selected|获得|显示|出现|打开了|弹出|关闭|跳转|进入|返回|保留|移除|更新|提示|消失|清空|列出|筛选|选中|变为|成功|失败/i;
const uncertain = /待定|待确认|未定义|另行决定|\b(?:tbd|todo|unknown|unspecified)\b/i;
const blocked = /(?:不要|不允许|禁止|不可|不能|不显示|不提供|无需|不应|\b(?:never|without|disabled|not|cannot|no)\b)/i;
const explicit = [
  ['textbox', /(?:输入框|文本框|字段)|\b(?:text ?box|input|field)\b/i],
  ['checkbox', /复选框|多选框|\bcheck ?box\b/i],
  ['radio', /单选(?:按钮|框|项)|\bradio(?: button)?\b/i],
  ['link', /链接|\blink\b/i], ['tab', /选项卡|标签页|\btab\b/i],
  ['heading', /标题|\bheading\b/i], ['button', /按钮|\bbutton\b/i],
].map(([role, pattern]) => [role, new RegExp('(?:' + pattern.source + ')\\s*$', 'i'),
  new RegExp('^\\s*(?:' + pattern.source + ')', 'i')]);
const digest = value => contentDigest(value).slice(0, 14);
const keyFor = control => 'auto-' + digest(control);
const labelOf = match => match[1] ?? match[2] ?? match[3];

function roleOf(before, after, landmarks) {
  if (landmarks && /^\s*(?:区域|\bregion\b)/i.test(after)) return 'region';
  if (landmarks && /^\s*(?:对话框|弹窗|\bdialog\b)/i.test(after)) return 'dialog';
  for (const [role, left, right] of explicit) {
    if (left.test(before) || right.test(after)) return role;
  }
  if (/(?:\b(?:click(?:ing)?|press(?:ing)?|tap(?:ping)?)\s+(?:the |its )?|点击|点按|按下)\s*$/i.test(before)) return 'button';
  if (/(?:\b(?:enter(?:ing)?|fill(?:ing)?)\s+(?:[^",;]{1,65}\s+(?:in|into)\s+)?(?:the )?|填写|输入)\s*$/i.test(before) ||
      /^(?:中|里)?(?:填写|输入)/.test(after)) return 'textbox';
  if (/(?:\b(?:check(?:ing)?|initially unchecked)|勾选)\s*$/i.test(before) || /^\s*(?:starts|is) unchecked/i.test(after)) return 'checkbox';
}

// Analyze a single clause. Scope is never carried across sentences.
function extract(text, landmarks) {
  const hits = [];
  let within;
  for (const m of text.matchAll(quoted)) {
    const name = labelOf(m).trim();
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (!name || unsafe.test(name) || blocked.test(before.split(/[,，；;。]/).at(-1)) ||
        /^\s*(?:(?:is |starts )?(?:disabled|absent|hidden)|不可用|隐藏|禁用)/i.test(after)) continue;
    if (/\bwithin\s*$/i.test(before) || /(?:在|于)\s*$/.test(before) && /^(表单|区域|分组|弹窗)/.test(after)) {
      const role = /^表单/.test(after) ? 'form' : /^弹窗/.test(after) ? 'dialog' : /^区域/.test(after) ? 'region' : 'group';
      within = { role, name };
      continue;
    }
    const role = roleOf(before, after, landmarks);
    if (!role) continue;
    if (/within an identified|within (?:a|the) (?:row|record)|对应行|某条记录/i.test(after)) continue;
    const reveal = /(?:显示|弹出|出现|展示|reveals?|displays?|shows?)\s*(?:the |a )?(?:标题|按钮|输入框|heading|button|textbox)?\s*$/i.test(before);
    hits.push({ control: { role, name, ...(within && { within }) }, reveal });
  }
  const panel = text.match(/click(?:ing)? "([^"]+)" opens "([^"]+)" with [^".]*inputs?, including "([^"]+)"/i);
  if (panel && hits.length === 1 && hits[0].control.name === panel[1] && panel[1] === panel[2] && !unsafe.test(panel[3])) {
    hits.push({ control: { role: 'textbox', name: panel[3] }, reveal: true });
  }
  return hits;
}

function clausesByFeature(brief, ledger) {
  const clauses = new Map();
  const sources = new Map(ledger.map(line => [line.id, line]));
  const features = brief.flows.flatMap(flow => flow.features ?? []);
  // A single-feature draft can be analyzed before the source ledger is linked.
  const links = brief.assurance?.links ?? (features.length === 1
    ? [...sources.keys()].map(source => ({ source, targets: [features[0].id] })) : []);
  for (const link of links) {
    const line = sources.get(link.source);
    // A cross-reference does not transfer control ownership.
    const owners = new Set(link.targets?.map(target => target.split('.')[0]));
    if (!line || owners.size !== 1 || /^(?:#|[-*] (?:Given |When |Then |References |IMG-)|\*\*|Default ·)/.test(line.text)) continue;
    const [id] = owners;
    if (!clauses.has(id)) clauses.set(id, []);
    clauses.get(id).push(line);
  }
  return clauses;
}

// Only an explicit, independently linked initial condition can authorize a
// negative check. A reveal alone says nothing about the previous screen.
function initialAbsence(text) {
  const matches = [...text.matchAll(quoted)];
  if (matches.length !== 1) return;
  const [match] = matches;
  if (!/^(?:the\s+)?$/i.test(text.slice(0, match.index))) return;
  const after = text.slice(match.index + match[0].length).trim();
  if (!/^(?:(?:region|dialog|heading|textbox|button) is initially hidden\.?|(?:区域|对话框|弹窗|标题|输入框|按钮)(?:初始|默认)(?:隐藏|不可见|不显示)。?)$/i.test(after)) return;
  return { name: labelOf(match).trim(), role: roleOf('', after, true) };
}

function addControls(feature, lines, mapping, landmarks) {
  const { page, id } = feature;
  if (page.entry || page.controls?.length || page.journeys?.length) return;
  const state = page.states[0];
  if (page.states.length !== 1) return;
  const unique = new Map();
  for (const { text, id: source } of lines) {
    if (landmarks && initialAbsence(text)) continue;
    if (/\b(?:navigates?|redirects?) to|跳转到|跳转至/i.test(text)) continue;
    const hits = extract(text, landmarks);
    if (!hits.length) continue;
    const [first, second] = hits;
    // A same-page reveal can be checked without guessing any record,
    // route, account, test value or navigation destination.
    const paired = hits.length === 2 && !first.reveal && second.reveal &&
      ['button','checkbox','radio'].includes(first.control.role) && first.control.name !== second.control.name &&
      !/新页面|跳转|导航|redirect|navigat|new page/i.test(text);
    if (paired) {
      const result = 'shown-' + digest([id, second.control]);
      const controls = hits.map(({ control }, index) => ({ ...control, key: keyFor(control),
        state: index ? result : state, critical: true }));
      const [trigger, target] = controls;
      const path = { id: 'reveal-' + digest([id, ...controls]), locale: /\p{Script=Han}/u.test(text) ? 'zh-CN' : 'en',
        steps: [{ feature: id, control: trigger.key, action: trigger.role === 'button' ? 'click' : 'check' },
          { feature: id, control: target.key, action: 'observe' }] };
      const evidence = landmarks && !target.within && lines.find(line => {
        const hidden = initialAbsence(line.text);
        return hidden?.name === target.name && hidden.role === target.role;
      });
      if (evidence) path.steps.unshift({ feature: id, control: trigger.key, action: 'observe', absent: [target.key] });
      page.states.push(result);
      page.controls = controls;
      page.journeys = [path];
      for (const control of controls) mapping.push({ feature: id, source, control, journey: path.id,
        ...(evidence && control === target && { absenceSource: evidence.id }) });
      return;
    }
    for (const { control, reveal } of hits) {
      if (reveal || ['heading', 'region', 'dialog'].includes(control.role)) continue;
      const key = keyFor(control);
      if (!unique.has(key)) unique.set(key, { feature: id, source, control: { ...control, state, key } });
    }
  }
  const matches = [...unique.values()];
  if (!matches.length || matches.length > 16) return;
  page.controls = matches.map(m => m.control);
  mapping.push(...matches);
}

const prompts = {
  'web-initial': '首次打开时应先检查哪些输入状态，随后用户要完成哪个操作？',
  'web-amount': '勾选前后，哪一项金额应变化？请确认币种和准确差额。',
  'web-edit-mode': '输入框刚打开时能直接编辑吗？如果需要先解除只读状态，用户应如何操作？',
  'web-trigger': '用户从页面上的哪个入口开始，具体要执行什么操作？',
  'web-result': '操作完成后，用户应在哪个页面看到什么变化，才能确认操作生效？',
  'web-fee-scope': '这组费用要在哪个页面状态核对？请区分各选项所在的区域和展示金额的区域。',
  'web-scope': '页面上有多个同名操作，用户如何区分要操作的记录或区域？',
};

export function prepareWebBrief(brief, productMarkdown, run, { probes = [], ambiguousFeatures = new Set(), auditRecords = false } = {}) {
  assert(brief?.version === 2 && run.platforms.includes('web'), 'Web mapping requires a v2 Web brief');
  const preparedBrief = structuredClone(brief);
  const ledger = sourceLedger({}, productMarkdown);
  const fees = feeTables(brief, run, run.conversation?.length ? [...sourceLedger(run), ...ledger] : ledger);
  const records = recordClauses(preparedBrief, run, ledger, ambiguousFeatures);
  const byFeature = clausesByFeature(brief, ledger);
  const derived = [], clarifications = [], recordReview = [];
  const paths = preparedBrief.flows.filter(flow => flow.platform === 'web' &&
    (run.mode !== 'incremental' || brief.changedFlowIds.includes(flow.id)))
    .flatMap(flow => flow.features?.flatMap(f => f.page?.journeys ?? []) ?? []);
  // Destination-only output is reached by the record action on its source
  // page. Resolve this independently of the declaration order of features.
  const arrivals = new Set([...records.values()].flatMap(entries => entries.map(r => r.arrival)));
  const linked = new Map(brief.assurance?.links?.map(link => [link.source, link.targets]));
  for (const flow of preparedBrief.flows) {
    if (flow.platform !== 'web' || (run.mode === 'incremental' && !brief.changedFlowIds.includes(flow.id))) continue;
    for (const f of flow.features ?? []) {
      if (!f.page) continue;
      const lines = byFeature.get(f.id) ?? [];
      const expected = sourceLedger({}, f.expected).map(line => ({ text: line.text, id: 'expected' }));
      const local = [...lines, ...expected.filter(s => !lines.some(line => line.text === s.text))];
      if (!ambiguousFeatures.has(f.id)) addControls(f, local, derived, run.protocolVersion >= 26);
      const text = local.map(line => line.text).join(' ');
      const ask = (key, prompt = prompts[key]) => {
        if (Object.hasOwn(f.decisions, key)) {
          const previous = f.decisions[key];
          assert(['open', 'confirmed', 'fact', 'excluded', 'na'].includes(previous.source),
            f.id + '.' + key + ' 需要有依据的交互规格');
          if (key !== 'web-result' && !key.startsWith('web-combination-') && !key.startsWith('web-record-')) assert(['open', 'excluded', 'na'].includes(previous.source),
            f.id + '.' + key + ' 请将回答落实到页面控件及所在区域');
          return;
        }
        const question = { feature: f.id, key, id: decisionId(f.id, key), text: prompt };
        // Imported Given/When/Then examples are external requirements. Do
        // not use an implementation, a selector, or an unrelated feature.
        const answers = probes.filter(p => p.feature === f.id && p.steps?.length >= 2 &&
          p.expected?.trim() && !uncertain.test(p.expected) && p.steps[1]?.trim() && !uncertain.test(p.steps[1]) &&
          (action.test(p.steps[1]) || /\b(?:leave|hover|uncheck|inspect|sign in|sign out)\b/i.test(p.steps[1])));
        if (answers.length && ['web-trigger', 'web-result'].includes(key)) question.sources = answers.map(p => p.source);
        else f.decisions[key] = { source: 'open', value: question.text };
        clarifications.push(question);
      };
      if (run.protocolVersion >= 32) {
        // A default for repeated clicks does not decide whether two
        // business records can coexist. Ignore decision-only references.
        const direct = lines.filter(line => !brief.assurance?.links || linked.get(line.id)?.includes(f.id));
        reviewRecords(f, direct, {
          requests: records.get(f.id) ?? [], paths, ask, derived, reviews: recordReview, audit: auditRecords, ambiguous: ambiguousFeatures.has(f.id),
        });
      }
      const rule = preparedBrief.assurance?.rules?.find(r => r.feature === f.id);
      const fee = fees.get(f.id);
      if (fee) deriveFees(f, rule, fee, { derived, ask, ambiguous: ambiguousFeatures.has(f.id) });
      if (run.protocolVersion >= 28 && !ambiguousFeatures.has(f.id)) {
        deriveMeasurements(f, rule, lines, { quoted, unsafe, derived, ask });
        if (run.protocolVersion >= 30) for (const { key, question, output } of priceCombinations(f, rule)) {
          if (!output) ask(key, question);
        }
      }
      if (fee || rule?.decisionTable?.web) continue;
      const controls = [f.page.entry, ...(f.page.controls ?? [])].filter(Boolean);
      const hasTarget = controls.some(c => !['heading', 'region', 'dialog', ...outputRoles].includes(c.role));
      if (!hasTarget && (!action.test(text) || arrivals.has(f.id))) continue;
      if (!hasTarget) ask('web-trigger');
      if (!f.page.journeys?.length && (!outcome.test(text) || uncertain.test(f.expected))) ask('web-result');
      if (/(同名|多个相同|每一行|每行|each row|same label|same name)/i.test(text) &&
          !controls.some(c => c.within)) ask('web-scope');
    }
  }
  return { preparedBrief, webMapping: { derived, clarifications, ...(recordReview.length && { recordReview }) } };
}
