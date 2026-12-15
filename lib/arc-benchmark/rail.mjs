import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { sourceLedger } from '../assurance.mjs';
import { assessConfirmedSpec } from '../confirmed-spec.mjs';

// Only the public problem statement is available here. No locators, test files or fixtures.
export const sections = ['REQ-3', 'REQ-4'];
export const inRail = id => sections.some(section => id === section || id.startsWith(section + '.'));
const tasks = [
  ['3.1', 'choose-stations', 'Choose both locations and a date', 'Pick a city by pinyin, Chinese or tab, and a date within the inclusive window', 'Give the date range error priority over missing cities', ['chooser', 'invalid-date']],
  ['3.2', 'find-trains', 'Search direct trains', 'Keep criteria and show only matching services, count and columns', 'Show the first invalid city and allow correction', ['matches', 'invalid-city']],
  ['3.3', 'read-fares', 'Check fare and availability', 'Display class-level fares, availability and per-train booking eligibility', 'A valid empty route retains criteria and shows the illustrated zero-result state', ['fares', 'empty']],
  ['3.4', 'switch-day', 'Change date', 'The picker applies on submit and the date bar applies immediately', 'A new date replaces all stale matches', ['updated']],
  ['3.5', 'sort-direct', 'Sort direct trains', 'Each time column sorts on its own value ascending then descending', 'Toggling order preserves the full filtered set', ['ordered']],
  ['3.6', 'refine-results', 'Filter the timetable', 'Combine type, stations and time interval on the current service day', 'All removes the restriction and a nonmatch leaves no stale services', ['filtered', 'restored']],
  ['3.7', 'open-tickets', 'Open Booking then Tickets', 'Initialize today’s Beijing to Shanghai search, including G3001', 'Never reuse outdated fields from the previous route', ['default-route']],
  ['4.1', 'connect-trains', 'Find connecting services', 'When no direct match exists, compute both legs, wait, fares and total minutes including overnight travel', 'Exclude waits below thirty minutes and show at most ten eligible connections', ['connections']],
  ['4.2', 'sort-connections', 'Compare connections', 'Sort on first departure, total travel time or final arrival in both directions', 'Keep both legs of each connection together when changing order', ['ordered']],
];

// The pinned public examples define observable results. Reuse a feature's
// existing success / exception slot when it describes the same action.
// Additional histories use the regular worker journey protocol.
const direct = 'shanghai-beijing-today';
const transfer = 'yancheng-lhasa-today';
const examples = {
  '3.1.1-01': ['success', { 'popular-tab': true, 'abcde-tab': true, 'today-selectable': true, 'search-enabled': true }],
  '3.1.2-01': ['select-shanghai-twice', { 'pinyin-matches': 1, 'chinese-matches': 1, from: 'shanghai' }, 'open-from'],
  '3.1.2-02': ['choose-beijing', { tabs: 6, 'beijing-matches': 1, from: 'beijing' }, 'open-abcde'],
  '3.1.3-01': ['pick-today', { 'date-offset': 0 }, 'open-date'],
  '3.1.3-02': ['search-yesterday', { feedback: 'date-range', 'form-visible': true }, 'empty-cities'],
  '3.1.3-03': ['exception', { 'day-15-error-first': true, feedback: 'date-range', 'form-visible': true }],
  '3.2-01': ['success', { 'criteria-kept': true, count: 3, 'train-set': 'g1001-g1002-k1003', 'all-columns': true }],
  '3.2-02': ['exception', { feedback: 'invalid-departure', 'form-visible': true }],
  '3.2-03': ['search-without-arrival', { feedback: 'invalid-arrival', 'form-visible': true }, 'shanghai-today'],
  '3.3.1-01': ['success', { 'g1001-second-class-cny': 576, 'g1001-book-enabled': true }],
  '3.3.2-01': ['exception', { 'criteria-kept': true, count: 0, 'no-trains-image': true, feedback: 'no-trains' }],
  '3.4.1-01': ['success', { 'date-offset': 1, 'submitted-set': 'g1001-g1002-g2002-k1003' }],
  '3.4.2-01': ['tomorrow-without-submit', { 'date-offset': 1, 'immediate-set': 'g1001-g1002-g2002-k1003' }, direct],
  '3.5.1-01': ['success', { 'departure-asc': 'k1003-g1001-g1002', 'departure-desc': 'g1002-g1001-k1003' }],
  '3.5.2-01': ['toggle-duration', { asc: 'g1001-g1002-k1003', desc: 'k1003-g1002-g1001' }, direct],
  '3.5.3-01': ['toggle-arrival', { asc: 'g1001-k1003-g1002', desc: 'g1002-k1003-g1001' }, direct],
  '3.6.1-01': ['success', { 'high-speed-set': 'g1001-g1002' }],
  '3.6.1-02': ['other-types', { 'train-set': 'k1003' }, direct],
  '3.6.1-03': ['restore-all', { 'restricted-set': 'g1001-g1002', 'restored-set': 'g1001-g1002-k1003' }, direct],
  '3.6.2-01': ['from-hongqiao', { 'train-set': 'g1001' }, direct],
  '3.6.3-01': ['to-beijing-south', { 'train-set': 'g1001-k1003' }, direct],
  '3.6.4-01': ['depart-0600-1200', { 'train-set': 'g1001', 'departure-minute': 480 }, direct],
  '3.7-01': ['success', { from: 'beijing', to: 'shanghai', 'date-offset': 0, 'shows-g3001': true }],
  '4.1-01': ['success', { 'direct-count': 0, order: 'd2002-d2001', 'd2001-wait': 60, 'd2001-total': 2100,
    'd2002-wait': 120, 'd2001-fare': 200, 'z21-fare': 400, 'd2001-book-enabled': true }],
  '4.2.1-01': ['success', { 'departure-asc': 'd2002-d2001', 'departure-desc': 'd2001-d2002' }],
  '4.2.2-01': ['toggle-duration', { asc: 'd2002-d2001', desc: 'd2001-d2002' }, transfer],
  '4.2.3-01': ['toggle-arrival', { asc: 'd2002-d2001', desc: 'd2001-d2002' }, transfer],
};

