import { z } from 'zod';
import { outputRoles } from './web-assertions.mjs';
import { assert } from './stage-files.mjs';
import { termMatcher } from './design-intent.mjs';

// Questions, never default features. No product names, test fixtures or selectors.
const account = [
  ['identity', '注册、登录、退出与访客权限', 'sign-up, sign-in, sign-out and guest access'],
  ['profile', '个人资料、安全设置与账号恢复', 'profile changes, account security and recovery'],
];
const purchase = [
  ['payment', '提交订单、付款、失败重试及重复提交', 'order submission, payment, failed attempts and duplicate submissions'],
  ['orders', '查找订单、查看详情和取消', 'finding orders, viewing details and cancelling'],
  ['aftercare', '变更、退款与售后规则', 'changes, refunds and support policies'],
  ['receipts', '发票、收据与报销', 'invoices, receipts and reimbursement'],
];
const profiles = {
  air: {
    match: /(?:机票.{0,10}(?:预订|预定|订购|购买|下单|购票)|(?:预订|预定|购买|订购|买|订)机票|航班预订|\b(?:flights?|airline|air ticket)[ -](?:booking|reservation|checkout)|\b(?:book(?:ing)?|buy(?:ing)?|reserve)\s+(?:(?:a|domestic|international)\s+)?(?:flights?|air tickets?)\b)/i,
    topics: [...account,
      ['journey', '航程类型、出发到达地与日期', 'trip types, route selection and dates'],
      ['offers', '航班列表、排序筛选和舱位运价', 'flight results, filters, sorting and fare selection'],
      ['passengers', '乘机人证件、联系方式与出行须知', 'traveler identity, contact details and travel notices'],
      ['extras', '行李、接送等附加服务及费用', 'optional services such as bags, transfers and their fees'],
      ...purchase,
      ['saved', '常用旅客、地址、联系人与开票资料', 'saved travelers, addresses, contacts and billing details'],
      ['operations', '航班动态、延误和通知', 'flight status, disruptions and notifications'],
      ['airport', '机场信息、设施与交通指引', 'airport information, facilities and ground transport']],
  },
  store: {
    match: /(?:电商商城|网上商城|电商购物|在线商店|\bonline (?:store|shop)\b|\b(?:e-?commerce|shopping) (?:store|app|site|website|checkout)\b)/i,
    topics: [...account,
      ['catalog', '商品检索、分类、筛选和详情', 'product discovery, categories, filters and details'],
      ['cart', '购物车、规格、库存与优惠', 'cart, variants, stock and discounts'],
      ['shipping', '收货地址、配送、运费与跟踪', 'delivery addresses, shipping, charges and tracking'],
      ...purchase],
  },
};

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
// A status filter can literally be named “Pending” even though that answer
// cannot resolve a scope question or justify an exclusion.
const accessibleName = z.string().trim().min(1).max(160).refine(v => !/^(?:tbd|待定|\?+)$/i.test(v));
const names = z.strictObject({ en: accessibleName.optional(), 'zh-CN': accessibleName.optional() })
  .refine(value => Object.keys(value).length > 0).optional();
const text = accessibleName.refine(v => !/^(?:unknown|pending|todo|待确认|未知)$/i.test(v));
export const scopeTopicsSchema = z.array(z.strictObject({
  id: slug.max(48), label: text, challenge: text,
})).min(1).max(48).refine(items => new Set(items.map(t => t.id)).size === items.length, 'Duplicate scope IDs');
const landmark = z.strictObject({
  role: z.enum(['navigation', 'main', 'region', 'complementary', 'dialog', 'group', 'form', 'banner', 'article', 'list', 'listitem', 'table', 'row']),
  name: accessibleName.optional(), names,
});
const observable = z.strictObject({
  role: z.enum(['heading', 'status', 'cell', 'rowheader', 'link', 'button', 'textbox', 'searchbox', 'combobox', 'spinbutton']),
  name: accessibleName, names, read: z.enum(['text', 'value']),
});
export const entrySchema = z.strictObject({
  state: slug, role: z.enum(['button', 'link', 'textbox', 'searchbox', 'combobox', 'tab', 'radio', 'checkbox', 'switch', 'spinbutton', 'heading', 'region', 'dialog', ...outputRoles]),
  name: accessibleName, names, key: slug.optional(), critical: z.literal(true).optional(),
  within: z.union([landmark, z.array(landmark).min(1).max(6)]).optional(),
  transfer: z.strictObject({
    feature: slug, state: slug,
    carry: z.array(z.strictObject({
      key: slug, from: observable.extend({ depth: z.int().min(0).max(6).optional() }), to: observable,
    })).min(1).max(16),
  }).optional(),
});
export const scopeSchema = z.strictObject({
  profile: z.enum([...Object.keys(profiles), 'custom']),
  items: z.record(slug, z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('open') }),
    z.strictObject({ status: z.literal('included'), feature: slug }),
    z.strictObject({ status: z.literal('excluded'), reason: text, evidence: text }),
  ])),
});
const deferred = /^(?:pending|unknown|tbd|待定|待确认|不确定|以后再决定|\?+)(?:[.,，。:：\s]|$)/i;
export function scopeDirection(value) {
  if (!value || deferred.test(value)) return 'open';
  if (/^(?:exclude(?:d)?\b|no(?=$|[,.:])|out of scope\b|排除|不纳入|不做|不需要|不支持)/i.test(value)) return 'excluded';
  if (/^(?:include(?:d)?\b|yes\b|纳入|包含|需要|支持)/i.test(value)) return 'included';
  return 'answered';
}

