import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uploadPrivate, downloadPrivate } from './storage.mjs';

test('storage rejects unsafe object paths and oversized uploads, rechecks every read', async () => {
  let allowed = true;
  const file = new Blob(['data'], { type: 'image/png' });
  const target = { ownerKind: 'organization', scopeId: '42', objectId: 'first', bucket: 'private', file, types: [file.type], maxBytes: 4 };
  const client = { storage: { from: () => ({
    upload: async (path, body, opts) => ({ data: { path, body, opts } }),
    download: async () => allowed ? { data: file } : { error: new Error('Denied') },
  }) } };
  await assert.rejects(uploadPrivate(client, { ...target, objectId: '../escape' }), /identity/);
  await assert.rejects(uploadPrivate(client, { ...target, maxBytes: 3 }), /rejected/);
  await assert.rejects(downloadPrivate(client, { ...target, ownerKind: undefined }), /owner kind/);
  const team = await uploadPrivate(client, target);
  const person = await uploadPrivate(client, { ...target, ownerKind: 'user' });
  assert.equal(team.opts.upsert, false);
  assert.equal(team.path, 'organization/42/first');
  assert.equal(person.path, 'user/42/first');
  assert.equal(await downloadPrivate(client, target), file);
  allowed = false;
  await assert.rejects(downloadPrivate(client, target), /Denied/);
});
