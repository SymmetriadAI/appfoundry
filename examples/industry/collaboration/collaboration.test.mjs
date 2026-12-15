// Local integration with the Yjs engine. No hosted workspace, editor UI or network service.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import * as Y from 'yjs';
import { exercise } from '../../../lib/scenario-runner.mjs';
import { flowJourney } from '../../../lib/user-flows.mjs';

// Two distinct updates, one of them retransmitted once. Reuse the same update
// bytes across orders, so the conflict winner cannot change with arrival order.
const deliveries = ['AAB', 'ABA', 'BAA', 'ABB', 'BAB', 'BBA'];
const warm = { color: 'red', opacity: 0.2 };
const cool = { color: 'blue', opacity: 0.8 };
const fill = { color: 'white', opacity: 1 };
const shape = x => new Y.Map([['name', 'Diagram'], ['x', x], ['fill', fill]]);
const body = doc => doc.getMap('body');
const original = doc => body(doc).get('original');
const apply = (doc, bytes) => Y.applyUpdate(doc, bytes, 'remote');
const snapshot = doc => body(doc).toJSON();

function open(dropPeer = false) {
  const docs = [];
  function replica(bytes) {
    const doc = new Y.Doc();
    docs.push(doc);
    if (bytes) apply(doc, bytes);
    return doc;
  }
  const a = replica();
  let b, base, clock, undo, observers;
  function split() {
    clock = Y.encodeStateVector(a);
    base = Y.encodeStateAsUpdate(a);
    b = replica(base);
  }
  const actions = {
    'split-document'() {
      body(a).set('intro', new Y.Text('First'));
      body(a).set('end', new Y.Text('Last'));
      split();
    },
    'edit-first-block'() { body(a).get('intro').insert(5, '-A'); },
    'edit-second-block'() { body(b).get('end').insert(4, '-B'); },
    'split-canvas'() {
      body(a).set('original', shape(0));
      split();
      undo = new Y.UndoManager(body(a), { trackedOrigins: new Set([null]) });
    },
    'move-shape'() { original(a).set('x', 37); },
    'recolor-shape'() { original(b).set('fill', cool); },
    'set-warm-fill'() { original(a).set('fill', warm); },
    'set-cool-fill'() { original(b).set('fill', cool); },
    'replace-shape'() {
      a.transact(() => {
        body(a).delete('original');
        body(a).set('replacement', shape(12));
      });
    },
    'sync-edits'() {
      const messages = { A: Y.encodeStateAsUpdate(a, clock), B: Y.encodeStateAsUpdate(b, clock) };
      observers = deliveries.map(order => {
        const doc = replica(base);
        for (const key of order) if (!dropPeer || key !== 'B') apply(doc, messages[key]);
        return doc;
      });
      apply(a, messages.B);
      apply(b, messages.A);
    },
    'undo-own-move'() {
      assert.equal(original(a).get('x'), 37);
      assert.deepEqual(original(a).get('fill'), cool);
      const synced = Y.encodeStateVector(a);
      assert(undo.undo());
      const reversal = Y.encodeStateAsUpdate(a, synced);
      for (const doc of [b, ...observers]) apply(doc, reversal);
    },
  };
  return {
    given(action) {
      assert(Object.hasOwn(actions, action), 'Unbound collaboration action ' + action);
      actions[action]();
      return true;
    },
    step({ event }) {
      const value = snapshot(a);
      const reopened = replica(Y.encodeStateAsUpdate(b));
      const converged = [b, reopened, ...observers].every(doc => isDeepStrictEqual(snapshot(doc), value));
      const observation = facts => ({ outcome: 'accept', effects: {}, facts: { converged, ...facts } });
      const shapes = Object.keys(value).length;
      switch (event) {
        case 'inspect-blocks':
          return observation({ 'first-copies': value.intro.split('-A').length - 1,
            'second-copies': value.end.split('-B').length - 1,
            'base-intact': value.intro === 'First-A' && value.end === 'Last-B' && shapes === 2 });
        case 'inspect-shape':
          return observation({ moved: value.original.x === 37, recolored: isDeepStrictEqual(value.original.fill, cool), shapes });
        case 'inspect-fill':
          return observation({ 'one-whole-value': [warm, cool].some(item => isDeepStrictEqual(item, value.original.fill)), shapes });
        case 'inspect-undo':
          return observation({ 'position-restored': value.original.x === 0, recolored: isDeepStrictEqual(value.original.fill, cool), shapes });
        case 'inspect-replacement':
          return observation({ 'deleted-visible': Object.hasOwn(value, 'original'),
            'replacement-intact': isDeepStrictEqual(value.replacement, { name: 'Diagram', x: 12, fill }), shapes });
        default: throw Error('Unbound collaboration observation ' + event);
      }
    },
    close() {
      undo?.destroy();
      for (const doc of docs) doc.destroy();
    },
  };
}

function run(id, dropPeer = false) {
  const { actor, given, event, ...rest } = flowJourney(id, 'editor');
  const { outcome, effects, facts } = rest;
  return exercise({ open: () => open(dropPeer) }, { version: 2 }, {
    id, layer: 'backend', input: { journey: id, actor, given, event }, expect: { outcome, effects, facts },
  });
}

for (const id of ['doc-offline-blocks', 'canvas-split-edits', 'canvas-atomic-conflict', 'canvas-local-undo', 'canvas-delete-late-edit']) {
  test(id + ' across all six delivery orders', async () => { await run(id); });
}

test('missing one update in a downstream replica fails even when both editors agree', async () => {
  await assert.rejects(run('doc-offline-blocks', true), /Unexpected facts at inspect-blocks/);
});
