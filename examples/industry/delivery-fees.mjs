// Read-only example. All prices and the exception to additive pricing
// originate in the product specification, never in a generated application.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { sourceLedger } from '../../lib/assurance.mjs';
import { createController } from '../../lib/engine.mjs';

const changes = `Checking the "Rush" checkbox increases "Total" in the "Fees" region by CNY 5.
Checking the "Wrap" checkbox increases "Total" in the "Fees" region by CNY 2.`;
const fees = `Fee table "Fees"
| [ ] Rush | [ ] Wrap | CNY Total | optional CNY Wrap |
| --- | --- | --- | --- |
| no | no | 10.00 | - |
| yes | no | 15 | - |
| no | yes | 12 | 2 |
| yes | yes | 16 | 1 |`;

export function deliverySpec(stage = 'complete') {
  assert(['individual', 'partial', 'complete'].includes(stage));
  const individual = stage === 'individual';
  const failure = 'Keep the previous choices and offer retry if the estimate fails.';
  const duplicates = 'Toggling the same option twice restores the previous estimate.';
  const basis = 'Show a delivery estimate with a CNY 10 base, CNY 5 for rush alone and CNY 2 for gift wrapping alone.';
  const options = 'Both options start clear and can be combined in either order. Omit the wrapping line when wrapping is off.';
  const bundle = 'With both options selected, wrapping costs CNY 1 and the total is CNY 16.';
  const idea = [basis, ...(!individual ? [options] : []), ...(stage === 'complete' ? [bundle] : []), failure, duplicates].join('\n');
  const productMarkdown = ['# Delivery estimate', changes, failure, duplicates, ...(!individual ? [options, '',
    stage === 'partial' ? fees.split('\n').slice(0, -1).join('\n') : fees] : [])].join('\n');
  const links = sourceLedger({ idea }, productMarkdown).map(({ id: source, text }) => ({
    source, targets: [text === failure ? 'options.failure' : text === duplicates ? 'options.duplicates' : 'options'],
  }));
  const feature = { id: 'options', title: 'Delivery options', kind: 'action', needs: [1], steps: [1], edges: [1],
    expected: 'Show the selected charges and current order total.',
    decisions: { failure: { source: 'fact', value: failure, evidence: failure },
      duplicates: { source: 'fact', value: duplicates, evidence: duplicates } },
    page: { id: 'order', route: '/order', states: ['ready'] } };
  const rule = { feature: feature.id, entity: 'order', access: { buyer: 'allow' }, effects: {},
    facts: { estimate: true },
    exceptions: [{ edge: 1, expected: failure, facts: { retained: true, feedback: 'retry' } }],
    journeys: [{ id: 'undo', actor: 'buyer', given: ['wrap'], event: 'wrap', outcome: 'accept',
      effects: {}, facts: { restored: true } }],
    checks: { failure: ['edge:1:retained'], duplicates: ['journey:undo:restored'], 'risk-feedback': ['edge:1:feedback'] } };
  const brief = { version: 2,
    audiences: [{ id: 'buyer', name: 'Buyer', needs: ['Know the price before choosing delivery extras.'] }],
    flows: [{ id: 'delivery', audienceId: 'buyer', platform: 'web', trigger: 'Configure delivery',
      steps: ['Change delivery options'], success: 'Review the estimate.', edgeCases: [failure], features: [feature] }],
    assurance: { version: 1, links, rules: [rule] } };
  return { idea, platforms: ['web'], deriveWeb: true, brief, productMarkdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = createController();
  for (const stage of ['individual', 'partial', 'complete']) {
    const review = await controller.assess_requirements(deliverySpec(stage));
    const model = review.decisionTables?.[0];
    const questions = review.questions.map(q => q.text);
    console.log(JSON.stringify({ stage, readyForReview: review.readyForReview, questions,
      ...(model && { unique: model.unique, combinations: model.combinations, issues: model.issues, web: model.web }),
      ...(review.digest && { digest: review.digest }) }, null, 2));
    assert.equal(review.readyForReview, stage === 'complete');
    if (stage === 'individual') assert.match(review.questions[0].key, /^web-combination-/);
    if (stage === 'partial') assert.equal(model.issues[0].kind, 'gap');
    if (stage === 'complete') assert.equal(model.web.directions, 8);
  }
}
