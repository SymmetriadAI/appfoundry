import assert from 'node:assert/strict';
import test from 'node:test';
import { designProfiles } from '../lib/audience-design.mjs';
import { ballotSchema, rankDesigns, verifyRanking } from '../lib/design-ranking.mjs';
import { ballot } from '../test-support/audience-ballot.mjs';

const labels = ['A', 'B', 'C'];
const consumer = [{ market: 'toc' }];
const business = [{ market: 'tob' }];

test('consumer selection rewards the memorable rendering above a clearer generic interface', () => {
  assert.deepEqual(Object.values(designProfiles.toc.weights), [30, 25, 20, 15, 10]);
  const decisions = ballot(labels, ['toc']);
  decisions.reviews.A.ratings.toc.clarity = 5;
  Object.assign(decisions.reviews.B.ratings.toc, { originality: 5, beauty: 5, clarity: 2 });
  Object.assign(decisions.reviews.C.ratings.toc, { originality: 3, beauty: 5, character: 5, delight: 5, clarity: 5 });
  const result = rankDesigns(labels, consumer, decisions);
  assert.equal(result.winner, 'B');
  assert.equal(result.totals.B.score, 4.35);
  assert.equal(result.totals.C.eligible, false);
  assert.equal(result.signature, 'B crop marks');
  assert.equal(result.nextSteps, 'B align the caption');
  assert.deepEqual(verifyRanking(labels, consumer, result), result);
  assert.throws(() => verifyRanking(labels, consumer, { ...result, winner: 'A' }), /inconsistent/);
  decisions.reviews.B.blocker = 'The save action is covered at 390px.';
  assert.equal(rankDesigns(labels, consumer, decisions).winner, 'A');
  decisions.distinct = false;
  assert.equal(rankDesigns(labels, consumer, decisions).winner, 'none');
});

test('a professional design must be precise and modern, then earns credit for an innovative action', () => {
  assert.deepEqual(Object.values(designProfiles.tob.weights), [25, 25, 20, 20, 10]);
  const decisions = ballot(labels, ['tob']);
  for (const key of ['structure', 'precision', 'modernity', 'innovation', 'consistency']) {
    const variant = structuredClone(decisions);
    variant.reviews.A.ratings.tob[key] = 2;
    assert.equal(rankDesigns(labels, business, variant).totals.A.eligible, false);
  }
  decisions.reviews.B.ratings.tob.innovation = 5;
  decisions.reviews.C.ratings.tob.consistency = 5;
  assert.equal(rankDesigns(labels, business, decisions).winner, 'B');
  assert.equal(rankDesigns(labels, business, decisions, label => label !== 'B').winner, 'C');
  assert.throws(() => ballotSchema(labels, consumer).parse(decisions));
});

test('actor count never swamps a minority and locally blocked panels cannot win a joint comparison', () => {
  const mixed = [...consumer, ...consumer, ...business];
  const decisions = ballot(labels, ['toc', 'tob']);
  decisions.reviews.A.ratings.toc.originality = 5;
  decisions.reviews.B.ratings.tob.structure = 5;
  decisions.reviews.B.ratings.tob.innovation = 5;
  const result = rankDesigns(labels, mixed, decisions);
  assert.equal(result.winner, 'B');
  assert.deepEqual(result, rankDesigns(labels, [...consumer, ...business], decisions));
  decisions.reviews.B.ratings.toc.beauty = 3;
  const reranked = rankDesigns(labels, mixed, decisions, id => id !== 'A');
  assert.equal(reranked.winner, 'C');
  assert.throws(() => verifyRanking(labels, mixed, reranked), /inconsistent/);
  decisions.reviews.C.ratings.tob.structure = 6;
  assert.throws(() => rankDesigns(labels, mixed, decisions));
});
