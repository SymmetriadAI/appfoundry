import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesRecipient } from './share-link.mjs';

test('a recipient link cannot cross accounts, namespaces or the validity boundary', () => {
  const principal = { actorId: 'member', ownerKind: 'organization', ownerId: 'same-id' };
  const grant = { recipient: 'member', owner_kind: 'organization', owner_id: 'same-id', revoked_at: null, unexpired: true };
  assert.equal(matchesRecipient(principal, grant), true);
  for (const change of [{ recipient: 'other' }, { owner_kind: 'user' }, { owner_id: 'other' },
    { revoked_at: 'now' }, { unexpired: false }]) {
    assert.equal(matchesRecipient(principal, { ...grant, ...change }), false);
  }
});
