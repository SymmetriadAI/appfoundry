import {
  bookable, cityName, duration, intervals, money, secondClass, shortDate, timeMarkup, weekday,
} from './timetable.ts'
import type { Connection, Criteria, Filters, Service, Sort, SortKey } from './timetable.ts'

export const marker = (feature: string, state: string) => `data-af-feature="${feature}" data-af-state="${state}"`
export const sortLabels: Record<SortKey, string> = {
  departure: 'Departure Time', duration: 'Travel time', arrival: 'Arrival Time',
}

const paths: Record<string, string> = {
  train: '<rect x="5" y="3" width="14" height="15" rx="3"/><path d="M5 11h14m-7-8v8M8 18l-2 3m10-3 2 3"/><path d="M8 14h.01m8 0h.01" stroke-width="2.5"/>',
  departure: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  arrival: '<path d="M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  calendar: '<rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8 3v6m8-6v6M4 11h16m-11 5h2m3 0h2"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/><circle cx="8" cy="7" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/>',
}

export const icon = (name: string) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`

export function dayButtons(dates: string[], selected: string, action: 'pick-date' | 'travel-date') {
  return dates.map((date, index) => {
    const day = index === 0 ? 'today' : index === 1 ? 'tomorrow' : weekday(date)
    return `<button type="button" data-${action}="${date}" aria-label="${date}" aria-pressed="${date === selected}">
      <span>${day}</span><strong>${shortDate(date)}</strong>
    </button>`
  }).join('')
}

export function resultsFrame(criteria: Criteria, dates: string[], source: 'search' | 'tickets' | 'day', changedDay: boolean) {
  return `
    <div class="results-title">
      <div><p class="overline"><span></span> JOURNEY COMPARISON</p>
        <h2 id="result-title" tabindex="-1" ${source === 'tickets' ? marker('open-tickets', 'default-route') : ''}>
          ${cityName(criteria.from)} - ${cityName(criteria.to)}
        </h2>
      </div>
      <span class="service-date" ${changedDay ? marker('switch-day', 'updated') : ''}>${weekday(criteria.date)}, ${shortDate(criteria.date)}</span>
    </div>
    <section class="travel-dates" aria-labelledby="travel-title">
      <h3 id="travel-title">Travel dates</h3>
      <div class="days">${dayButtons(dates, criteria.date, 'travel-date')}</div>
    </section>
    <div id="filter-area"></div>
    <div id="matches"></div>`
}

const option = (value: string, current: string) =>
  `<option${value === current ? ' selected' : ''}>${value}</option>`

export function filterPanel(trains: Service[], filters: Filters) {
  const select = (key: keyof Filters, label: string, values: readonly string[]) =>
    `<label><span>${label}</span><select data-filter="${key}">${values.map(value => option(value, filters[key])).join('')}</select></label>`
  return `
    <section class="filters" aria-labelledby="filter-title">
      <div class="filter-heading"><h3 id="filter-title">${icon('filter')} Filter</h3>
        <fieldset><legend>Train type</legend><div class="choices">
        ${['All', 'G/C/D', 'Other'].map(value =>
    `<label><input type="radio" name="train-type" data-filter="type" value="${value}" ${value === filters.type ? 'checked' : ''}><span>${value}</span></label>`).join('')}
        </div></fieldset>
      </div>
      ${select('fromStation', 'From Station', ['All', ...new Set(trains.map(train => train.fromStation))])}
      ${select('toStation', 'To Station', ['All', ...new Set(trains.map(train => train.toStation))])}
      ${select('interval', 'Departure time', intervals)}
    </section>`
}

function sortButton(key: SortKey, sort: Sort | null, group: 'direct' | 'connections') {
  const current = sort?.key === key
  return `<button type="button" class="sort-button${current ? ' sorted' : ''}" data-sort="${key}" data-sort-group="${group}" ${group === 'connections' ? `aria-pressed="${current}" title="${current ? (sort.direction === 1 ? 'Ascending' : 'Descending') : 'Sort'}"` : ''}>
    ${sortLabels[key]} <span aria-hidden="true">${current ? (sort.direction === 1 ? '↑' : '↓') : '↕'}</span>
    ${group === 'connections' && current ? `<span class="sr-only" aria-hidden="true">, ${sort.direction === 1 ? 'ascending' : 'descending'}</span>` : ''}
  </button>`
}

const bookButton = (id: string, enabled: boolean) =>
  `<button type="button" class="book" data-book="${id}" ${enabled ? '' : 'disabled'}>Book <span aria-hidden="true">↗</span></button>`

export function directTable(trains: Service[], sort: Sort | null) {
  return `
  <table class="train-table" aria-label="Direct trains" role="table">
    <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Train No.</th>
    ${(['departure', 'duration', 'arrival'] as const).map(key =>
    `<th scope="col" role="columnheader"${sort?.key === key ? ` aria-sort="${sort.direction === 1 ? 'ascending' : 'descending'}"` : ''}>${sortButton(key, sort, 'direct')}</th>`).join('')}
    <th scope="col" role="columnheader">Price</th></tr></thead>
    <tbody role="rowgroup">${trains.map(train => {
    const fare = secondClass(train)
    return `<tr role="row" data-train="${train.id}">
      <td class="train-number"><strong class="train-id">${train.id}</strong> <small>${/^[GCD]/.test(train.id) ? 'High-speed' : 'Conventional'}</small></td>
      <td role="cell"><strong class="train-time">${timeMarkup(train.departure)}</strong><small>${train.fromStation}</small></td>
      <td role="cell"><span class="duration">${duration(train.duration)}</span></td>
      <td role="cell"><strong class="train-time">${timeMarkup(train.arrival)}</strong><small>${train.toStation}</small></td>
      <td role="cell"><div class="fare-wrap" ${marker('read-fares', 'fares')}><div>
        <small>${fare.name}</small> <strong>${money(fare.price)}</strong>
        <small class="${fare.inventory ? 'available' : 'sold-out'}">${fare.inventory ? 'Available' : 'Sold out'}</small>
      </div>${bookButton(train.id, bookable(train))}</div></td>
    </tr>`
  }).join('')}</tbody></table>`
}

export function emptyState(filtered: boolean) {
  return `<div class="empty" ${filtered ? '' : marker('read-fares', 'empty')}>
    <img src="./no-trains.svg" width="104" height="70" alt="No trains">
    <h3>${filtered ? 'No trains match these filters' : 'No direct trains'}</h3>
    <p>${filtered ? 'Change a filter to see more services.' : 'sorry, according to your inquiry condition, there is no train at present.'}</p>
  </div>`
}

function leg(train: Service, index: number) {
  return `<div class="leg">
    <div><small>LEG ${index}</small><strong class="train-id">${train.id}</strong></div>
    <div><strong class="train-time">${timeMarkup(train.departure)}</strong><small>${train.fromStation}</small></div>
    <div class="leg-duration">${duration(train.duration)}</div>
    <div><strong class="train-time">${timeMarkup(train.arrival)}</strong><small>${train.toStation}</small></div>
    <strong>${money(secondClass(train).price)}</strong>
  </div>`
}

export function connectionList(plans: Connection[], sort: Sort | null) {
  return `
    <section class="transfers" aria-labelledby="transfers-title" ${marker('connect-trains', 'connections')}>
      <div class="transfer-head"><h3 id="transfers-title">Transfer plans</h3>
        <div class="transfer-sorts" aria-label="Sort transfer plans">
          ${(['departure', 'duration', 'arrival'] as const).map(key => sortButton(key, sort, 'connections')).join('')}
        </div>
      </div>
      <div class="transfer-list" ${sort ? marker('sort-connections', 'ordered') : ''}>
        ${plans.map(plan => `<article class="connection" data-connection="${plan.first.id}">
          <h4>Via ${plan.first.to}</h4>
          ${leg(plan.first, 1)}
          <p class="waiting">${icon('train')} Transfer waiting ${duration(plan.waiting)}</p>
          ${leg(plan.second, 2)}
          <div class="connection-foot"><span>Total travel time: <strong>${plan.duration} minutes</strong></span>
            <strong>${money(secondClass(plan.first).price + secondClass(plan.second).price)}</strong>
            ${bookButton(plan.first.id, bookable(plan.first) && bookable(plan.second))}
          </div>
        </article>`).join('')}
      </div>
    </section>`
}

function fareTable(train: Service) {
  return `<table class="fare-table">
    <caption>Fares for ${train.id}</caption>
    <thead><tr><th scope="col">Class</th><th scope="col">Price</th><th scope="col">Availability</th></tr></thead>
    <tbody>${train.fares.map(fare => `<tr><th scope="row">${fare.name}</th>
      <td>￥${fare.price.toFixed(1)}</td><td class="${fare.inventory ? 'available' : 'sold-out'}">
        ${fare.inventory ? `Available · ${fare.inventory} left` : 'Sold out'}</td></tr>`).join('')}</tbody>
  </table>`
}

export function journeyDetails(first: Service, date: string, plan?: Connection) {
  return `<p class="dialog-date">${weekday(date)}, ${shortDate(date)} · China Standard Time</p>
    ${leg(first, 1)}
    ${plan ? `<p class="waiting">Transfer waiting ${duration(plan.waiting)}</p>${leg(plan.second, 2)}
    <p>Total travel time: <strong>${plan.duration} minutes</strong></p>` : ''}
    ${fareTable(first)}${plan ? fareTable(plan.second) : ''}
    <p class="dialog-note">This local summary is for comparison. No reservation or payment is made.</p>`
}