// Six task-level edges extend the public examples. Keep their witnesses
// separate from the externally scored cases.
const edges = {
  'switch-day': { 'return-today-set': 'g1001-g1002-k1003', 'shows-g2002': false },
  'sort-direct': { 'filtered-set-after-toggle': 'g1001-g1002' },
  'refine-results': { 'nonmatch-count': 0, 'restored-count': 3 },
  'open-tickets': { 'after-other-route': 'beijing-shanghai', 'shows-g3001': true },
  'connect-trains': { 'shows-d2003': false, 'within-ten-plans': true },
  'sort-connections': { 'retained-pairs': 'd2001-z21-d2002-z22' },
};

function observation(id) {
  const code = id.slice('SCN-REQ-'.length);
  assert(Object.hasOwn(examples, code), 'Unmapped public rail example: ' + id);
  const [event, facts, setup] = examples[code];
  if (!setup) return { event, facts: { ...facts } };
  return { id: id.toLowerCase().replaceAll('.', '-'), actor: 'visitor', given: [setup], event,
    outcome: facts.feedback ? 'exception' : 'accept', effects: { timetable: 'keep' }, facts: { ...facts } };
}

export function railRequest(doc) {
  const run = { title: 'Rail Atlas', mode: 'new', platforms: ['web'],
    idea: tasks.map(([, , title, outcome, edge]) => title + ' — ' + outcome + ', ' + edge + '.').join('\n') };
  const features = tasks.map(([section, id, title, expected, failure, states], index) => {
    const search = ['3.2', '3.6', '4.1'].includes(section);
    const view = section === '3.3';
    const decisions = { failure };
    if (search || view) decisions.empty = 'Show zero matches for the current criteria and keep the search form available';
    if (search) Object.assign(decisions, {
      filters: 'Combine restrictions by intersection and keep alternative train types within a group inclusive',
      reset: 'Restore all restrictions on a new search and provide All for each filter group',
    });
    if (!search && !view) decisions.duplicates = section.startsWith('4.2') || section === '3.5'
      ? 'Each click reverses the selected sort direction' : 'Repeat interaction replaces prior selection without appending copies';
    return { id, title, kind: search ? 'search' : view ? 'view' : 'action', expected,
      needs: [index + 1], steps: [index + 1], edges: [index + 1], page: { id: 'planner', route: '/', states },
      decisions: Object.fromEntries(Object.entries(decisions).map(([key, value]) => [key, {
        source: key === 'failure' ? 'confirmed' : 'default', value,
      }])) };
  });
  const rules = features.map((feature, index) => ({
    feature: feature.id, entity: 'timetable', access: { visitor: 'allow' },
    exceptions: [{ edge: index + 1, expected: tasks[index][4],
      ...(edges[feature.id] && { facts: { ...edges[feature.id] } }) }], effects: { timetable: 'keep' },
  }));
  const links = features.map(({ id }, i) => ({ source: 'idea-' + (i + 1), targets: [id, id + '.failure'] }));
  assert.equal(sourceLedger(run).length, links.length);
  const paragraphs = [];
  const scope = doc.children.filter(n => inRail(n.id));
  assert.deepEqual(scope.flatMap(n => n.children.map(m => m.id)), tasks.map(t => 'REQ-' + t[0]));
  function add(text, targets) {
    paragraphs.push(text);
    sourceLedger({}, text).forEach(() => links.push({ source: 'prd-' + (links.length - features.length + 1), targets }));
  }
  add(`# Rail Atlas
A single-page English railway planner for desktop and mobile using the Asia/Shanghai calendar. This is a local educational timetable, never connect to actual ticketing services or collect personal data. The scope ends at comparing journeys. Book opens a local journey detail summary, with no order or charge. Use an original design with accessible names and semantic controls matching the English terminology below. Keep the search on / and include a Home link. Build a static dist/index.html and static assets usable on an arbitrary loopback port. No network data or third-party resources.`, features.map(f => f.id));
  function section(node) {
    const targets = tasks.filter(([number]) => node.id === 'REQ-' + number ||
      node.id.startsWith('REQ-' + number + '.') || ('REQ-' + number).startsWith(node.id + '.')).map(t => t[1]);
    assert(targets.length, node.id);
    add('## ' + node.id + ' ' + node.name + '\n' + node.description.text, targets);
    for (const s of node.scenarios) {
      assert.equal(targets.length, 1, 'Ambiguous feature for ' + s.id);
      const rule = rules.find(r => r.feature === targets[0]);
      const item = observation(s.id);
      if (item.event === 'success') rule.facts = item.facts;
      else if (item.event === 'exception') rule.exceptions[0].facts = item.facts;
      else (rule.journeys ??= []).push(item);
      add('### ' + s.id + ' ' + s.name + '\n' + s.steps.map(step =>
        [step.Given, step.When, step.Then].join(' ')).join('\n'), targets);
    }
    node.children.forEach(section);
  }
  scope.forEach(section);
  const productMarkdown = paragraphs.join('\n\n');
  const brief = { version: 2, audiences: [{ id: 'visitor', name: 'Traveler', needs: tasks.map(t => t[2]) }],
    flows: [{ id: 'plan-trip', platform: 'web', audienceId: 'visitor', trigger: 'Open the public railway search page',
      steps: tasks.map(t => t[2]), success: 'Compare matching direct and connecting journeys for the chosen date',
      edgeCases: tasks.map(t => t[4]), features }], assurance: { version: 1, links, rules } };
  const spec = { revision: 1, productMarkdown, brief };
  const { review } = assessConfirmedSpec(spec, run);
  return { ...run, spec: { ...spec, approvedDigest: review.digest } };
}

