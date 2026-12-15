// Optional experiment. Names and actions come from the public requirements.
// Roles, state IDs and field labels are explicit instrumentation choices.
const group = name => ({ role: 'group', name });
const status = name => ({ role: 'status', name, read: 'text' });
const input = name => ({ role: 'textbox', name, read: 'value', depth: 0 });
const button = (name, within) => ({ state: 'default', role: 'button', name, ...(within && { within }) });
const field = (key, label, from = status(label)) => ({ key, from, to: status(label) });
const main = { role: 'navigation' };
const critical = (key, control) => ({ key, critical: true, ...control });
const step = (feature, action, control, value) => ({
  feature: 'req-' + feature, action, ...(control && { control }), ...(value && { value }),
});
const visit = (id, menu, feature, target) => ({
  id, locale: 'en', steps: [
    ...menu.map(control => step('1-1', 'click', control)), step(feature, 'observe', target),
  ],
});
const heading = (owner, page, name) => ({ owner, page, controls: [
  [owner, critical('title', { state: 'default', role: 'heading', name })],
] });
const cities = [
  step('2-2', 'fill', 'origin', 'Chengdu'), step('2-2', 'fill', 'destination', 'Guangzhou'),
];
const namedForm = (id, page, name, first, value, next) => {
  const owner = 'REQ-' + id.replace('-', '.');
  const field = (key, label) => [owner, critical(key, {
    state: 'default', role: 'textbox', name: label, within: { role: 'form', name },
  })];
  return { owner, page, controls: [field('first-field', first), field('next-field', next)],
    journeys: [{ id: 'edit-' + page, locale: 'en', steps: [
      step(id, 'fill', 'first-field', value), step(id, 'observe', 'next-field'),
    ] }] };
};

