import assert from 'node:assert/strict';
import { test } from 'node:test';
import auth from '../lib/modules/auth.mjs';
import organization from '../lib/modules/organization.mjs';
import billing from '../lib/modules/billing.mjs';
import { composeModules } from '../lib/modules/registry.mjs';

test('composition rejects missing or cyclic edges before the selected subset can hide them', () => {
  assert.throws(() => composeModules([auth, auth]), /Duplicate dependency node/);
  assert.throws(() => composeModules([organization]), /Unknown dependency: auth/);
  assert.throws(() => composeModules([{ ...auth, after: ['organization'] }, organization]), /cycle/);
  assert.throws(() => composeModules([{ ...auth, after: ['auth', 'auth'] }]), /Duplicate dependency/);
  assert.throws(() => composeModules([auth, { ...billing, after: [] }]), /Invalid combination: team-billing/);
});

test('overlapping decisions, assets and risk IDs cannot silently replace approved behavior', () => {
  const combine = additions => composeModules([auth, { ...organization, ...additions }, billing]);
  const identity = { ...auth.decisions.identity, question: '谁批准成员加入？' };
  assert.throws(() => combine({ decisions: { identity } }), /Conflicting decision/);
  assert.throws(() => combine({ kit: billing.kit }), /Duplicate kit asset/);
  for (const id of ['billing', 'shared-account', 'team-billing']) {
    assert.throws(() => combine({ combinations: [{ id, with: ['auth'], risk: organization.risk }] }), /Duplicate risk/);
  }
  for (const id of ['constructor', '../outside']) assert.throws(() => composeModules([{ ...auth, id }]));
  assert.throws(() => combine({ kit: { ...organization.kit, assets: ['../secret.sql'] } }));
});

test('market scenarios preserve evidence and cannot shadow shared or automatic probes', () => {
  const shared = structuredClone(auth.scenarios.shared);
  const compose = event => composeModules([{ ...auth, parts: {}, scenarios: { shared, toc: [event] } }]);
  assert.throws(() => composeModules([{ ...auth, scenarios: { shared, toc: [['replay', 'deny', { sessions: 0 }]] } }]),
    /Invalid HTTP observer for auth.sessions/);
  assert.throws(() => compose(shared[0]), /Duplicate auth event/);
  assert.throws(() => compose(['cross-context', 'deny', { 'authority-inherited': true }]), /Duplicate auth event/);
  assert.throws(() => compose(['replayed-code', 'deny', {}]));
  const catalog = compose(['replayed-code', 'deny', { sessions: 0 }]);
  const target = catalog.byId.auth.scenarios;
  shared[0][2].authenticated = true;
  assert.equal(target.shared[0][2].authenticated, false);
  assert.throws(() => { target.toc[0][2].sessions = 1; }, TypeError);
  assert.equal(catalog.byId.auth.decisions.identity, auth.decisions.identity.question);
});
