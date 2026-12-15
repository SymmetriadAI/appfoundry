import './style.css'
import { cities, cityName, today, saleDates, allFilters, filterTrains, findJourneys, order } from './timetable.ts'
import type { City, SortKey, Sort, Criteria, Filters } from './timetable.ts'
import { icon, dayButtons, resultsFrame, filterPanel, directTable, connectionList, emptyState, journeyDetails } from './view.ts'

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const from = get<HTMLInputElement>('from')
const to = get<HTMLInputElement>('to')
const date = get<HTMLInputElement>('date')
const results = get('results')
const menu = get('booking-menu')
const error = get('form-error')
const dialog = get<HTMLDialogElement>('journey')
const dates = () => saleDates()
date.value = today()
get('planner-icon').innerHTML = icon('train')
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon!) })

function booking(open: boolean) {
  menu.hidden = !open
  get('booking').setAttribute('aria-expanded', String(open))
}
get('booking').parentElement!.addEventListener('mouseenter', () => booking(true))
get('booking').parentElement!.addEventListener('mouseleave', () => booking(false))
get('booking').onclick = () => booking(true)
function hidePickers() {
  for (const el of [from, to, date]) {
    el.setAttribute('aria-expanded', 'false')
    get(el.id + '-panel').hidden = true
  }
}
const tabs = ['Popular', 'ABCDE', 'FGHIJ', 'KLMNO', 'PQRST', 'UVWXYZ']
const match = (input: HTMLInputElement) => cities.find(c => c.some(n => n.toLowerCase() === input.value.trim().toLowerCase()))?.[0]
function picker(input: HTMLInputElement, query = '', tab = 'Popular') {
  hidePickers()
  const panel = get(input.id + '-panel')
  panel.hidden = false
  input.setAttribute('aria-expanded', 'true')
  panel.dataset.afFeature = 'choose-stations'
  panel.dataset.afState = 'chooser'
  if (input === date) {
    panel.innerHTML = dayButtons(dates(), input.value, 'pick-date')
    return
  }
  const options = cities.filter(c => query ? c.some(name => name.toLowerCase().includes(query.toLowerCase())) :
    tab === 'Popular' || tab.includes(c[0][0]))
  panel.innerHTML = query ? '<b>Top destinations</b>' :
    '<div role="tablist">' + tabs.map(name => '<button type="button" role="tab" aria-selected="' +
      (tab === name) + '">' + name + '</button>').join('') + '</div>'
  panel.querySelectorAll('button').forEach(button => {
    button.onclick = () => {
      picker(input, '', button.textContent!)
      panel.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus()
    }
  })
  for (const [city] of options) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = cityName(city)
    b.onclick = () => { input.value = city; error.hidden = true; input.focus(); hidePickers() }
    panel.append(b)
  }
  if (!options.length) panel.insertAdjacentHTML('beforeend', '<p>No matching stations</p>')
}
for (const el of [from, to, date]) {
  el.onfocus = el.onclick = () => picker(el)
  el.oninput = () => { error.hidden = true; picker(el, el.value.trim()) }
  el.onkeydown = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      picker(el, el.value.trim())
      get(el.id + '-panel').querySelector('button')?.focus()
    }
  }
}
document.addEventListener('pointerdown', e => {
  const el = e.target as Element
  if (!el.closest('.field')) hidePickers()
  if (!el.closest('.booking')) booking(false)
})
document.addEventListener('focusin', e => {
  if (!(e.target as Element).closest('.field')) hidePickers()
  if (!(e.target as Element).closest('.booking')) booking(false)
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { hidePickers(); booking(false) }
})
get('date-panel').onclick = event => {
  const day = (event.target as Element).closest('button')?.dataset.pickDate
  if (day) { date.value = day; error.hidden = true; date.focus(); hidePickers() }
}
get('swap').onclick = () => {
  const first = from.value
  from.value = to.value
  to.value = first
  error.hidden = true
}
let current: Criteria | undefined
let filters = allFilters()
let sort: Sort | null = null
let journeys: ReturnType<typeof findJourneys>
function render() {
  const restricted = Object.entries(allFilters()).some(([key, value]) => filters[key as keyof Filters] !== value)
  const rows = order(filterTrains(journeys.direct, filters), sort)
  const plans = order(journeys.connections, sort)
  const activeSort = sort && rows.length ? ' data-af-feature="sort-direct" data-af-state="ordered"' : ''
  const state = restricted ? 'filtered' : 'restored'
  get('matches').innerHTML = '<p class="count" role="status" data-af-feature="refine-results" data-af-state="' +
    state + '">' + (plans.length ? plans.length + ' transfer plans' : rows.length + ' results') + '</p>' +
    (rows.length ? '<div data-af-feature="find-trains" data-af-state="matches"><div' + activeSort + '>' +
      directTable(rows, sort) + '</div></div>' : plans.length ? connectionList(plans, sort) : emptyState(restricted))
}
function invalid(message: string, isDate = false) {
  results.hidden = true
  error.textContent = message
  error.hidden = false
  error.dataset.afFeature = isDate ? 'choose-stations' : 'find-trains'
  error.dataset.afState = isDate ? 'invalid-date' : 'invalid-city'
}
function search(source: 'search' | 'tickets' | 'day' = 'search') {
  hidePickers()
  booking(false)
  const range = dates()
  const a = match(from), b = match(to)
  if (!range.includes(date.value)) return invalid('Please choose a departure date from ' + range[0] + ' through ' + range[14] + '.', true)
  if (!a) return invalid('Please enter a valid departure place.')
  if (!b || a === b) return invalid('Please enter a valid arrival place.')
  error.hidden = true
  from.value = a
  to.value = b
  const changed = !!current && current.date !== date.value
  current = { from: a, to: b, date: date.value }
  journeys = findJourneys(current)
  filters = allFilters()
  sort = null
  results.innerHTML = resultsFrame(current, range, source, changed)
  results.hidden = false
  if (journeys.direct.length) get('filter-area').innerHTML = filterPanel(journeys.direct, filters)
  render()
  get('result-title').focus({ preventScroll: true })
  results.scrollIntoView({ block: 'start' })
}
get('search-form').onsubmit = e => { e.preventDefault(); search() }
function route(a: City, b: City, source: 'tickets' | 'search') {
  from.value = a
  to.value = b
  date.value = today()
  search(source)
}
get('tickets').onclick = () => route('Beijing', 'Shanghai', 'tickets')
document.querySelectorAll<HTMLButtonElement>('[data-route]').forEach(button => {
  const [a, b] = button.dataset.route!.split(',') as City[]
  button.onclick = () => route(a, b, 'search')
})
results.onchange = e => {
  const target = e.target as HTMLInputElement
  if (target.dataset.filter) {
    filters[target.dataset.filter as keyof Filters] = target.value
    render()
  }
}
results.onclick = e => {
  const button = (e.target as Element).closest('button')
  if (!current || !button) return
  const { sort: key, travelDate, book } = button.dataset
  if (key) {
    sort = { key: key as SortKey, direction: sort?.key === key && sort.direction === 1 ? -1 : 1 }
    render()
    results.querySelector<HTMLButtonElement>('[data-sort="' + key + '"]')?.focus({ preventScroll: true })
  } else if (travelDate) {
    date.value = travelDate
    from.value = current.from
    to.value = current.to
    search('day')
  } else if (book) {
    const plan = journeys.connections.find(p => p.first.id === book)
    const first = plan?.first ?? journeys.direct.find(t => t.id === book)
    if (!first) return
    get('journey-content').innerHTML = journeyDetails(first, current.date, plan)
    dialog.showModal()
  }
}
get('close-journey').onclick = () => dialog.close()
