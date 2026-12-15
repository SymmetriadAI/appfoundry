// All IDs, observations and access decisions are synthetic. The same
// confirmed journeys run both independently and on one shared data set.
export function photoHandoff() {
  const idea = 'Clients request a retouch, an editor delivers the same photo and the client checks it again, with duplicate writes ignored, an empty inbox message and a retry on failure.';
  const productMarkdown = 'For photo B show requested after the request and delivered after editing and when the client returns, preserving the photo ID throughout.';
  const specs = [
    ['request', 'client', 'Request retouch', 'requested'],
    ['deliver', 'editor', 'Deliver photo', 'delivered'],
    ['receive', 'client', 'Check delivery', 'delivered'],
  ];
  const source = 'prd-1';
  const confirmed = value => ({ source: 'confirmed', value });
  const audiences = [{ id: 'client', name: 'Client', needs: [] }, { id: 'editor', name: 'Editor', needs: [] }];
  const flows = [], rules = [], targets = [], legs = [];
  for (const [feature, actor, title, result] of specs) {
    const need = audiences.find(a => a.id === actor).needs.push(title);
    const read = feature === 'receive';
    const decisions = { failure: confirmed('Offer retry on failure'), ...(read ?
      { empty: confirmed('Show empty inbox message') } : { duplicates: confirmed('Ignore duplicate writes') }) };
    const journey = feature + '-photo';
    const identity = 'photo-id';
    const page = { id: feature, route: '/' + feature, states: ['list', 'detail', 'result'],
      entry: { state: 'list', role: 'button', name: 'Open B' },
      controls: [
        { key: 'id', role: 'status', name: 'Photo ID', state: 'detail' },
        { key: 'action', role: 'button', name: title, state: 'detail' },
        { key: 'saved-id', role: 'status', name: 'Photo ID', state: 'result' },
        { key: 'result', role: 'status', name: 'Photo status', state: 'result' },
      ],
      journeys: [{ id: journey, locale: 'en', steps: [
        { feature, action: 'click' },
        { feature, control: 'id', action: 'capture', read: 'text', as: identity },
        { feature, control: 'action', action: 'click' },
        { feature, control: 'saved-id', action: 'assert', read: 'text', source, expect: { sameAs: identity } },
        { feature, control: 'result', action: 'assert', read: 'text', source, expect: { fact: 'status' } },
      ] }] };
    flows.push({ id: feature, platform: 'web', audienceId: actor, trigger: 'Open ' + feature,
      steps: ['Open B', title], success: 'Photo B is ' + result, edgeCases: ['Operation failed'],
      features: [{ id: feature, title, kind: read ? 'view' : 'action', expected: result, needs: [need],
        steps: [1, 2], edges: [1], decisions, page }] });
    rules.push({ feature, entity: 'photo',
      access: Object.fromEntries(audiences.map(a => [a.id, a.id === actor ? 'allow' : 'deny'])),
      effects: read ? {} : { photo: 'write' }, facts: { status: result },
      exceptions: [{ edge: 1, expected: 'Show retry', facts: { retry: true } }] });
    targets.push(feature, ...Object.keys(decisions).map(key => feature + '.' + key));
    legs.push({ journey, identity });
  }
  const links = [{ source: 'idea-1', targets }, { source, targets: rules.map(rule => rule.feature) }];
  const webHandoffs = [{ id: 'retouch', entity: 'photo', source, legs }];
  return { platforms: ['web'], mode: 'new', idea, productMarkdown,
    brief: { version: 2, audiences, flows, assurance: { version: 1, links, rules, webHandoffs } } };
}
