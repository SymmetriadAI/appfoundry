// Match human-written requirements, not serialized property names or test IDs.
export function designQuery(product, brief, pages = []) {
  const parts = [product];
  for (const audience of brief?.audiences ?? []) parts.push(audience.name, ...(audience.needs ?? []));
  for (const flow of brief?.flows ?? []) parts.push(flow.trigger, ...(flow.steps ?? []), flow.success);
  for (const page of pages) parts.push(page.title, page.primaryFocalPoint, page.primaryAction);
  return parts.filter(Boolean).join('\n');
}

const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[-_\t ]+/g, ' ');
const exclusion = /(?:无(?!障碍|线|限|缝|人机|边|损|印)(?:需)?|不需要|不是|不含|不做|不包括|不要|不提供|不支持|不接入|不启用|没有|不使用|避免|禁用|排除|不采用|不允许|无需设计|不涉及|不做任何|不希望|不添加|不加|禁止|\b(?:no|without|not|avoid|exclude|excluding|do not use|don't use)\b)\s*(?:(?:创建|提供|做|制作|独立|对外|营销|宣传|品牌|产品|公开|使用|任何|额外|真实|实际|在线|线上|联网|第三方|的|一个|设计|单独|建设|开发|新增|显示|包含|[、和或及]|(?:a|an|the|any|new|real|actual|online|live|public|standalone|separate|marketing|promotional|brand|using|building|include|need|and|or)\b)\s*)*$/i;

export function termMatcher(query) {
  const text = normalize(query);
  // Carry an exclusion through a short list of nouns, e.g. 不含登录、支付或联网.
  const excludedList = /(?:无需|不需要|不含|不包括|不做|不要|不提供|不支持|无(?!障碍|线|限|缝|人机|边|损|印)|\b(?:without|no|exclude)\b)\s*(?:[\p{L}\d ]{1,18}(?:、|或|和|\s(?:or|and)\s)){1,5}\s*$/iu;
  // Test boundaries for Latin words while allowing terms embedded in Chinese.
  return term => {
    const key = normalize(term).trim();
    if (!key) return 0;
    let result = 0;
    for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + key.length)) {
      if (/^[a-z0-9]/.test(key) && /[a-z0-9]/.test(text[i - 1] ?? '')) continue;
      if (/[a-z0-9]$/.test(key) && /[a-z0-9]/.test(text[i + key.length] ?? '')) continue;
      const prefix = text.slice(Math.max(0, i - 64), i);
      if (exclusion.test(prefix) || excludedList.test(prefix) || /^(?:\s*(?:is )?(?:not (?:needed|required|included)|out of scope)|\s*(?:不在范围内|不在本次范围))/.test(text.slice(i + key.length, i + key.length + 28))) {
        result = -1;
      } else return 1;
    }
    return result;
  };
}

// Public access alone says nothing about the purpose of a page. A public
// homepage can be the working search form, calendar or catalog itself.
const landingTerms = ['落地页', '着陆页', '官网', '介绍页', '营销页', '宣传页', 'landing page',
  'marketing page', 'marketing site', 'marketing homepage', 'marketing home page',
  'promotional homepage', 'promotional home page', 'brand homepage', 'brand home page'];
export function designSurfaces(query) {
  // Treat an excluded list such as “no landing page or marketing site” as one mention.
  const scope = query.replace(/(?:落地页|着陆页|介绍页|官网|营销页|宣传页|landing[ -]page|marketing (?:site|page))(?:(?:[、和或及]| and | or )\s*(?:落地页|着陆页|介绍页|官网|营销页|宣传页|landing[ -]page|marketing (?:site|page)))+/gi, '落地页');
  const match = termMatcher(scope);
  if (!landingTerms.some(term => match(term) > 0)) return ['product'];
  const mixed = ['产品端', '应用端', '登录后', '管理后台', '后台管理', 'app shell', 'signed in', 'product ui',
    'admin dashboard', 'authenticated workspace'].some(term => match(term) > 0)
    || /(?:和|与|及|以及|并|、)\s*(?:内部|独立)?(?:工作台|后台|产品界面)|(?:工作台|后台|产品界面)(?:和|与|及|以及|、)(?:公开)?(?:官网|落地页|营销页)|\band (?:an? )?(?:workspace|dashboard)\b/i.test(query);
  return mixed ? ['landing', 'product'] : ['landing'];
}

export function prefersStatic(query) {
  const match = termMatcher(query);
  return ['动画', '动效', '动态效果', '转场', 'animation', 'animations', 'motion'].some(term => match(term) < 0)
    || ['完全静态', '纯静态页面', '保持静态', 'static only', 'static page only'].some(term => match(term) > 0);
}

const targets = {
  landing: /落地页|着陆页|官网|公开页|介绍页|营销页|宣传页|\b(?:landing[- ]page|marketing (?:site|page)|home ?page|public site)\b/i,
  product: /工作台|仪表盘|控制台|管理端|后台|登录后|产品端|应用端|产品界面|\b(?:workbench|workspace|dashboard|admin panel|product ui|signed[- ]in|app shell)\b/i,
};
const everywhere = /全站|所有页面|整站|全局|全产品|\b(?:site[- ]?wide|everywhere|globally|all (?:pages|screens|views))\b/i;

// Preserve the subject through a comma ("官网，滚动淡入"), but never
// inherit it into a separate answer, bullet or sentence.
export function surfaceText(input, surface, { explicit = false } = {}) {
  const selected = [];
  for (const sentence of input.split(/[。！？\n.!?；;]+/)) {
    let scope;
    for (const part of sentence.split(/[,，]|(?:但是?|而|同时|\b(?:but|while|whereas)\b)\s*/i)) {
      const landing = targets.landing.test(part), product = targets.product.test(part);
      if (everywhere.test(part) || (landing && product)) scope = 'both';
      else if (landing || product) scope = landing ? 'landing' : 'product';
      if (scope === 'both' || scope === surface || (!explicit && !scope)) selected.push(part);
    }
  }
  return selected.join('\n');
}

export function declinesLibrary(query) {
  const match = termMatcher(query);
  return ['素材库', '设计库', '参考库', '风格库', 'design library', 'reference library'].some(term => match(term) < 0);
}