export function inventory(run, explicit) {
  if (run.protocolVersion < 14 || !run.protocolVersion || run.mode !== 'new') return;
  const idea = run.idea ?? '';
  const positive = termMatcher(idea);
  const detected = Object.keys(profiles).find(key => {
    const match = profiles[key].match.exec(idea);
    return match && positive(match[0]) > 0;
  });
  const profile = run.scopeTopics ? 'custom' : detected ?? explicit;
  if (!profile) return;
  assert(explicit !== 'custom' || run.scopeTopics, '自定义清单需要随请求提供 scopeTopics');
  assert(!explicit || explicit === profile, '范围清单与当前产品领域不符');
  const zh = /\p{Script=Han}/u.test(idea);
  const answers = (run.conversation ?? []).flatMap(round => round.answers);
  const definitions = run.scopeTopics?.map(t => [t.id, t.label, t.label, t.challenge]) ?? profiles[profile].topics;
  const topics = definitions.map(([id, chinese, english, challenge]) => {
    const questionId = 'scope-' + profile + '-' + id;
    const answer = answers.findLast(a => a.id === questionId)?.answer?.trim();
    const label = zh ? chinese : english;
    const question = zh
      ? '本次是否纳入「' + label + '」？请说明要支持的操作、入口与关键限制，或写明排除理由。未决定可填“待定”。'
      : 'Include ' + label + ' in this release? Describe the actions, entry points and limits, or explain why to exclude. Use “pending” if undecided.';
    return { id, label, questionId, question, choice: scopeDirection(answer), answer, challenge };
  });
  return { profile, topics };
}

export function scopeProgress(run) {
  const list = inventory(run);
  if (!list) return;
  const pending = list.topics.filter(t => t.choice === 'open');
  return {
    version: 2, pending: pending.length, rows: [],
    scope: { profile: list.profile, items: list.topics.map(({ id, label, choice }) => ({ id, label, status: choice })) },
    questions: pending.map(t => ({ id: t.questionId, text: t.question, scopeId: t.id })),
  };
}

export function scopeRound(run) {
  const progress = scopeProgress(run);
  if (!progress?.pending) return;
  const { questions, ...requirements } = progress;
  const total = requirements.scope.items.length;
  return {
    summary: '逐项确认产品范围，已回答 ' + (total - requirements.pending) + '/' + total,
    questions: questions.slice(0, 4).map(({ id, text }) => ({ id, text })), artifacts: [], requirements,
  };
}

export const scopeGuide = `For domainInventory return brief.scope={profile,items:{topicId:{status:"included",feature:"existing-id"} or {status:"excluded",reason:"why",evidence:"verbatim exclusion"}}}. Use every topic ID exactly once. Never exclude an included topic. For each included topic choose a DISTINCT primary feature for its entry and target it in assurance.links from the corresponding answer. Model additional actions separately. For each Web primary feature add page.entry={state:"one of page.states",role:"button|link|textbox|searchbox|combobox|tab|radio|checkbox|switch|spinbutton",name:"exact accessible name",within?:{role:"navigation|main|region|dialog|group|form|banner",name?}}. Use one real enabled control on the feature's actual route. Include within for named areas and navigation. Keep entry names aligned with the user's language and wording. Keep reason, evidence and names <=160 characters. Additionally cover explicitly named shared navigation links and essential form fields on the actual SOURCE page in page.controls:[{state,role,name,within?}] using the entry schema, with up to 16 companion controls per feature state. A login submit button does not cover the navigation link that opens it. Give the home view these controls on its actual state. Do not duplicate the same entry on different features for one actor, route and state. Preserve scope and entry fields on repairs.`;

