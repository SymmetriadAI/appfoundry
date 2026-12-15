// Reviewed bindings to the public clauses only. Session setup starts on a
// signed-in surface. Check that the isolated account has an empty history
// before any write and that it contains only this query before clearing it.
import assert from 'node:assert/strict';

export const guestHistory = 'recall-booking-search';
export const memberHistory = ['recall-flight-number', 'recall-status-route', 'clear-status-history'];
export const historyPaths = [guestHistory, ...memberHistory];

const navigate = { role: 'navigation', name: 'Main navigation' };
const saved = { role: 'region', name: 'Search history' };
const control = (key, role, name, within, state = 'default') =>
  ({ key, role, name, state, critical: true, ...(within && { within }) });
const step = (feature, control, action = 'observe', extra) => ({ feature, control, action, ...extra });
const capture = (feature, control, as, read = 'value') => step(feature, control, 'capture', { as, read });
const compare = (feature, control, source, sameAs, read = 'value') =>
  step(feature, control, 'assert', { read, expect: { sameAs }, source });
const criteria = (fields, labels) => ({ id: 'criteria', role: 'button', name: [
  ...fields.flatMap((capture, i) => [...(i ? [' - '] : []), { capture, ...(labels && { label: labels[i] }) }]), ' ', { capture: 'day', format: 'long' },
] });
const visit = (id, fields, steps, labels) => ({ id, locale: 'en', records: [criteria(fields, labels)], steps });
const snapshot = (id, source, match = 'exact') => step(id, 'history', 'records', { source, items: ['criteria'], match });
const recall = (id, source) => step(id, 'history', 'openRecord', { source, record: 'criteria' });

function guest(get, links) {
  const feature = 'req-2-6', start = 'req-2-2';
  const { page, source } = get(feature);
  const restore = source(/^Choosing Chengdu - Guangzhou from Search history restores the two cities and the saved departure date/).id;
  const given = source(/^- Given The signed-out visitor previously searched for Chengdu to Guangzhou with departure two days/).id;
  const expected = source(/^Origin, Destination and Departure date restore Chengdu, Guangzhou and two days from today/).id;
  // The record is selected on the home page. The destination is owned
  // by a different requirement, so trace both sides of this clause.
  const link = links.find(l => l.source === restore);
  if (!link.targets.includes(start)) link.targets.push(start);
  const home = get(start).page;
  home.controls.push(control('history', 'region', saved.name));
  page.controls = [...(page.controls ?? []), control('home', 'link', 'Ctrip Travel', navigate), control('origin', 'textbox', 'Origin'),
    control('destination', 'textbox', 'Destination'), control('day', 'status', 'Departure date')];
  const fields = ['origin', 'destination'];
  const setup = structuredClone(home.journeys.find(j => j.id === 'check-route-carry').steps);
  const search = setup.findIndex(s => s.control === 'search');
  assert(search > 0 && setup.some(s => s.date?.daysFromToday === 2));
  assert.deepEqual(setup.filter(s => s.action === 'fill').map(s => s.value), ['Chengdu', 'Guangzhou']);
  const date = setup.find(s => s.as === 'start-day');
  assert(date?.read === 'date');
  date.as = 'day';
  home.journeys.push(visit(guestHistory, fields, [
    setup[0], step('req-1-1', 'login'), ...setup.slice(1, search + 1), step(feature, 'home', 'click'),
    snapshot(start, restore, 'contains'), recall(start, restore),
    ...fields.map(k => compare(feature, k, expected, k)), compare(feature, 'day', expected, 'day', 'date'),
  ]));
  return { given, restore, expected };
}

const statusNavigation = () => [step('req-1-1', 'flights', 'click'), step('req-1-1', 'status', 'click')];