export const ctripChecks = {
  app: 'ctrip', yamlSha256: 'ccbd3a4a99c613b3e4ca2649f634b83a2c740ce7387f80803fe3302777e411c9',
  bindings: [
    { owner: 'REQ-1.1', page: 'home', controls: [
      ['REQ-1.1', critical('login', { state: 'default', role: 'link', name: 'Log in', within: main })],
      ['REQ-1.1', critical('register', { state: 'default', role: 'link', name: 'Register', within: main })],
      ['REQ-7.1', critical('flights', button('Flights'))],
      ['REQ-7.1', critical('status', { state: 'flights-open', role: 'link', name: 'Flight status' })],
      ['REQ-9.1', critical('services', { state: 'flights-open', role: 'button', name: 'More services' })],
      ['REQ-8.1', critical('vouchers', { state: 'services-open', role: 'link', name: 'Reimbursement vouchers' })],
      ['REQ-9.1', critical('airports', { state: 'services-open', role: 'link', name: 'Airport guide' })],
    ], journeys: [
      visit('open-login', ['login'], '1-2', 'account'),
      visit('open-registration', ['register'], '1-6', 'consent'),
      visit('open-vouchers', ['flights', 'services', 'vouchers'], '8-1', 'title'),
      visit('open-airports', ['flights', 'services', 'airports'], '9-1', 'title'),
      { id: 'status-by-route', locale: 'en', preview: true, steps: [
        step('1-1', 'click', 'flights'), step('1-1', 'click', 'status'),
        step('7-1', 'check', 'number'), step('7-1', 'check', 'route'), step('7-3', 'observe', 'origin'),
      ] },
    ] },
    { owner: 'REQ-1.2', page: 'login', controls: [
      ['REQ-1.2', critical('account', { state: 'default', role: 'textbox', name: 'Account' })],
    ] },
    { owner: 'REQ-1.6', page: 'register', controls: [
      ['REQ-1.6', critical('consent', button('Agree and continue'))],
    ] },
    { owner: 'REQ-2.1', page: 'home', controls: [
      ['REQ-2.1', critical('round-trip', { state: 'default', role: 'radio', name: 'Round trip' })],
      ['REQ-2.1', critical('return', { state: 'round-trip', role: 'button', name: 'Return date' })],
    ], journeys: [{ id: 'return-date', locale: 'en', preview: true, steps: [
      step('2-1', 'check', 'round-trip'), step('2-1', 'observe', 'return'),
    ] }] },
    { owner: 'REQ-2.2', page: 'home', entry: button('Swap cities'), controls: [
      ['REQ-2.2', critical('origin', { state: 'default', role: 'textbox', name: 'Origin' })],
      ['REQ-2.2', critical('destination', { state: 'default', role: 'textbox', name: 'Destination' })],
      ['REQ-2.4', critical('search', button('Search flights'))],
    ], journeys: [
      { id: 'swap-cities', locale: 'en', preview: true, steps: [
        ...cities, step('2-2', 'click'), step('2-2', 'value', 'origin', 'Guangzhou'),
        step('2-2', 'value', 'destination', 'Chengdu'),
      ] },
      { id: 'book-economy', locale: 'en', preview: true, steps: [
        ...cities, { ...step('2-3', 'selectDate'),
          date: { daysFromToday: 2, timeZone: 'Asia/Shanghai', formats: ['iso', 'long'] } },
        step('2-2', 'click', 'search'), step('2-11', 'click'),
        { ...step('2-12', 'click'), parameters: { flight: 'JD5162' } }, step('3-1', 'observe', 'reminders'),
      ] },
    ] },
    { owner: 'REQ-2.3', page: 'home', entry: { ...button('Departure date'), critical: true } },
    { owner: 'REQ-2.11', page: 'flight-results', entry: { ...button('Show fares', group('Flight JD5162')), critical: true } },
    { owner: 'REQ-2.12', page: 'flight-results', entry: {
      ...button('Book', [group('Flight ${flight}'), group('Economy fare')]), critical: true,
      transfer: { feature: 'req-3-1', state: 'default', carry: [
        field('flight', 'Flight number', { ...status('Flight number'), depth: 1 }),
        field('origin', 'Origin', input('Origin')),
        field('destination', 'Destination', input('Destination')),
        field('date', 'Departure date', { ...status('Departure date'), depth: 0 }),
        field('cabin', 'Cabin'), field('fare', 'Fare'),
      ] },
    } },
    { owner: 'REQ-3.1', page: 'booking', controls: [
      ['REQ-3.1', critical('reminders', button('Show reminder details', group('Travel reminders')))],
    ] },
    namedForm('5-3', 'traveler-form', 'Add traveler', 'Full name', 'Wang Wu', 'ID number'),
    namedForm('5-5', 'address-form', 'Add address', 'Recipient', 'Zhang San', 'City'),
    namedForm('5-7', 'contact-form', 'Add contact', 'Contact name', 'Zhang San', 'Mobile number'),
    namedForm('5-9', 'invoice-title-form', 'Add invoice title', 'Invoice title', 'Shanghai Create Technology Co., Ltd.', 'Taxpayer ID'),
    { owner: 'REQ-6.3', page: 'account-security', controls: [
      ['REQ-6.6', critical('email', { role: 'link', state: 'default', name: 'Change',
        within: { role: 'region', name: 'Bound email' } })],
    ], journeys: [{ id: 'change-email', locale: 'en', steps: [
      step('6-3', 'click', 'email'), step('6-6', 'observe', 'send'),
    ] }] },
    { owner: 'REQ-6.6', page: 'change-email', controls: [
      ['REQ-6.6', critical('send', button('Send verification code'))],
    ] },
    { owner: 'REQ-7.1', page: 'flight-status', controls: [
      ['REQ-7.1', critical('number', { state: 'default', role: 'radio', name: 'Flight number' })],
      ['REQ-7.1', critical('route', { state: 'default', role: 'radio', name: 'Route' })],
    ] },
    { owner: 'REQ-7.3', page: 'flight-status', controls: [
      ['REQ-7.3', critical('origin', { state: 'route-query', role: 'textbox', name: 'Origin' })],
    ] },
    heading('REQ-8.1', 'reimbursement-vouchers', 'Reimbursement vouchers'),
    heading('REQ-9.1', 'airport-guide', 'Airport guide'),
  ],
};