export function inspectScope(brief, run, rows, questions) {
  const declared = brief.scope === undefined ? undefined : scopeSchema.parse(brief.scope);
  const list = inventory(run, declared?.profile);
  if (!list) {
    assert(!declared, '领域清单只适用于协议 v14 及以上版本的新建项目');
    return;
  }
  const selected = new Set();
  const items = declared?.items ?? {};
  for (const key of Object.keys(items)) assert(list.topics.some(t => t.id === key), '未知范围项 ' + key);
  const byFeature = new Map(rows.map(r => [r.id, r]));
  const result = [];
  for (const topic of list.topics) {
    const { id, label, questionId, question, choice, answer } = topic;
    const item = items[id] ?? { status: 'open' };
    const name = 'scope.' + id;
    const pending = item.status === 'open' || (answer && choice === 'open');
    if (pending) {
      questions.push({ id: questionId, text: question, scopeId: id });
      result.push({ id, label, status: 'open' });
      continue;
    }
    if (choice === 'included' || choice === 'excluded') {
      assert(item.status === choice, name + ' 与用户回答冲突');
    }
    if (item.status === 'excluded') {
      const evidence = item.evidence;
      assert((answer ?? run.idea ?? '').includes(evidence) && evidence.length >= 2 &&
        /排除|不纳入|不做|不需要|不支持|无需|不含|暂不|\b(?:no|exclude|excluded|without|out of scope|do not|not required)\b/i.test(evidence),
      name + ' 排除项需要引用用户的明确排除依据');
    } else {
      const feature = byFeature.get(item.feature);
      assert(feature, name + ' 引用了不存在的功能 ' + item.feature);
      assert(!selected.has(item.feature), name + ' 需要独立的主功能 ' + item.feature);
      selected.add(item.feature);
      if (run.platforms.includes('web')) {
        assert(feature.platform === 'web' && feature.page?.entry, name + ' 需要 Web 页面入口 page.entry');
      }
    }
    result.push({ id, label, ...item, ...(topic.challenge && { challenge: topic.challenge }) });
  }
  return { profile: list.profile, items: result };
}

// Require a positive source link for the entry itself, not just a similarly
// named feature in the same document. Checked again on each revised draft.
export function checkScopeLinks(scope, sources, links) {
  for (const item of scope?.items ?? []) {
    if (item.status !== 'included') continue;
    const key = 'scope-' + scope.profile + '-' + item.id;
    const latest = sources.findLast(s => s.questionId === key);
    if (!latest) continue;
    const linked = sources.some(s => s.questionId === key && s.round === latest.round &&
      links.get(s.id)?.targets?.some(t => t.split('.')[0] === item.feature));
    assert(linked, 'scope.' + item.id + ' 缺少最新回答到主功能 ' + item.feature + ' 的关联');
  }
}

export function companionId(feature, key, position) {
  return key ? 'named-' + feature.length + '-' + feature + '-' + key : 'control-' + feature + '-' + position;
}

export function entryCases(rows) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return rows.flatMap(row => {
    if (!row.page) return [];
    const base = { feature: row.id, actor: row.actor, route: row.page.route, pageId: row.page.id, expect: 'unique-visible-enabled' };
    const entry = row.page.entry;
    assert(!outputRoles.includes(entry?.role), row.id + ' output roles can only be observed as companions');
    assert(entry?.role !== 'heading', row.id + ' headings can only be observed as companion controls');
    assert(!['region', 'dialog'].includes(entry?.role), row.id + ' regions and dialogs can only be observed as companions');
    const transfer = entry?.transfer;
    let destination;
    for (const control of row.page.controls ?? []) assert(!control.transfer, row.id + ' 只有主入口可以触发跨页操作');
    if (transfer) {
      assert(['button', 'link'].includes(entry.role), row.id + ' 跨页入口需要按钮或链接');
      const target = byId.get(transfer.feature);
      assert(target?.platform === 'web' && target.actor === row.actor && target.page?.states.includes(transfer.state) &&
        target.page.id !== row.page.id, row.id + ' 无效的跨页目标 ' + transfer.feature + '/' + transfer.state);
      const depth = [entry.within ?? []].flat().length;
      const keys = new Set();
      for (const { key, from } of transfer.carry) {
        assert(!keys.has(key) && (from.depth ?? depth) <= depth, row.id + ' 跨页字段重复或超出入口层级 ' + key);
        keys.add(key);
      }
      for (const part of [entry, ...[entry.within ?? []].flat()]) {
        for (const match of (part.name ?? '').matchAll(/\$\{([^}]*)\}/g)) {
          assert(keys.has(match[1]), row.id + ' 跨页参数没有对应的可核验字段 ' + match[1]);
        }
      }
      destination = { pageId: target.page.id, route: target.page.route };
    }
    return [
      ...(entry ? [{ id: 'entry-' + row.id, ...base, ...entry, ...(destination && { destination }) }] : []),
      ...(row.page.controls ?? []).map((entry, i) => ({
        id: companionId(row.id, entry.key, i + 1), ...base, ...entry, companion: true,
      })),
    ];
  });
}

