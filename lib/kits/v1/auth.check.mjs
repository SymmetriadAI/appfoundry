import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emailCode, verifyEmailCode, requireUser } from './auth.mjs';

test('auth rejects missing or expired credentials and requires a verified session', async () => {
  const client = { auth: {
    signInWithOtp: async options => ({ data: options }),
    verifyOtp: async () => ({ data: { user: { id: 'member' } } }),
    getUser: async () => ({ error: new Error('expired'), data: { user: { id: 'stale' } } }),
  } };
  const input = { email: 'member@example.test', token: '235711' };
  assert.equal((await emailCode(client, input)).options.shouldCreateUser, false);
  await assert.rejects(verifyEmailCode(client, input), /incomplete/);
  await assert.rejects(requireUser(null, ''), /Sign-in required/);
  await assert.rejects(requireUser(client, 'expired'), /Sign-in required/);
});
