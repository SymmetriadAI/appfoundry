import { termMatcher } from './design-intent.mjs';
import { featureModules, inferMarket, planModules } from './product-modules.mjs';
import { factRefs } from './rule-coverage.mjs';
import { assert } from './stage-files.mjs';

// Ordered by impact within a market. Each group is an OR, groups are ANDed.
// @ signals are capabilities of this audience, never capabilities of a neighbour.
const catalog = [
  ['tob-member-revocation', '协作 SaaS', ['@organization','团队成员','移除成员','工作区成员','组织成员','team members','workspace member','remove member'],
    '成员使用中被移除，旧会话重开原链接。按约定的撤权时点核对可读数据和写入。'],
  ['tob-checkout-tenant', '企业订阅', ['@billing','团队订阅','team subscription','checkout'], ['@organization','团队订阅','team subscription','tenant'],
    '创建订单后切换工作区再完成支付。分别核对付款方和当前工作区的权益增量。'],
  ['tob-entitlement-replay', '企业订阅', ['@billing','团队订阅','subscription','订阅收款'],
    '退款或终止后旧付款回执重到。核对最终权益和重复入账。'],
  ['tob-seat-limit', '席位管理', ['席位','seat limit','seat quota'],
    '两个未完成邀请同时争用最后一个席位。核对生效成员数和实际计费数。'],
  ['tob-approval-version', '采购审批', ['审批','采购单','purchase order','approval workflow'],
    '提交后变更金额或撤回，审批人从旧待办批准。核对生效版本和下游执行次数。'],
  ['tob-settlement', '财务对账', ['对账','核销','发票冲销','reconciliation','invoice reversal'],
    '部分核销后冲正，再导入原批次。核对未结金额及分录是否重复。'],
  ['tob-stock', '库存履约', ['库存预留','出库','仓储','stock reservation','warehouse'],
    '预留后取消，迟到的发货指令又到达。核对可售、预留及实物出库数量。'],
  ['toc-follow-generation', '社交关系', ['批准关注','关注申请','申请关注','follow request','follow approval'],
    '撤回后重新申请，分别处理旧申请和新申请。核对授权对象、待办数量和通知次数。'],
  ['toc-private-media', '私密内容', ['@storage','私密图片','private media','私密相册'], ['@social','关注者','follower','拉黑'],
    '已取得原图和缩略图链接后被拉黑。核对旧链接、元数据和列表各自的可见性。'],
  ['toc-feed-cursor', '社交分发', ['关注流','信息流','feed','timeline'], ['@social','关注流','拉黑','block user'],
    '翻页前关系失效，用旧游标继续加载。检查新页中受限内容的可见性。'],
  ['toc-order-refund', '电商交易', ['下单','订单退款','商品订单','checkout','place order','order refund'],
    '取消或退款后支付回执迟到。核对实付净额、订单状态和实际履约次数。'],
  ['toc-reservation', '预约票务', ['预约','订票','订房','booking','reservation','ticketing'],
    '最后一个名额过期释放，第二位用户订走后首位用户重试。核对两人的有效凭证和扣款。'],
  ['toc-subscription', '会员订阅', ['会员订阅','自动续费','购买会员','付费订阅','开通会员','paid subscription','subscription renewal'],
    '取消续费后旧续费回执重到。核对已付有效期和下一周期扣款。'],
  ['toc-moderation', '内容治理', ['内容审核','举报内容','moderation','content report'],
    '内容被下架后重放旧编辑或发布请求。核对公开入口和作者侧状态。'],
  ...['tob','toc'].map(market => [market + '-otp-replay', '账号验证', ['验证码登录','一次性验证码','one time code','otp','verification code'],
    '验证成功后在另一个会话重用同一凭证，检查新增会话和最终身份。']),
];