// Independent challenges are generated by the worker. Apply only the parts
// relevant to the approved scope. Submission of a test name is not a pass.
const challenges = {
  identity: 'Enter signed out. Exercise both a rejected and an accepted account action. After ending a session try revisiting a protected page.',
  profile: 'Check the exposed fields before editing. Submit invalid changes and verify persisted values are unchanged after reload.',
  journey: 'Change route or date at a validity boundary. When a return is offered verify the reverse trip data, not only the heading.',
  offers: 'Change criteria while a query is in flight. Verify the returned items and selected fare belong to the final query.',
  passengers: 'Try invalid details before a valid passenger. Verify the saved traveler and contact, not only the form state.',
  extras: 'Add and remove an option. Verify the amount and selected items return to their original values without duplicate fees.',
  payment: 'Commit the submission, drop its response, reload and retry from the original page. Include the last available unit when stock is limited. Verify the original order, payment state and no duplicate charge.',
  orders: 'Open an order through the list and directly. Exercise a stale action after its status or owner changes. Verify persisted status and other orders.',
  aftercare: 'Check the actual applicable policy for two different purchases or fares. Verify unsupported changes do not mutate an order.',
  receipts: 'Check eligibility and ownership on both the list and detail views. Do not infer reimbursement from the mere presence of a link.',
  saved: 'Use two users. Persist and reload a change for the owner, and ensure the other session cannot read the saved details.',
  operations: 'Change the query and compare the returned identifier, time and status. Check subsequent history against the current user.',
  airport: 'Choose a different airport and check its identity and actual service details, not just the page heading.',
  catalog: 'Filter to an empty result, then recover. Verify a selected variant belongs to the correct product.',
  cart: 'Repeat an update at the stock or quantity limit. Verify totals and quantities after a reload.',
  shipping: 'Switch the selected address or delivery method. Verify the final destination, charges and account isolation.',
};

const chineseChallenges = {
  identity: '从未登录状态开始，分别尝试失败和成功的账号操作。退出后重新打开受保护页面。',
  profile: '编辑前检查可见字段，提交无效修改后刷新，验证已保存的资料保持原样。',
  journey: '在有效期边界更改航线或日期。若支持往返，核对返程航线的实际方向。',
  offers: '查询中更改条件，核对结果和选中的运价是否属于最后一次查询。',
  passengers: '先填无效资料再填有效资料。核对已保存的乘机人与联系方式。',
  extras: '先添加再移除一项服务，核对金额和已选项目是否恢复原样，有无重复收费。',
  payment: '提交成功后丢弃响应，刷新并从原页面重试。若有库存限制，覆盖最后一件。核对原订单、付款状态和扣款次数。',
  orders: '分别从列表和直接链接打开订单。状态或归属改变后重试旧操作，核对持久化结果和其他订单。',
  aftercare: '对比两笔交易或两种运价的适用规则，核对不支持的变更是否影响原订单。',
  receipts: '在列表与详情中分别核对资格和归属，并检查实际凭证状态。',
  saved: '使用两个账号。保存后刷新核对所有者的修改，验证另一会话无法读取该资料。',
  operations: '切换查询后核对航班号、时间和状态，确认历史记录属于当前用户。',
  airport: '切换机场，核对机场标识和实际服务详情是否一起更新。',
  catalog: '筛选到空结果后恢复，检查选择的规格是否属于当前商品。',
  cart: '在库存或数量上限重复操作，刷新后核对总价与数量。',
  shipping: '切换地址或配送方式，核对最终目的地、费用及账号隔离。',
};

export function reviewCases(scope, rows) {
  if (!scope) return [];
  const features = new Map(rows.map(r => [r.id, r]));
  return scope.items.filter(t => t.status === 'included').map(t => {
    const row = features.get(t.feature);
    return {
      id: 'review-' + scope.profile + '-' + t.id, kind: 'functional', platform: row.platform,
      feature: row.id, actor: row.actor, flow: row.flowId, ...(row.page && { route: row.page.route }),
      challenge: t.challenge ?? (/\p{Script=Han}/u.test(t.label) ? chineseChallenges : challenges)[t.id],
      expected: row.expected, ...(row.caseIds && { parentCases: row.caseIds }),
    };
  });
}
