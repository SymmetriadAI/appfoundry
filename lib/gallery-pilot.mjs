import { gallery } from '../protocol/gallery.example.mjs';
import { STAGE_IDS, DEFAULT_MODEL } from './catalog.mjs';
import { sourceLedger } from './assurance.mjs';
import { galleryRules } from './gallery-rules.mjs';

const setup = [
  '本次为可独立启动的双语 Web 应用试点，以中文为默认语言，使用无障碍且可在手机操作的产品界面，无营销页',
  '生成真实服务端、持久化数据、浏览器会话和私有图片字节，真实生产配置支持 Supabase Auth 邮箱验证码和私有 Storage',
  '无密钥的本地模式用 Node 内置 SQLite、私有磁盘和有过期时间且只能消费一次的随机验证码，提供仅限本机的命令行收件箱，验证码不得出现在 Web 响应中',
  '本地提供初始化命令、多个独立测试账号与作品样本，允许不配置外部服务完成全部主流程，生产环境禁止本地收件箱和测试付款入口',
  '用随项目提供的 appfoundry-kit/v1 内置模块实际执行业务逻辑，生产入口使用相对路径静态导入，记录环境变量名和验收命令',
  '验收环境为 Node 24 Linux 与 Playwright 1.61.1，精确锁定 playwright 依赖版本 1.61.1 并用 npm 锁文件，离线执行所有业务测试，外部服务只在测试传输边界使用确定性响应',
];

function extend(brief, flow, id, title, module, kind, decisions, success, edge, entity) {
  const actor = brief.audiences[0];
  actor.needs.push(title);
  flow.steps.push(title);
  flow.edgeCases.push(edge);
  const feature = { id, title, kind, modules: [module], expected: success, page: { ...flow.features[0].page },
    needs: [actor.needs.length], steps: [flow.steps.length], edges: [flow.edgeCases.length],
    decisions: Object.fromEntries(Object.entries(decisions).map(([key, value]) => [key, { source: 'confirmed', value }])) };
  flow.features.push(feature);
  brief.assurance.rules.push({ feature: id, entity, access: { [actor.id]: 'allow' },
    exceptions: [{ edge: flow.edgeCases.length, expected: edge }], effects: kind === 'access' ? {} : { [entity]: 'write' } });
  return { text: [title, ...Object.values(decisions), success, edge].join('，'), targets: Object.keys(decisions).map(k => id + '.' + k) };
}

// Merge the two checked specifications. Shared setup sentences occur once,
// while their source links retain targets from both sides.
function mixedPilot(playwright, options) {
  const pilots = ['tob', 'toc'].map(market => galleryPilot(market, playwright, options));
  const brief = { version: 2, audiences: [], flows: [], assurance: { version: 1, rules: [], links: [], industry: {} } };
  const sources = { idea: new Map(), prd: new Map() };
  function link(kind, text, targets) {
    const index = sources[kind];
    if (!index.has(text)) index.set(text, new Set());
    for (const target of targets) index.get(text).add(target);
  }
  for (const pilot of pilots) {
    const { audiences, flows, assurance } = pilot.brief;
    brief.audiences.push(...audiences);
    brief.flows.push(...flows);
    brief.assurance.rules.push(...assurance.rules);
    Object.assign(brief.assurance.industry, assurance.industry);
    const ledger = new Map(sourceLedger(pilot, pilot.productMarkdown).map(item => [item.id, item]));
    for (const { source, targets } of assurance.links) {
      const { kind, text } = ledger.get(source);
      link(kind, text, targets);
    }
    const [actor, other] = pilot.market === 'tob' ? ['team', 'person'] : ['person', 'team'];
    for (const rule of assurance.rules) {
      rule.access[other] = 'deny';
      const privateMedia = ['team-read', 'team-upload'].includes(rule.feature);
      const given = ['sign-in-both-contexts', 'open-' + rule.feature, 'switch-to-' + other];
      if (privateMedia) given.push('grant-personal-follow-only');
      (rule.journeys ??= []).push({ id: 'switch-context', actor, given, event: 'replay-' + rule.feature,
        outcome: 'deny', effects: {}, facts: { inherited: false, 'foreign-writes': 0, ...(privateMedia && { 'private-bytes': 0 }) } });
      rule.checks['risk-shared-account'] = ['journey:switch-context:inherited', 'journey:switch-context:foreign-writes'];
      if (privateMedia) rule.checks['risk-private-media'] = ['journey:switch-context:private-bytes'];
    }
  }
  for (const kind of Object.keys(sources)) {
    link(kind, '同一账号可切换团队和个人空间，切换后拒绝旧页面操作，个人关注关系不能授权团队资源，原图和预览不得跨空间泄露。',
      brief.assurance.rules.map(rule => rule.feature));
    let sequence = 0;
    for (const targets of sources[kind].values()) brief.assurance.links.push({ source: kind + '-' + ++sequence, targets: [...targets] });
  }
  return { market: 'mixed', platforms: ['web'], brief,
    idea: [...sources.idea.keys()].join(''), productMarkdown: [...sources.prd.keys()].join('\n') };
}