// This is an import check, not an evaluator for free-form paraphrases.
// The expected list comes from the upstream tree before the PRD is assembled.
export function railCoverage(original, request) {
  const flatten = n => [n, ...n.children.flatMap(flatten)];
  const expected = original.children.filter(n => inRail(n.id)).flatMap(flatten);
  const { productMarkdown, brief } = request.spec;
  const clauses = sourceLedger({}, productMarkdown);
  const links = new Map(brief.assurance.links.map(link => [link.source, link.targets]));
  const normalize = text => text.replace(/\s+/g, ' ').trim();
  const problems = [];
  for (const node of expected) {
    const target = tasks.find(([part]) => node.id === 'REQ-' + part || node.id.startsWith('REQ-' + part + '.'))?.[1];
    for (const scenario of node.scenarios) {
      const start = clauses.findIndex(item => item.text.startsWith('### ' + scenario.id + ' '));
      if (start < 0) {
        problems.push({ id: scenario.id, reason: 'missing' });
        continue;
      }
      let end = start + 1;
      while (end < clauses.length && !clauses[end].text.startsWith('##')) end++;
      const span = clauses.slice(start, end);
      const text = normalize(span.map(item => item.text).join(' '));
      if (!scenario.steps.every(step => ['Given', 'When', 'Then'].every(k => text.includes(normalize(step[k]))))) {
        problems.push({ id: scenario.id, reason: 'changed' });
      } else if (!target || span.some(item => !links.get(item.id)?.includes(target))) {
        problems.push({ id: scenario.id, reason: 'unlinked' });
      } else {
        const rule = brief.assurance.rules?.find(r => r.feature === target);
        const item = observation(scenario.id);
        const valid = item.event === 'success' ? isDeepStrictEqual(rule?.facts, item.facts)
          : item.event === 'exception' ? isDeepStrictEqual(rule?.exceptions?.[0]?.facts, item.facts)
          : rule?.journeys?.some(j => isDeepStrictEqual(j, item));
        if (!valid) problems.push({ id: scenario.id, reason: 'unmeasured' });
      }
    }
  }
  const total = expected.reduce((sum, node) => sum + node.scenarios.length, 0);
  return { total, retained: total - problems.length, problems };
}

export function checkRailInput(doc, baseline = railRequest(doc)) {
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const ids = flatten(doc).filter(node => inRail(node.id)).flatMap(node => node.scenarios.map(s => s.id));
  assert.deepEqual(ids.sort(), Object.keys(examples).map(code => 'SCN-REQ-' + code).sort(), 'Changed public rail inventory');
  const intact = railCoverage(doc, baseline);
  assert.deepEqual(intact.problems, []);
  const omitted = structuredClone(doc);
  const id = 'SCN-REQ-3.1.3-03';
  const owner = flatten(omitted).find(node => node.scenarios.some(s => s.id === id));
  owner.scenarios = owner.scenarios.filter(s => s.id !== id);
  // Rebuild all links and re-run the internal checks on the incomplete source.
  const reduced = railRequest(omitted);
  const negative = railCoverage(doc, reduced);
  assert.deepEqual(negative.problems, [{ id, reason: 'missing' }]);
  return { digest: baseline.spec.approvedDigest, intact, negative };
}
