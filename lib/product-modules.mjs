import { passiveKinds } from './scenario-schema.mjs';
import { catalog, serverKit } from './modules/index.mjs';
import { dependencyWaves } from './dependency-waves.mjs';
import { termMatcher } from './design-intent.mjs';

export const markets = ['auto', 'tob', 'toc', 'mixed'];
export const marketGuide = {
  tob: 'Trace actor, current membership, resource owner and organization separately. Optimize repeat work, roles and auditability where requested.',
  toc: 'Trace individual ownership, consent, relationships and privacy. Optimize a short personal journey and recovery on small screens.',
  mixed: 'Map each audience and flow to the business or consumer experience. Test shared resources in both directions. Never assume admin rights on the consumer side.',
  auto: 'Infer audience per flow when supported. Leave genuinely ambiguous or service audiences unclassified.',
};

export const { byId: registry, ids: moduleIds } = catalog;
const audienceTerms = {
  tob: ['tob', 'to b', 'b2b', '企业', '商家', '商户', '租户', '团队管理员', '组织管理员', '团队成员', 'enterprise', 'merchant', 'workspace admin', 'organization owner'],
  toc: ['toc', 'to c', 'b2c', '消费者', '个人用户', '普通用户', '顾客', '买家', '粉丝', '关注者', 'consumer', 'shopper', 'follower', 'individual user'],
};
export function inferMarket(text) {
  const match = termMatcher(text);
  const tags = Object.keys(audienceTerms).filter(key => audienceTerms[key].some(term => match(term) > 0));
  return tags.length > 1 ? 'mixed' : tags[0] ?? 'auto';
}

export function featureModules(feature) {
  if (feature.modules) return feature.modules;
  // Avoid inferring implementation from marketing copy, exclusions, test IDs
  // or the mere presence of an unauthenticated error in the negative paths.
  if (passiveKinds.includes(feature.kind)) return [];
  const match = termMatcher(feature.title);
  return moduleIds.filter(id => registry[id].kinds.includes(feature.kind) ||
    registry[id].terms.some(term => match(term) > 0));
}

export function moduleDecisions(feature, run, changed) {
  if (!changed || !(run.protocolVersion >= 12)) return {};
  return Object.assign({}, ...featureModules(feature).map(id => registry[id].decisions));
}

export function audienceMarkets(brief, run) {
  const requested = run.market ?? 'auto';
  const audiences = (brief.audiences ?? []).map(a => {
    const tag = a.market ?? (requested === 'tob' || requested === 'toc' ? requested : inferMarket(a.name));
    return { id: a.id, market: tag };
  });
  const known = new Set(audiences.map(a => a.market).filter(tag => tag !== 'auto'));
  if (requested !== 'auto') known.add(requested);
  const market = known.size > 1 ? 'mixed' : [...known][0] ?? inferMarket(run.idea ?? '');
  return { market, audiences };
}

export function planModules(brief, run) {
  const { market, audiences } = audienceMarkets(brief, run);
  const flows = brief.flows.filter(f => run.platforms.includes(f.platform) &&
    (run.mode !== 'incremental' || brief.changedFlowIds.includes(f.id)));
  const marketsById = new Map(audiences.map(a => [a.id, a.market]));
  const groups = new Map();
  for (const flow of flows) {
    const audience = marketsById.get(flow.audienceId);
    const tag = audience === 'tob' || audience === 'toc' ? audience : market === 'mixed' ? 'auto' : market;
    for (const feature of flow.features ?? []) {
      for (const id of featureModules(feature)) {
        if (!Object.hasOwn(registry, id)) throw new Error('Unknown module ' + id);
        if (!groups.has(id)) groups.set(id, new Map());
        const cases = groups.get(id);
        const key = ['af', id, tag, flow.platform].join('-');
        if (!cases.has(key)) cases.set(key, { id: key, market: tag, platform: flow.platform, flowIds: [], featureIds: [] });
        const target = cases.get(key);
        if (!target.flowIds.includes(flow.id)) target.flowIds.push(flow.id);
        target.featureIds.push(feature.id);
      }
    }
  }
  const modules = moduleIds.filter(id => groups.has(id)).map(id => {
    const definition = registry[id];
    const { after, provider, exports, test } = definition;
    const cases = [...groups.get(id).values()];
    const profiles = run.protocolVersion >= 16 ? definition.profiles.filter(profile =>
      brief.assurance?.rules?.some(rule => rule.profile === profile &&
        cases.some(target => target.featureIds.includes(rule.feature)))) : [];
    const kit = serverKit(id, run.protocolVersion);
    const parts = { ...definition.parts };
    if (!cases.some(c => c.platform === 'web')) delete parts.ui;
    return { id, version: 1, requires: after.filter(dep => groups.has(dep)), provider, exports, test, cases,
      ...(run.protocolVersion >= 23 && { reuse: {
        server: Boolean(kit), ...(kit?.peer && { peer: kit.peer }),
        ...(kit?.requiresMigration && { requiresMigration: true }), parts,
      } }),
      ...(profiles.length && { profiles }) };
  });
  const waves = dependencyWaves(modules);
  return { version: 1, market, audiences, waves, modules };
}

// Never apply a single audience to a shared page in a mixed product.
export function applyPageMarkets(catalog, brief, run) {
  const plan = run.modulePlan;
  if (run.protocolVersion < 12 || !plan) return;
  const actors = new Map(plan.audiences.map(a => [a.id, a.market]));
  const tags = new Map(brief.flows.map(flow => [flow.id, actors.get(flow.audienceId)]));
  for (const page of catalog.pages) {
    if (page.visualReferenceAudience || (run.mode === 'incremental' && !catalog.changedPageIds.includes(page.id))) continue;
    const linked = new Set(page.flowIds.map(id => tags.get(id)));
    if (linked.size !== 1) continue;
    const [tag] = linked;
    const market = tag === 'auto' ? plan.market : tag;
    if (market === 'tob' || market === 'toc') page.visualReferenceAudience = market;
  }
}

export function moduleGuide(run) {
  const plan = run.modulePlan;
  const market = plan?.market ?? run.market ?? 'auto';
  return { market, guidance: marketGuide[market], ...(market === 'mixed' && { tob: marketGuide.tob, toc: marketGuide.toc }),
    ...(plan && { audiences: plan.audiences }),
    priority: 'Preserve working project integrations first. Prefer compatible mature SDKs and reviewed modules. Check license, maintenance, versions and lockfiles. Never download arbitrary templates or add features because of a market tag.' };
}

export const discoveryModules = 'Label each clear brief.audiences[] with market tob or toc, independently for mixed products. ' +
  'On v2 features set modules to the applicable IDs below, [] for unrelated behavior (including marketing, simulation or explicitly excluded features). ' +
  'Describe each listed decision under feature.decisions, ask if unresolved and justify na when inapplicable. Reuse established answers. ' +
  JSON.stringify(Object.fromEntries(moduleIds.map(id => [id, registry[id].decisions])));
