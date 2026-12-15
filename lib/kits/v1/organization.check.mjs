import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireMember, acceptInvitation } from './organization.mjs';

test('organization checks the invitation recipient, expiry, role and current tenant', () => {
  const request = { actorId: 'u', organizationId: 'team', roles: ['editor'], verifiedEmail: 'u@example.test' };
  const input = { id: 'invite', organizationId: 'team', email: request.verifiedEmail, status: 'pending', role: 'editor', expiresAt: 10 };
  const { member, invite } = acceptInvitation(input, request, 9);
  assert.equal(requireMember(member, request), member);
  assert.throws(() => acceptInvitation(invite, request, 9));
  assert.throws(() => acceptInvitation(input, request, 10));
  assert.throws(() => acceptInvitation(input, { ...request, verifiedEmail: 'v@example.test' }, 9));
  for (const change of [{ organizationId: 'other' }, { userId: 'v' }, { status: 'removed' }, { role: 'reader' }]) {
    assert.throws(() => requireMember({ ...member, ...change }, request));
  }
});
