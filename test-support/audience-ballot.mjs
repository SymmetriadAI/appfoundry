import { designProfiles } from '../lib/audience-design.mjs';

export function studyBallot(fields) {
  const labels = Object.keys(fields.reviews.properties);
  const markets = Object.keys(fields.reviews.properties.A.properties.ratings.properties);
  return ballot(labels, markets, label => label === 'B' ? 5 : 4);
}

export function ballot(labels, markets, score = () => 4) {
  const reviews = Object.fromEntries(labels.map(label => [label, {
    ratings: Object.fromEntries(markets.map(market => [market, Object.fromEntries(
      Object.keys(designProfiles[market].weights).map(key => [key, score(label, key, market)]))])),
    desktop: label + ' uses a wide proof sheet.', narrow: label + ' keeps one frame in view.',
    signature: label + ' crop marks', nextSteps: label + ' align the caption', blocker: '',
  }]));
  return { reviews, distinct: true, comparison: 'Compare proof sheet and single frame layouts.', tieBreak: labels[0] };
}
