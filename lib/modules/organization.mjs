export default {
  id: 'organization', label: { 'zh-CN': '组织与成员', en: 'Organizations and members' },
  after: ['auth'], terms: ['多租户', '组织成员', '团队成员', '邀请成员', '团队邀请', '工作区成员', '租户隔离', 'workspace membership', 'tenant isolation', 'invite members', 'team members', 'multi tenant'],
  decisions: {
    membership: { question: '成员在哪个组织拥有哪些权限，移除成员后何时撤销访问？', label: { 'zh-CN': '成员权限', en: 'Member permissions' } },
  },
  provider: 'Current membership in Postgres with tenant-scoped queries and RLS, or the existing organization provider.',
  exports: 'requireMember, acceptInvitation',
  test: 'Use two organizations and different roles. Reject a cross-organization operation and a removed member. Check stored records and side effects.',
  risk: 'Switch tenant or remove membership while the old session is still open. Check both tenants.',
  kit: { mutation: ["status: 'accepted'", "status: 'pending'"] },
  parts: {
    adapter: { 'other-tenant-changed': 'changed:otherTenant', 'protected-action': 'changed:writes' },
    ui: 'InviteForm({roles:[{id,label}], invite(email, role), labels: email/role/invite})',
    migration: 'Memberships and single-use invitations under af_organization.',
    policy: 'Current membership for the authenticated user in the active organization.',
  },
  scenarios: { shared: [
    ['cross-organization', 'deny', { 'other-tenant-changed': false }],
    ['removed-member', 'deny', { 'protected-action': false }],
  ] },
};
