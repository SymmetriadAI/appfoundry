// Wrapping is discounted when combined with rush delivery. The expected
// total for both must come from the approved fourth row, not arithmetic.
export const optionRun = { id: 'option-run', mode: 'new', platforms: ['web'], protocolVersion: 30, requirementsPolicy: 2 };
export function optionProject() {
  const feature = {
    id: 'options', title: 'Delivery options', kind: 'action', needs: [1], steps: [1], edges: [1],
    decisions: {
      failure: { source: 'default', value: 'Preserve choices and offer retry.' },
      duplicates: { source: 'default', value: 'A second click reverses the choice.' },
    },
    expected: 'Show the selected fees and the new order total.',
    page: { id: 'order', route: '/order', states: ['ready'] },
  };
  const table = {
    source: 'prd-1',
    inputs: { rush: { initial: false, label: '加急' }, wrap: { initial: false, label: '礼品包装' } },
    outputs: { total: { type: 'amount', currency: 'CNY', label: '合计' },
      packing: { type: 'amount', optional: true, currency: 'CNY', label: '包装费' } },
    rows: [
      { sources: ['prd-2'], when: { rush: false, wrap: false }, then: { total: 1000, packing: null } },
      { sources: ['prd-3'], when: { rush: true, wrap: false }, then: { total: 1500, packing: null } },
      { sources: ['prd-4'], when: { rush: false, wrap: true }, then: { total: 1200, packing: 200 } },
      { sources: ['prd-5'], when: { rush: true, wrap: true }, then: { total: 1600, packing: 100 } },
    ],
  };
  const rule = { feature: 'options', entity: 'order', access: { buyer: 'allow' }, effects: {}, decisionTable: table,
    exceptions: [{ edge: 1, expected: 'Show a retry action without clearing the selection.' }] };
  const brief = {
    version: 2, audiences: [{ id: 'buyer', name: 'Buyer', needs: ['See the exact cost of delivery.'] }],
    flows: [{ id: 'delivery', audienceId: 'buyer', platform: 'web', trigger: 'Configure a new delivery',
      steps: ['Choose wrapping or rush delivery'], success: 'See an updated total.',
      edgeCases: ['Price refresh failed.'], features: [feature] }],
    assurance: { version: 1, links: ['idea-1','prd-1','prd-2','prd-3','prd-4','prd-5']
      .map(source => ({ source, targets: ['options'] })), rules: [rule] },
  };
  const acceptance = { cases: [{ id: 'estimate', kind: 'functional', platform: 'web',
    featureIds: ['options'], flowIds: ['delivery'], facts: { estimate: true } }] };
  const request = { platforms: ['web'], brief, idea: 'Show a delivery estimate for all combinations of rush and gift wrapping.',
    productMarkdown: ['Start with both boxes clear and omit wrapping charges until selected.', 'No extras cost CNY 10.',
      'Rush alone costs CNY 15.', 'Wrapping alone costs CNY 12 including CNY 2 for wrapping.',
      'Both cost CNY 16 including CNY 1 for wrapping.'].join('\n') };
  return { brief, feature, table, rule, request, acceptance };
}

export function bindOptions() {
  const project = optionProject();
  project.feature.page.controls = [
    ['rush', 'checkbox', 'Rush'], ['gift', 'checkbox', 'Wrap'], ['bill', 'region', 'Fees'],
  ].map(([key, role, name]) => ({ key, role, name, state: 'ready', critical: true }));
  project.table.web = { locale: 'en', inputs: { rush: 'rush', wrap: 'gift' },
    outputs: { total: { control: 'bill', read: 'amount', label: 'Total' },
      packing: { control: 'bill', read: 'amount', label: 'Wrap' } } };
  return project;
}

export function bindOptionDetails() {
  const p = bindOptions();
  const { page } = p.feature;
  for (const row of p.table.rows) row.amountOrder = row.then.packing === null ? ['total'] : ['total', 'packing'];
  page.states.push('details');
  page.controls.push(
    { key: 'open', name: 'Details', role: 'button', state: 'ready', critical: true,
      within: { role: 'complementary', name: 'Summary' } },
    { key: 'panel', name: 'Details', role: 'dialog', state: 'details', critical: true });
  const shared = { trigger: 'open', panel: 'panel', outputs: ['packing', 'total'] };
  p.table.web.inspections = [
    { ...shared, id: 'both-charges', changes: ['rush', 'wrap'], source: 'prd-6' },
    { ...shared, id: 'after-removal', changes: ['rush', 'wrap', 'wrap'], source: 'prd-7' },
  ];
  p.request.productMarkdown += '\nAfter selecting rush and wrap, open Details in Summary to see a CNY 1 wrapping fee and a CNY 16 total.' +
    '\nAfter selecting rush and wrap, clear wrap and open Details to see CNY 15 and no wrapping fee.';
  for (const source of ['prd-6', 'prd-7']) p.brief.assurance.links.push({ source, targets: ['options'] });
  return p;
}
