// A preflightable v2 example for a paid team gallery, a private consumer feed,
// or both in one product. This file has no dependency on the worker or providers.
export function gallery(market = 'mixed', { shareLinks = false } = {}) {
  if (!['tob', 'toc', 'mixed'].includes(market)) throw new Error('Unknown gallery audience');
  const audiences = [], flows = [], sentences = [], rules = [], links = [];
  function audience(id, name, tag) {
    audiences.push({ id, name, market: tag, needs: [] });
    return (action, title, module, kind, decisions, expected, edge, entity) => {
      const actor = audiences.at(-1);
      actor.needs.push(title);
      const feature = id + '-' + action;
      const page = { id: feature, route: '/' + id + '/' + action, states: ['default', 'success', 'error'] };
      const fields = Object.fromEntries(Object.entries(decisions).map(([key, value]) => [key, { source: 'confirmed', value }]));
      flows.push({ id: 'flow-' + feature, platform: 'web', audienceId: id, trigger: name + '打开' + title + '页',
        steps: [title], success: expected, edgeCases: [edge],
        features: [{ id: feature, title, kind, modules: [module], needs: [actor.needs.length], steps: [1], edges: [1],
          expected, page, decisions: fields }] });
      sentences.push(name + title + '，' + [...Object.values(decisions), expected, edge].join('，') + '。');
      const targets = Object.keys(fields).map(key => feature + '.' + key);
      links.push({ source: 'idea-' + sentences.length, targets }, { source: 'prd-' + sentences.length, targets: [feature] });
      rules.push({ feature, entity, access: { [id]: 'allow' }, exceptions: [{ edge: 1, expected: edge }],
        effects: kind === 'access' ? {} : { [entity]: 'write' } });
    };
  }
  const login = add => add('login', '邮箱验证码登录', 'auth', 'action', {
    identity: '仅限已有账号使用邮箱一次性验证码', duplicates: '每个验证码仅可使用一次', failure: '过期后提示重新获取',
  }, '进入自己的相册', '过期验证码不能创建会话', 'session');
  const upload = (add, owner, readers) => add('upload', '上传私密图片', 'storage', 'upload', {
    permission: owner + '可上传', limits: '仅限五兆以内的 JPEG', duplicates: '同一上传请求只入库一次',
    failure: '上传失败可以重试', retention: '原图和缩略图保留至主动移除', visibility: readers + '可读取原图和缩略图',
    revocation: '撤销授权后下一次读取立即失效',
  }, '相册新增一张照片', '超限时不写入文件并提示大小限制', 'photo');
  const openLink = (add, recipient) => add('link', '打开定向分享链接', 'share-link', 'access', {
    permission: '接收人登录后必须仍有照片访问权', visibility: '仅显示链接指向的照片',
    denial: '无权时隐藏图片和元数据', 'link-recipient': recipient,
    'link-expiry': '签发一小时后失效，撤销后下一次请求立即失效',
  }, '接收人看到分享的照片', '撤销后重开旧链接看不到图片和标题', 'photo');
  if (market !== 'toc') {
    const team = audience('team', '团队管理员', 'tob');
    login(team);
    team('invite', '邀请团队成员', 'organization', 'action', {
      membership: '管理员只能邀请本团队读者，移除后立即失去访问权限',
      duplicates: '每个邮箱在当前团队最多一条有效邀请', failure: '发送失败显示重试',
    }, '管理员看到待接受的邀请', '已有成员不会重复收到邀请', 'invitation');
    team('subscribe', '购买团队订阅', 'billing', 'action', {
      payer: '管理员代表团队付款，权益归团队', entitlement: '支付成功后生效，扣款失败不发放权益，退款或取消生效时立即收回',
      duplicates: '同一订单只创建一次结账会话', failure: '支付失败提示重新结账',
    }, '仅当前团队获得付费上传额度', '支付失败不增加额度', 'subscription');
    upload(team, '有付费额度的本团队管理员', '本团队当前成员');
    if (shareLinks) openLink(team, '指定的本团队当前成员');
  }
  if (market !== 'tob') {
    const person = audience('person', '个人用户', 'toc');
    login(person);
    upload(person, '本人', '本人和已批准且未拉黑的关注者');
    if (shareLinks) openLink(person, '指定的已批准且未拉黑的关注者');
    person('feed', '查看私密关注流', 'social', 'access', {
      permission: '仅允许本人或已批准的关注者访问', visibility: '关注流只展示当前有权读取的已发布图片',
      denial: '未授权时隐藏内容并提示无权访问', relationship: '取消关注或任一方拉黑后，列表、详情和原图立即不可访问',
    }, '按发布时间倒序显示可见图片', '待批准的关注者不能读取图片', 'feed');
  }
  for (const rule of rules) for (const actor of audiences) rule.access[actor.id] ??= 'deny';
  return { market, platforms: ['web'], idea: sentences.join(''), productMarkdown: sentences.join('\n'),
    brief: { version: 2, audiences, flows, assurance: { version: 1, links, rules } } };
}
