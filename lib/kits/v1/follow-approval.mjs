// Worker-owned. The project supplies only an isolated application driver.
// Ids are opaque nonempty strings. Keep private row values out of diagnostics.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const equal = (a, b, reason) => assert(isDeepStrictEqual(a, b), reason);
const validId = id => typeof id === 'string' && id.trim().length > 0;

async function read(driver) {
  // Copy observations before any further action, even for mutable in-process stores.
  const state = structuredClone(await driver.read());
  for (const rows of [state.forward, state.reverse]) {
    assert(Array.isArray(rows) && rows.length <= 1 && rows.every(r =>
      validId(r.id) && ['pending','approved'].includes(r.state)), 'Invalid or duplicate active follow');
  }
  assert(Array.isArray(state.notices) && state.notices.every(validId), 'Missing approval notification ids');
  assert(typeof state.readable === 'boolean' && Array.isArray(state.blocks) &&
    Array.isArray(state.untouched), 'Missing follow snapshot or access observation');
  return state;
}

async function webApprove(ui, id) {
  // The driver subscribes to the app's real transport before we click.
  const [result] = await Promise.all([ui.observe(), ui.button.click()]);
  equal(result.requestId, id, 'Button submitted the wrong request generation');
  assert(['accept','reject'].includes(result.outcome), 'Unexpected browser response');
  const locator = ui.feedback[result.outcome];
  await locator.waitFor({ state: 'visible' });
  // Include both status and error surfaces. Checking a positive locator alone
  // would allow a second visible retry instruction to contradict the outcome.
  for (const [key, other] of Object.entries(ui.feedback)) {
    if (key !== result.outcome) equal(await other.filter({ visible: true }).count(), 0, 'Conflicting approval feedback');
  }
  return { ...result, locator, feedback: locator === ui.feedback.accept ? 'approved' : 'stale' };
}

export async function openApproval(driver, { layer, input }) {
  const ids = [];
  let ui;
  async function setup(action) {
    if (action.startsWith('reverse-')) {
      const initial = await read(driver);
      equal([initial.forward, initial.reverse, initial.notices, initial.blocks, initial.readable],
        [[], [], [], [], false], 'Approval requires a fresh private relationship');
      const reverse = action.slice(8);
      if (reverse !== 'none') await driver.request('reverse');
      const row = (await read(driver)).reverse[0];
      if (reverse !== 'none') equal(row?.state, 'pending', 'Missing reverse request');
      if (reverse === 'approved') equal(await driver.approve('requester', row.id), 'accept', 'Reverse setup failed');
      const current = (await read(driver)).reverse[0];
      equal(current?.state ?? 'none', reverse, 'Wrong reverse relationship');
    } else if (action === 'request') {
      await driver.request('forward');
      const row = (await read(driver)).forward[0];
      assert(row?.state === 'pending' && !ids.includes(row.id), 'Expected a new pending request id');
      ids.push(row.id);
    } else if (action === 'open-queue') {
      ui = await driver.openQueue();
      await ui.button.waitFor({ state: 'visible' });
      assert(ui.feedback?.accept && ui.feedback.reject && ui.feedback.retry,
        'Provide success, stale and retry feedback locators');
      for (const locator of Object.values(ui.feedback)) {
        equal(await locator.filter({ visible: true }).count(), 0, 'Pre-existing approval feedback');
      }
    } else if (action === 'withdraw') {
      await driver.withdraw();
      equal((await read(driver)).forward, [], 'Withdrawal failed');
    } else if (action === 'approve') {
      equal(await driver.approve('author', ids.at(-1)), 'accept', 'Initial approval failed');
      const current = await read(driver);
      equal(current.forward, [{ id: ids.at(-1), state: 'approved' }], 'Initial approval not persisted');
      equal(current.notices, [ids.at(-1)], 'Initial notice missing or duplicated');
    } else if (action === 'block-author' || action === 'block-requester') {
      const persona = action.slice(6);
      await driver.block(persona);
      const current = await read(driver);
      equal([current.blocks, current.forward, current.reverse], [[persona], [], []], 'Block did not revoke both directions');
    } else assert.fail('Unknown approval history');
    return true;
  }
  return {
    given: setup,
    async step({ generation, persona, event }) {
      assert(event === 'approve' && validId(input.resource), 'Invalid approval action');
      const id = generation ? ids[generation - 1] : driver.absentId;
      assert(validId(id), 'Missing request id');
      const before = await read(driver);
      const result = layer === 'web-e2e' ? await webApprove(ui, id) :
        { outcome: await driver.approve(persona, id) };
      const after = await read(driver);
      const changed = !isDeepStrictEqual(before, after);
      if (changed) {
        equal(before.forward, [{ id, state: 'pending' }], 'Only a current request can change');
        equal(after, { ...before, forward: [{ id, state: 'approved' }], notices: [...before.notices, id], readable: true,
          ...(Object.hasOwn(after, 'revision') && { revision: after.revision }) },
          'Approval affected other records or failed to grant access and notify once');
      }
      const active = after.forward[0];
      if (active) equal(active.id, ids.at(-1), 'The latest application was replaced');
      const pending = Number(active?.state === 'pending');
      if (ui) {
        equal(result.pendingIds, pending ? [active.id] : [], 'Refreshed queue disagrees with storage');
        await ui.button.waitFor({ state: pending ? 'visible' : 'hidden' });
        equal(await ui.button.filter({ visible: true }).count(), pending, 'Wrong number of pending approval buttons');
      }
      return { ...(ui && { locator: result.locator }), outcome: result.outcome,
        effects: changed ? { [input.resource]: 'write' } : {},
        facts: { pending, readable: after.readable, notices: after.notices.length, reverse: after.reverse[0]?.state ?? 'none',
          ...(ui && { feedback: result.feedback }) } };
    },
    close: () => driver.close(),
  };
}
