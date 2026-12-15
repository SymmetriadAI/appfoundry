import { z } from 'zod';
import { contentDigest } from './assurance.mjs';
import { audienceGuidance, designProfiles } from './audience-design.mjs';
import { assert } from './stage-files.mjs';

const note = z.string().trim().min(1).max(1600);
const grade = z.int().min(1).max(5);
const fields = (keys, make) => z.strictObject(Object.fromEntries(keys.map(key => [key, make(key)])));
const profiles = tasks => Object.keys(audienceGuidance(tasks).audiences ?? {});

export function rankingInstructions(tasks) {
  return [
    'Assess each design on the actual pixels for the listed audiences. Name visible evidence for desktop and narrow separately. State the distinctive device to retain in signature and a precise local improvement in nextSteps for EACH option. Compare the trade-offs without declaring a winner. The worker applies the weights. Use tieBreak only to resolve equal scores.',
    'Use integers from 1 (broken), 2 (weak), 3 (competent), 4 (polished) to 5 (exceptional). Score every audience independently. For personal use originality and beauty must each be at least 4. For professional use structure, precision and modernity must each be at least 4, innovation and consistency at least 3. Give modernity for visual execution and innovation for a demonstrably useful interaction. Mark cosmetic duplicates as distinct=false.',
    'Give a concrete blocker for a wrong object, lost state, inaccessible primary action, unreadable essential content, misleading promise or other broken requirement. Otherwise use an empty blocker. A correctable local blemish belongs in nextSteps. Never invent behavior from a static capture.',
    JSON.stringify(audienceGuidance(tasks)),
  ].join('\n');
}

export function ballotSchema(labels, tasks) {
  const markets = profiles(tasks);
  assert(markets.length, 'An audience is required for a design comparison.');
  const ratings = fields(markets, market => fields(Object.keys(designProfiles[market].weights), () => grade));
  const review = z.strictObject({ ratings, desktop: note, narrow: note, signature: note, nextSteps: note,
    blocker: z.string().trim().max(800) });
  return z.strictObject({ reviews: fields(labels, () => review), distinct: z.boolean(),
    comparison: note, tieBreak: z.enum(labels) });
}

function points(market, scores) {
  return Object.entries(designProfiles[market].weights).reduce((sum, [name, weight]) => sum + weight * scores[name], 0);
}

function viable(market, scores) {
  if (Object.values(scores).includes(1)) return false;
  if (market === 'toc') return scores.originality >= 4 && scores.beauty >= 4;
  if (market === 'tob') return scores.structure >= 4 && scores.precision >= 4 && scores.modernity >= 4 &&
    scores.innovation >= 3 && scores.consistency >= 3;
  return Math.min(...Object.values(scores)) >= 3 && points(market, scores) >= 400;
}

// Give each audience one vote regardless of the number of pages or flows.
// A blocked experience for one actor cannot be offset by scores for another.
export function rankDesigns(labels, tasks, data, allowed = () => true) {
  const ballot = ballotSchema(labels, tasks).parse(data);
  const markets = profiles(tasks);
  const totals = {};
  let winner = 'none', best = -1;
  for (const label of labels) {
    const { ratings, blocker } = ballot.reviews[label];
    const score = markets.reduce((sum, key) => sum + points(key, ratings[key]), 0);
    const eligible = ballot.distinct && !blocker && allowed(label) && markets.every(key => viable(key, ratings[key]));
    totals[label] = { score: Math.round(score / markets.length) / 100, eligible };
    if (eligible && (score > best || (score === best && label === ballot.tieBreak))) {
      best = score;
      winner = label;
    }
  }
  const chosen = ballot.reviews[winner];
  const corrections = labels.map(id => id + ' ' + (ballot.reviews[id].blocker || ballot.reviews[id].nextSteps));
  return { ...ballot, totals, winner, signature: chosen?.signature ?? '', nextSteps: chosen?.nextSteps ?? corrections.join('\n') };
}

export function verifyRanking(labels, tasks, decision, allowed) {
  const { reviews, comparison, distinct, tieBreak } = decision;
  const computed = rankDesigns(labels, tasks, { reviews, comparison, distinct, tieBreak }, allowed);
  assert(contentDigest(decision) === contentDigest(computed) && computed.winner !== 'none',
    'Missing or inconsistent audience ranking.');
  return computed;
}