function member(get, id, name, sources, { route = false, clear = false } = {}) {
  const { page, rule } = get(id);
  const flight = route || clear ? 'MU5234 · Shanghai → Beijing' : 'JD5162 · Chengdu → Guangzhou';
  const title = route ? 'Flight status results' : 'Flight details';
  const fields = route ? ['origin', 'destination'] : ['number'];
  const local = (key, action, extra) => step(id, key, action, extra);
  const empty = source => local('history', 'records', { match: 'exact', items: [], empty: 'No search history', source });
  const results = [
    local('title'), local('result'),
    ...(route ? [local('matches', 'assert', { source: sources.result, read: 'itemCount', expect: { fact: 'matches' } })] : []),
  ];
  // Resolve pre-existing authored controls by their exact role and name.
  // Never replace an existing key or reassign ownership.
  const controls = page.controls ??= [];
  const bind = (key, role, name) => {
    const matches = controls.filter(c => c.role === role && c.name === name && c.state === 'default' && !c.within);
    assert(matches.length <= 1);
    if (!matches.length) controls.push(control(key, role, name));
    return matches[0]?.key ?? key;
  };
  const inputs = route ? [bind('origin', 'textbox', 'Origin'), bind('destination', 'textbox', 'Destination')] :
    [bind('number', 'textbox', 'Flight number')];
  const search = bind('search', 'button', 'Search');
  const initial = clear ? 'first-history-removal' : route ? 'first-route-query' : 'first-number-query';
  page.states.push(initial);
  controls.push(control('initial', 'button', 'My account', navigate, initial),
    control('member', 'button', 'My account', navigate), control('history', 'region', saved.name),
    control('day', 'button', 'Departure date'), control('home', 'link', 'Ctrip Travel', navigate),
    control('title', 'heading', title), control('result', 'heading', flight, { role: 'region', name: title }),
    control('clear', 'button', 'Clear history', saved));
  if (route) {
    const picker = { role: 'dialog', name: 'City selection' };
    controls.push(control('matches', 'region', title),
      control('choose-origin', 'button', 'Choose Origin'), control('choose-destination', 'button', 'Choose Destination'),
      control('shanghai', 'button', 'Shanghai', picker), control('beijing', 'button', 'Beijing', picker));
    rule.webFacts = { ...rule.webFacts, matches: { value: 1, source: sources.result } };
  }
  if (!clear) {
    page.states.push('cleared');
    controls.push(control('cleared', 'region', saved.name, undefined, 'cleared'));
  }
  const values = route ? ['Shanghai', 'Beijing'] : [clear ? 'MU5234' : 'JD5162'];
  const steps = [
    local('initial'), empty(sources.given),
    step('req-7-1', route ? 'route' : 'number', 'check'),
    ...(route ? fields.flatMap((field, i) => [local('choose-' + field, 'click'), local(values[i].toLowerCase(), 'click')])
      : [local(inputs[0], 'fill', { value: values[0] })]),
    local('day', 'selectDate', { date: { daysFromToday: 2, timeZone: 'Asia/Shanghai', formats: ['iso', 'long'] } }),
    ...(!route ? [local(inputs[0], 'value', { value: values[0] })] : []),
    ...inputs.map((key, i) => capture(id, key, fields[i])), capture(id, 'day', 'day', 'date'),
    local(search, 'click'), ...results, local('home', 'click'), ...statusNavigation(), local('member'),
    snapshot(id, sources.saved),
  ];
  if (clear) steps.push(local('clear', 'click'), empty(sources.result),
    local('history', 'reload', { source: sources.reload }), local('member'));
  else steps.push(recall(id, sources.saved), ...structuredClone(results),
    ...inputs.map((key, i) => compare(id, key, sources.restore, fields[i])),
    compare(id, 'day', sources.restore, 'day', 'date'),
    // Leave no shared query for the next isolated session. Only clear after
    // verifying that the complete collection still belongs to this path.
    snapshot(id, sources.saved), local('clear'), local('clear', 'click'), local('cleared', 'observe', { absent: ['clear'] }));
  (page.journeys ??= []).push(visit(name, fields, steps, route ? values : undefined));
}

export function bindHistory(get, links) {
  const booking = guest(get, links);
  const number = pattern => get('req-7-4').source(pattern).id;
  const route = pattern => get('req-7-7').source(pattern).id;
  const clear = pattern => get('req-7-5').source(pattern).id;
  const byNumber = {
    given: number(/^- Given A signed-in customer with no earlier status queries/),
    query: number(/^- When Select Flight number, query JD5162 for two days from today/),
    saved: number(/^Each flight-number-named history action reopens that flight and date/),
    restore: number(/^- Then Flight details reopens for JD5162, Chengdu and Guangzhou with the original departure date/),
  };
  const byRoute = {
    given: route(/^- Given A signed-in customer with no previous flight-status queries/),
    query: route(/^- When Select Route, enter Shanghai, Beijing and two days from today/),
    saved: route(/^Activating that history action restores the route and date/),
    result: route(/^- Then The route query reruns with exactly MU5234 displaying Shanghai and Beijing/),
    restore: route(/^route fields and Departure date restore the same criteria/),
  };
  const removal = {
    given: clear(/^- Given A signed-in customer has queried MU5234 for departure two days from today/),
    saved: clear(/^Search history shows MU5234/),
    action: clear(/^- When Click Clear history within Search history and reload/),
    result: clear(/^- Then MU5234 history action disappears and No search history is displayed, both before and after reload/),
    reload: clear(/^Removed entries stay absent after reopening or reload/),
  };
  member(get, 'req-7-4', memberHistory[0], byNumber);
  member(get, 'req-7-7', memberHistory[1], byRoute, { route: true });
  member(get, 'req-7-5', memberHistory[2], removal, { clear: true });
  return { booking, byNumber, byRoute, removal };
}
