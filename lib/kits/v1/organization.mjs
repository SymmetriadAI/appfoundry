// Evaluate inside the transaction that reads current membership and applies the write.
// Supply identities and role lists from trusted server state, never from request claims.
function valid(id) {
  return typeof id === 'string' && id.trim().length > 0;
}

export function requireMember(member, { actorId, organizationId, roles }) {
  if (!valid(actorId) || !valid(organizationId) || member?.userId !== actorId ||
      member.organizationId !== organizationId || member.status !== 'active' ||
      !valid(member.role) || !Array.isArray(roles) || !roles.includes(member.role)) {
    throw new Error('Membership required');
  }
  return member;
}

// Persist the returned pair together using a conditional pending -> accepted write,
// a unique (organizationId, userId) constraint and no role overwrite for existing members.
export function acceptInvitation(invite, { actorId, verifiedEmail, organizationId, roles }, now = Date.now()) {
  if (!valid(actorId) || !valid(verifiedEmail) || !valid(organizationId) ||
      !valid(invite?.id) || invite.status !== 'pending' || invite.organizationId !== organizationId ||
      !valid(invite.role) || !Array.isArray(roles) || !roles.includes(invite.role) ||
      !valid(invite.email) || invite.email.trim().toLowerCase() !== verifiedEmail.trim().toLowerCase() ||
      !Number.isFinite(now) || !Number.isFinite(invite.expiresAt) || invite.expiresAt <= now) {
    throw new Error('Invitation unavailable');
  }
  return {
    invite: { ...invite, status: 'accepted', acceptedBy: actorId, acceptedAt: now },
    member: { organizationId, userId: actorId, role: invite.role, status: 'active' },
  };
}