// Isolated benchmark inputs. These change neither the public example nor any existing run.
export function galleryPilot(market, playwright = '1.61.1', options) {
  if (!/^\d+\.\d+\.\d+$/.test(playwright)) throw new Error('Use a pinned Playwright release');
  if (market === 'mixed') return mixedPilot(playwright, options);
  if (!['tob', 'toc'].includes(market)) throw new Error('Choose tob, toc or mixed');
  const input = gallery(market, options);
  const { brief } = input;
  const team = market === 'tob';
  const flow = suffix => brief.flows.find(f => f.id.endsWith('-' + suffix));
  const additions = [];
  function action(where, id, title, module, decisions, success, edge, entity) {
    additions.push(extend(brief, flow(where), id, title, module, 'action', decisions, success, edge, entity));
  }
  if (team) {
    brief.audiences[0].name = '团队用户（管理员和受邀读者）';
    action('invite', 'team-create', '创建团队工作区', 'organization', {
      membership: '登录用户创建后是该工作区管理员，其他团队权限不可继承', duplicates: '相同请求只建立一个团队', failure: '失败后保留输入重试',
    }, '进入新建的独立团队，可切换当前团队', '未登录无法建团队', 'workspace');
    action('invite', 'team-accept', '受邀读者接受邀请', 'organization', {
      membership: '仅匹配已验证邮箱的受邀者能加入为读者', duplicates: '接受邀请只能生效一次', failure: '失效邀请提示重新邀请',
    }, '读者看到本团队相册', '错误邮箱或过期邀请不能加入', 'member');
    action('invite', 'team-revoke', '管理员移除本团队读者', 'organization', {
      membership: '管理员只能移除本团队读者，撤销后所有会话下次请求立即拒绝', duplicates: '重复撤销不产生新变更', failure: '失败提示刷新成员列表',
    }, '成员消失，原有文件仍在', '跨团队移除或读者自行提权被拒绝', 'member');
    additions.push({ text: '订阅真实接入 Stripe Checkout 与原始请求体验签，按客户同步权威状态，验证重复、乱序、退款及失败重试，在本地提供明确标识的可操作沙盒结账且经同样的授权和事件处理，不能产生真实费用',
      targets: ['team-subscribe'] });
  } else {
    action('feed', 'person-request', '申请关注其他作者', 'social', {
      relationship: '申请进入待批准，不能立即查看对方私密作品', duplicates: '每对账号最多一个待批准申请', failure: '不可关注时不暴露资料',
    }, '本人看到待审批状态', '拉黑关系禁止申请', 'relationship');
    action('feed', 'person-approve', '作者批准关注', 'social', {
      relationship: '仅被申请者能够批准当前代次的请求，双方独立关注，批准后仅发送一条通知', duplicates: '重复批准成功且不重复通知', failure: '旧申请已撤回时刷新并保留重新申请的新代次，不能同时提示重试',
    }, '获批关注者能看到作品', '第三人批准无效', 'relationship');
    action('feed', 'person-unfollow', '取消关注', 'social', {
      relationship: '只能取消自己的关注，之后立即失去读取权限', duplicates: '重复取消不改变其他关系', failure: '失败后重读状态',
    }, '关注流与详情均无此作者作品', '匿名取消不改变关系', 'relationship');
    action('feed', 'person-block', '拉黑并中止通知', 'social', {
      relationship: '任一方拉黑后双向停止可见与通知，已有关注失效', duplicates: '重复拉黑无重复副作用', failure: '失败后显示实际关系',
    }, '跨会话、分页与旧链接均不可见', '拉黑后重新申请不触发通知', 'relationship');
    additions.push({ text: '上传时附图文描述并发布到自己的私密相册，关注流按时间和稳定游标分页，关系变动即时生效，站内通知不泄露受限内容',
      targets: ['person-upload', 'person-feed'] });
  }
  additions.push(extend(brief, flow(team ? 'upload' : 'feed'), team ? 'team-read' : 'person-read',
    '浏览相册并打开私密原图与缩略图', 'storage', 'access', {
      permission: team ? '本团队当前成员可读' : '本人或获批且未拉黑的关注者可读',
      visibility: '列表、详情、缩略图和原图同一授权规则', denial: '返回拒绝且不泄露字节或元数据',
      revocation: '权限移除后旧地址下次请求立即失效，禁止公开链接和长期客户端缓存',
    }, '可在应用内读到正确图片及作品详情', '未授权的旧链接无内容', 'photo'));
  if (options?.shareLinks) additions.push({
    text: '定向分享链接使用内置服务端和 PostgreSQL 迁移，本地以 PGlite 验证受限角色的策略和到期撤销，React 使用定向分享组件，验收通过本机真实 HTTP 接口检查原图字节和授权记录',
    targets: [flow('link').features[0].id],
  });
  for (const [i, entry] of setup.entries()) {
    const targets = [flow('login').features[0].id];
    if (i === 1) targets.push(flow('upload').features[0].id);
    const text = entry.replaceAll('1.61.1', playwright);
    additions.push({ text: options?.shareLinks ? text.replace('Node 内置 SQLite', 'PGlite') : text, targets });
  }
  const count = sourceLedger(input, input.productMarkdown).filter(s => s.kind === 'idea').length;
  for (const [i, { text, targets }] of additions.entries()) {
    input.idea += text + '。';
    input.productMarkdown += '\n' + text + '。';
    for (const prefix of ['idea-', 'prd-']) brief.assurance.links.push({ source: prefix + (count + i + 1), targets });
  }
  galleryRules(brief, team);
  return input;
}

export async function galleryRequest(controller, market, { model = DEFAULT_MODEL.model, effort = 'medium', playwright, shareLinks = false } = {}) {
  const input = galleryPilot(market, playwright, { shareLinks });
  const assessed = await controller.assess_requirements(input);
  if (!assessed.readyForReview) throw new Error(JSON.stringify(assessed.questions));
  return { title: market === 'mixed' ? '团队与个人私密相册' : market === 'tob' ? '光屿 · 团队付费图库' : '映迹 · 私密图文社区',
    idea: input.idea, platforms: input.platforms, market, maxRepairs: 3,
    models: Object.fromEntries(STAGE_IDS.map(id => [id, { model, effort }])),
    spec: { brief: input.brief, productMarkdown: input.productMarkdown, approvedDigest: assessed.digest } };
}