export function industryCandidates(run, brief) {
  if (!(run.protocolVersion >= 17)) return [];
  const plan = planModules(brief ?? { audiences: [], flows: [] }, run);
  const markets = new Map(plan.audiences.map(a => [a.id, a.market]));
  const scopes = new Map(['tob','toc'].map(m => [m, { terms: [], modules: new Set(), features: new Map() }]));
  // Unattributed prose in a mixed brief cannot assign a consumer policy to a business flow.
  const primary = scopes.get(plan.market);
  const prose = [run.idea, ...(run.conversation ?? []).flatMap(c => c.answers.map(a => a.answer))].filter(Boolean);
  if (primary) primary.terms.push(...prose);
  else if (plan.market === 'mixed') {
    for (const clause of prose.join('\n').split(/[\n。！？!?，,；;]/u)) {
      scopes.get(inferMarket(clause))?.terms.push(clause);
    }
  } else if (!brief) {
    // At idea time these are suggestions. Wait for audience tags before binding.
    for (const scope of scopes.values()) scope.terms.push(...prose);
  }
  for (const flow of brief?.flows ?? []) {
    if (!run.platforms.includes(flow.platform)) continue;
    const scope = scopes.get(markets.get(flow.audienceId)) ?? primary;
    if (!scope) continue;
    for (const feature of flow.features ?? []) {
      const modules = new Set(featureModules(feature));
      for (const id of modules) scope.modules.add(id);
      // A pre-existing workspace may affect a new checkout but cannot supply
      // the witness, or introduce unrelated obligations in this change.
      if (run.mode === 'incremental' && !brief.changedFlowIds.includes(flow.id)) continue;
      scope.features.set(feature.id, { modules, match: termMatcher([feature.title, feature.expected].join('\n')) });
      scope.terms.push(feature.title, feature.expected);
    }
  }
  for (const scope of scopes.values()) scope.match = termMatcher(scope.terms.filter(Boolean).join('\n'));
  return catalog.flatMap(([id, sector, ...groups]) => {
    const market = id.split('-')[0];
    const scope = scopes.get(market);
    const challenge = groups.pop();
    const matches = (group, signal) => group.some(term => term.startsWith('@')
      ? signal.modules.has(term.slice(1)) : signal.match(term) > 0);
    if (!groups.every(group => matches(group, scope))) return [];
    const features = [...scope.features].filter(([, signal]) => matches(groups[0], signal)).map(([key]) => key);
    if (brief && run.mode === 'incremental' && !features.length) return [];
    return [{ id, market, sector, challenge, features }];
  });
}

const meaningful = scenario => (scenario.profile || scenario.given?.length >= 2) &&
  factRefs(scenario).filter(ref => !/:(feedback|result|success|ok|step-\d+)$/.test(ref));

export function inspectIndustry(brief, run, rows, pending) {
  if (!(run.protocolVersion >= 17)) return [];
  const candidates = industryCandidates(run, brief);
  const bindings = pending ? undefined : brief.assurance?.industry;
  for (const id of Object.keys(bindings ?? {})) {
    assert(candidates.some(c => c.id === id), '未知或不适用的行业规则 ' + id);
  }
  const entries = candidates.map(({ features, ...item }) => {
    const link = bindings?.[item.id];
    if (!link) return { ...item, status: 'missing' };
    if (link.outside) return { ...item, status: 'excluded', reason: link.outside };
    const row = rows.find(r => r.id === link.feature);
    assert(features.includes(link.feature) && row?.scenarios, item.id + ' 需要关联本受众的相关功能 ' + features.join(', '));
    const facts = new Set(row.scenarios.flatMap(s => meaningful(s) || []));
    assert(new Set(link.refs).size === link.refs.length && link.refs.every(ref => facts.has(ref)),
      item.id + ' 需要可执行的多步历史与业务事实，检查 ' + link.feature + ' ' + link.refs.join(', '));
    return { ...item, status: 'linked', ...link };
  });
  if (bindings) requireIndustry(entries);
  return entries;
}

export function requireIndustry(entries = []) {
  const missing = entries.filter(item => item.status === 'missing');
  assert(!missing.length, '未处置的行业规则 ' + missing.map(r => r.id + ' ' + r.challenge).join('\n'));
}

export const industryGuide = 'Check industry candidates again on the actual draft (--industry when the draft helper is available). In assurance.industry map each applicable ID to {feature,refs:["journey:history:fact"]} or profile facts of this audience, or {outside:"specific scope reason"}. Prefer reusing one discriminating history with multiple independent facts. Require two or more setup actions before the observed event for journeys. No trivial smoke, click, copy or feedback-only checks. Evaluate stale, conflicting or replayed actions with real state observations. These are challenges, never new product requirements.';
