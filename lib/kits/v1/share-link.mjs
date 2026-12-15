import { createHash, randomBytes } from 'node:crypto';

const digest = token => createHash('sha256').update(token).digest('hex');
const valid = value => typeof value === 'string' && value.trim().length > 0;
function requireContext({ actorId, ownerId, ownerKind }) {
  if (!valid(actorId) || !valid(ownerId) || !['user', 'organization'].includes(ownerKind)) {
    throw new Error('Invalid principal');
  }
}

// Use a fresh server transaction and trusted identity per call. authorize
// must check the current resource and tenant/relationship, even on replay.
export async function issueRecipientLink(tx, principal, { recipient, resourceId, expiresAt }, authorize) {
  requireContext(principal);
  if (!valid(recipient) || !valid(resourceId) || !Number.isSafeInteger(expiresAt) ||
      await authorize(tx, principal, { action: 'issue', recipient, resourceId }) !== true) {
    throw new Error('Link unavailable');
  }
  const token = randomBytes(32).toString('base64url');
  const { rows } = await tx.query(`insert into af_links.grants
    (digest, issuer, recipient, owner_kind, owner_id, resource_id, expires_at)
    select $1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0)
    where to_timestamp($7 / 1000.0) > statement_timestamp() returning digest`,
  [digest(token), principal.actorId, recipient, principal.ownerKind, principal.ownerId, resourceId, expiresAt]);
  if (!rows.length) throw new Error('Link unavailable');
  return token;
}

export function matchesRecipient(principal, grant) {
  requireContext(principal);
  return grant?.recipient === principal.actorId && grant.owner_id === principal.ownerId &&
    grant.owner_kind === principal.ownerKind && grant.revoked_at === null && grant.unexpired === true;
}

export async function openRecipientLink(tx, principal, token, authorize) {
  requireContext(principal);
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const key = digest(token);
  await tx.query("select set_config('af.link', $1, true)", [key]);
  const { rows: [grant] } = await tx.query(`select recipient, owner_id, owner_kind, revoked_at, resource_id,
    expires_at > statement_timestamp() as unexpired from af_links.grants where digest=$1`, [key]);
  if (!matchesRecipient(principal, grant)) return null;
  const resourceId = grant.resource_id;
  return await authorize(tx, principal, { action: 'read', resourceId }) === true ? resourceId : null;
}

export async function revokeRecipientLink(tx, principal, token) {
  requireContext(principal);
  if (!valid(token)) return false;
  const result = await tx.query(`update af_links.grants set revoked_at = statement_timestamp()
    where digest=$1 and issuer=$2 and owner_kind=$3 and owner_id=$4 and revoked_at is null returning digest`,
  [digest(token), principal.actorId, principal.ownerKind, principal.ownerId]);
  return result.rows.length === 1;
}
