import { airports, city, dateLabel, money } from './model.ts';
import type { Flight, Group, Leg } from './model.ts';
import { api, app, codeOf, escape, icon, message } from './ui.ts';

type Mode = 'One way' | 'Round trip' | 'Multi-city';
const modes: Mode[] = ['One way', 'Round trip', 'Multi-city'];
const blank = (): Leg => ({ from: '', to: '', date: '' });
const samples = [
  { from: 'PEK', to: 'PVG', category: 'Domestic' },
  { from: 'PVG', to: 'NRT', category: 'International' },
  { from: 'CAN', to: 'SIN', category: 'International' }
];
let mode: Mode = 'One way';
let legs = [blank(), blank()];
let returnDate = '';
let returnOpen = false;
let generation = 0;
let groups: Group[] = [];
let selecting = false;
let openFare = '';
let root: HTMLElement;
let openCheckout: (flight: Flight, fareId: string) => void;

function normalized(value: string) {
  const query = value.trim().toLowerCase();
  return airports.find(([code, name, airport]) =>
    [code, name, name + ' (' + code + ')', name + ' ' + airport].some(item => item.toLowerCase() === query))?.[0] ?? '';
}
function routeForm(leg: Leg, index: number) {
  const labeled = (name: string) => mode === 'Multi-city' ? name + ' · Leg ' + (index + 1) : name;
  return `
    <div class="leg">${mode === 'Multi-city' ? '<div class="leg-name">Leg ' + (index + 1) + (index > 1 ? ' <button type="button" class="text-button" data-remove="' + index + '">Remove leg</button>' : '') + '</div>' : ''}
    <div class="fields">
      <label><span>From</span><input autocomplete="off" list="airports" aria-label="${labeled('From')}" data-leg="${index}" data-key="from" value="${escape(leg.from)}" placeholder="City or airport"></label>
      <button type="button" class="swap" data-swap="${index}" aria-label="Swap origin and destination${mode === 'Multi-city' ? ' for leg ' + (index + 1) : ''}">${icon('swap')}</button>
      <label><span>To</span><input autocomplete="off" list="airports" aria-label="${labeled('To')}" data-leg="${index}" data-key="to" value="${escape(leg.to)}" placeholder="City or airport"></label>
      <label class="date-field"><span>Departure date</span><input type="date" aria-label="${labeled('Departure date')}" data-leg="${index}" data-key="date" value="${escape(leg.date)}"></label>
      ${mode === 'Round trip' ? '<div class="date-field"><span>Return date</span><div id="return-field">' + returnControl() + '</div></div>' : ''}
    </div></div>`;
}
function returnControl() {
  return returnOpen
    ? '<input type="date" aria-label="Return date" id="return-date" value="' + escape(returnDate) + '">'
    : '<button type="button" class="add-return" id="add-return">' + icon('plus') + ' Add return</button>';
}
function formContents() {
  return `
    <div class="trip-types" role="group" aria-label="Trip type">${modes.map(item => `<button type="button" class="trip" aria-pressed="${item === mode}" data-mode="${item}">${item}</button>`).join('')}</div>
    <div class="legs">${(mode === 'Multi-city' ? legs : legs.slice(0, 1)).map(routeForm).join('')}</div>
    ${mode === 'Multi-city' && legs.length < 6 ? '<button type="button" class="text-button add-leg" id="add-leg">' + icon('plus') + ' Add leg</button>' : ''}
    <datalist id="airports">${airports.map(([code, name, airport]) => `<option value="${name} (${code})">${airport}</option>`).join('')}</datalist>
    <div id="criteria-error"></div>
    <div class="form-actions"><button class="text-button reset" type="button" id="reset">${icon('reset')} Reset</button>
      <button type="submit" class="primary search" data-primary-action>${icon('search')} Search flights</button>
    </div>`;
}
function guides() {
  return `<section class="route-guide" aria-labelledby="sample-heading">
    <div class="section-head"><h2 id="sample-heading">Sample routes</h2><span>Local flight catalog</span></div>
    <div class="route-strip">${samples.map(({ from, to, category }, index) => `
      <button type="button" class="route-pick" data-sample="${index}" aria-label="Use sample route ${city(from)} to ${city(to)}">
        <span class="route-category">${category}</span>
        <span class="route-codes"><b>${from}</b><i></i>${icon('plane')}<i></i><b>${to}</b></span>
        <span class="route-city">${city(from)} <span>→</span> ${city(to)}</span>
        <span class="route-next">${icon('arrow')}</span>
      </button>`).join('')}</div>
  </section>`;
}
export function renderFlights(container: HTMLElement, checkout: typeof openCheckout, notice = '') {
  root = container;
  openCheckout = checkout;
  root.innerHTML = `
    <section class="flight-hero">
      <div class="hero-copy"><div class="eyebrow">${icon('plane')} FLIGHT BOOKING</div><h1>Find your flight<span>.</span></h1>
      <p>Search flights within China and across borders.</p></div>
      <div class="hero-art" aria-hidden="true"><div class="radar-ring ring-one"></div><div class="radar-ring ring-two"></div><div class="radar-ring ring-three"></div>
        <span class="art-label art-origin">PEK</span><span class="art-label art-destination">PVG</span>
        <svg class="flight-path" viewBox="0 0 430 210" fill="none"><path d="M39 154C124 5 281 7 386 111" stroke="currentColor" stroke-width="1.5" stroke-dasharray="5 6"/><circle cx="39" cy="154" r="5" fill="currentColor"/><circle cx="386" cy="111" r="5" fill="currentColor"/><path d="m221 32 9-14 7 14 20 10v5l-20-3-1 10 6 5v3l-12-2-12 2v-3l6-5-1-10-20 3v-5Z" fill="currentColor" transform="rotate(92 230 42)"/></svg>
      </div>
    </section>
    <div class="workspace">
      <form id="flight-search" class="search-card" aria-label="Flight search" novalidate>${formContents()}</form>
      <div id="flight-output" aria-live="polite">${notice ? message(notice, true) : guides()}</div>
    </div>`;
  if (notice && groups.length) root.querySelector('#flight-output')!.innerHTML += resultMarkup();
  else if (groups.length) root.querySelector('#flight-output')!.innerHTML = resultMarkup();
  root.addEventListener('input', onInput);
  root.addEventListener('click', onClick as EventListener);
  root.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); void search(); });
}
function invalidate() {
  generation++;
  groups = [];
  selecting = false;
  openFare = '';
  root.querySelector('#flight-output')!.innerHTML = guides();
  root.querySelector('#criteria-error')!.innerHTML = '';
}
function redraw(selector: string) {
  root.querySelector('form')!.innerHTML = formContents();
  root.querySelector<HTMLElement>(selector)?.focus();
}
function onInput(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const { id, value, dataset } = event.target;
  if (id === 'return-date') returnDate = value;
  else if (dataset.leg && dataset.key) legs[Number(dataset.leg)][dataset.key as keyof Leg] = value;
  else return;
  invalidate();
}
function onClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('button');
  if (!button) return;
  const { dataset, id } = button;
  if (dataset.mode && mode !== dataset.mode) {
    mode = dataset.mode as Mode;
    invalidate();
    redraw('[data-mode="' + mode + '"]');
  } else if (id === 'add-return') {
    returnOpen = true;
    invalidate();
    root.querySelector('#return-field')!.innerHTML = returnControl();
    const field = root.querySelector<HTMLInputElement>('#return-date')!;
    field.classList.add('field-enter');
    field.focus();
  } else if (id === 'reset') {
    mode = 'One way';
    legs = [blank(), blank()];
    returnDate = '';
    returnOpen = false;
    invalidate();
    redraw('[aria-label="From"]');
  } else if (dataset.swap !== undefined) {
    const leg = legs[Number(dataset.swap)];
    [leg.from, leg.to] = [leg.to, leg.from];
    invalidate();
    redraw('[data-swap="' + dataset.swap + '"]');
  } else if (id === 'add-leg') {
    legs.push(blank());
    invalidate();
    redraw('[data-key="from"][data-leg="' + (legs.length - 1) + '"]');
  } else if (dataset.remove) {
    legs.splice(Number(dataset.remove), 1);
    invalidate();
    redraw('#add-leg');
  } else if (dataset.sample) {
    const { from, to } = samples[Number(dataset.sample)];
    const date = new Date();
    date.setDate(date.getDate() + 7);
    mode = 'One way';
    legs = [{ from: city(from) + ' (' + from + ')', to: city(to) + ' (' + to + ')', date: date.toLocaleDateString('sv-SE') }, blank()];
    returnOpen = false;
    returnDate = '';
    invalidate();
    redraw('[data-primary-action]');
  } else if (id === 'retry-search') {
    root.querySelector<HTMLButtonElement>('[data-primary-action]')?.focus();
    void search();
  } else if (dataset.flight) {
    const next = openFare === dataset.flight ? '' : dataset.flight;
    openFare = next;
    root.querySelector('#flight-output')!.innerHTML = resultMarkup();
    [...root.querySelectorAll<HTMLButtonElement>('[data-flight]')].find(item => item.dataset.flight === dataset.flight)?.focus();
  } else if (dataset.fare && dataset.forFlight) {
    const flight = groups.flatMap(group => group.flights).find(item => item.id === dataset.forFlight);
    if (flight && openFare === flight.id) void choose(flight, dataset.fare);
  }
}
async function search() {
  invalidate();
  const current = generation;
  const criteria = (mode === 'Multi-city' ? legs : legs.slice(0, 1)).map(leg => ({ from: normalized(leg.from), to: normalized(leg.to), date: leg.date }));
  const invalid = criteria.findIndex(({ from, to, date }) => !from || !to || !date || from === to);
  const error = root.querySelector('#criteria-error')!;
  if (invalid >= 0) {
    const { from, to, date } = criteria[invalid];
    error.innerHTML = message(from && from === to ? 'Choose different origin and destination airports.' : 'Choose a valid origin and destination, and enter a departure date for every leg.', true);
    root.querySelector<HTMLInputElement>('[data-leg="' + invalid + '"][data-key="' + (!from ? 'from' : !to || from === to ? 'to' : !date ? 'date' : 'from') + '"]')?.focus();
    return;
  }
  if (mode === 'Round trip') {
    if (!returnDate || returnDate < criteria[0].date) {
      error.innerHTML = message(returnDate ? 'Return date must be on or after the departure date.' : 'Add a return date to search for a round trip.', true);
      root.querySelector<HTMLElement>('#return-date, #add-return')?.focus();
      return;
    }
    criteria.push({ from: criteria[0].to, to: criteria[0].from, date: returnDate });
  }
  const output = root.querySelector('#flight-output')!;
  output.innerHTML = message('Searching flights…');
  try {
    const matches = await api<Group[]>('flights/search', { legs: criteria });
    if (generation !== current || !output.isConnected) return;
    groups = matches;
    output.innerHTML = resultMarkup();
  } catch {
    if (generation !== current || !output.isConnected) return;
    output.innerHTML = message('Flights could not load. Your search is saved here.', true) + '<button type="button" class="secondary" id="retry-search">Retry search</button>';
  }
}
async function choose(flight: Flight, fareId: string) {
  if (selecting) return;
  const current = generation;
  const output = root.querySelector('#flight-output')!;
  selecting = true;
  try {
    await api('flights/check', { flightId: flight.id, fareId });
    if (generation === current && output.isConnected) openCheckout(flight, fareId);
  } catch (error) {
    if (generation !== current || !output.isConnected) return;
    const focused = document.activeElement;
    output.querySelector('.notice')?.remove();
    output.insertAdjacentHTML('afterbegin', message(codeOf(error) === 'fare-unavailable' ? 'That fare is no longer available. Choose another fare or search again.' : 'Could not check this fare. Please try again.', true));
    if (focused instanceof HTMLElement) focused.focus();
  } finally {
    if (generation === current) selecting = false;
  }
}
function resultMarkup() {
  const count = groups.reduce((total, group) => total + group.flights.length, 0);
  return `<section class="results" aria-labelledby="results-title">
    <div class="section-head"><h2 id="results-title">Flight results</h2><span>${count} ${count === 1 ? 'flight' : 'flights'} found</span></div>
    ${!count ? message('No flights found. Try a different route or departure date.') : ''}
    ${groups.map(({ leg, flights }, index) => `<div class="result-leg">
    <h3>Leg ${index + 1} · ${city(leg.from)} → ${city(leg.to)}</h3><p class="muted">${dateLabel(leg.date)} · Local airport times</p>
    ${flights.length ? flights.map(flight => `
      <article class="flight-card">
        <div class="flight-row">
          <div class="airline"><span class="airline-icon">${icon('plane')}</span><div><strong>${flight.airline}</strong><small>${flight.number}</small></div></div>
          <div class="flight-times"><span><strong>${flight.depart}</strong><small>${flight.from}</small></span><span class="time-track"><small>${flight.duration}</small><i></i><small>Nonstop</small></span><span><strong>${flight.arrive}</strong><small>${flight.to}</small></span></div>
          <div class="flight-price"><small>From</small><strong>${money(Math.min(...flight.fares.map(fare => fare.amount)))}</strong></div>
          <button type="button" class="secondary" data-flight="${flight.id}" aria-expanded="${openFare === flight.id}">${openFare === flight.id ? 'Hide fares' : 'See fares'}</button>
        </div>
        ${openFare === flight.id ? '<div class="fare-grid field-enter">' + flight.fares.map(fare => `<div class="fare"><h4>${fare.name}</h4><strong>${money(fare.amount)}</strong><ul><li>${fare.baggage}</li><li>${fare.changes}</li><li>${fare.refunds}</li></ul><button type="button" class="primary" data-fare="${fare.id}" data-for-flight="${flight.id}">Choose ${fare.name}</button></div>`).join('') + '</div>' : ''}
      </article>`).join('') : '<p class="empty-leg">No matching flights for this leg.</p>'}</div>`).join('')}
  </section>`;
}
export const invalidateFlightsOnLeave = () => { generation++; selecting = false; };
