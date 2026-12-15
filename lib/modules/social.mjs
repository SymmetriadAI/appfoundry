export default {
  id: 'social', label: { 'zh-CN': '社交关系', en: 'Social relationships' },
  after: ['auth', 'storage'], terms: ['拉黑', '关注申请', '批准关注', '关注用户', '取消关注', '关注流', '私密账号', '私密账户', 'follow request', 'private account', 'block user', 'followers only'],
  decisions: {
    relationship: { question: '哪些关系允许查看和互动，取消关注或拉黑后哪些入口应立即失效？', label: { 'zh-CN': '关系与隐私', en: 'Relationships and privacy' } },
  },
  provider: 'Postgres relationship tables, unique edges and a shared visibility policy for every read path.',
  exports: 'canViewPost, visibleFeed',
  test: 'Check an unrelated viewer, approved follower and revoked relationship across feed, detail and media. Check pagination and blocked notifications when in scope.',
  risk: 'Change the relationship in another session. Recheck old actions and the opposite direction.',
  profiles: ['follow-approval'],
  kit: { mutation: ['return posts.filter(', 'return [].filter('] },
  parts: {
    adapter: { visible: 'success' },
    ui: 'FollowForm({relationship: none|pending|approved, update(action), labels: request/withdraw/unfollow})',
    migration: 'Directional af_social.relations with independent block flags.',
    policy: 'Read only the personal viewer’s active approved relations.',
  },
  scenarios: { shared: [
    ['unrelated-private-read', 'deny', { visible: false }],
    ['revoked-private-read', 'deny', { visible: false }],
  ] },
};
