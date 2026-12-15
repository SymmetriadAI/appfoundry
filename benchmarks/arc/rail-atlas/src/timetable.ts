export const cities = [
  ['Beijing', '北京', 'beijing'], ['Lhasa', '拉萨', 'lasa'],
  ['Shanghai', '上海', 'shanghai'], ['Xian', '西安', 'xian'],
  ['Xining', '西宁', 'xining'], ['Yancheng', '盐城', 'yancheng'],
] as const

export type City = typeof cities[number][0]
export const cityName = (name: City) => {
  const city = cities.find(city => city[0] === name)
  return `${name} (${city?.[1]})`
}

const shanghai = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function today() {
  const parts = shanghai.formatToParts()
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)?.value).join('-')
}

export function offsetDate(date: string, days: number) {
  const instant = new Date(`${date}T00:00:00Z`)
  instant.setUTCDate(instant.getUTCDate() + days)
  return instant.toISOString().slice(0, 10)
}

export function saleDates(start = today()) {
  return Array.from({ length: 15 }, (_, day) => offsetDate(start, day))
}

const shortDateFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', month: 'short', day: 'numeric',
})
const weekdayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' })
const asUtc = (date: string) => new Date(`${date}T00:00:00Z`)
export const shortDate = (date: string) => shortDateFormat.format(asUtc(date))
export const weekday = (date: string) => weekdayFormat.format(asUtc(date))

const dayMinutes = 24 * 60
export function clock(minute: number) {
  const value = minute % dayMinutes
  return [Math.floor(value / 60), value % 60].map(part => String(part).padStart(2, '0')).join(':')
}

export const duration = (minutes: number) => `${Math.floor(minutes / 60)}h ${minutes % 60}m`
export const money = (price: number) => `CNY ${price}`
export const timeMarkup = (minute: number) =>
  `${clock(minute)}${minute >= dayMinutes ? `<sup title="Days after departure">+${Math.floor(minute / dayMinutes)}</sup>` : ''}`

const fareClasses = ['Business-class seat', 'First-class seat', 'Second-class seat', 'Standing ticket'] as const
type Fare = { name: typeof fareClasses[number]; price: number; inventory: number }
type Station = City | 'Shanghai Hongqiao' | 'Beijing South'
export type Service = {
  id: string
  from: City
  to: City
  fromStation: Station
  toStation: Station
  departure: number
  arrival: number
  duration: number
  fares: Fare[]
  tomorrowOnly: boolean
}

function service(
  id: string, from: City, to: City, departure: number, duration: number,
  prices: [number, number][], fromStation: Station = from, toStation: Station = to, tomorrowOnly = false,
): Service {
  return {
    id, from, to, fromStation, toStation, departure, arrival: departure + duration, duration, tomorrowOnly,
    fares: prices.map(([price, inventory], index) => ({ name: prices.length === 1 ? fareClasses[2] : fareClasses[index], price, inventory })),
  }
}

const timetable: readonly Service[] = [
  service('G1001', 'Shanghai', 'Beijing', 480, 300, [[1830, 2], [960, 6], [576, 0], [576, 0]], 'Shanghai Hongqiao', 'Beijing South'),
  service('G1002', 'Shanghai', 'Beijing', 780, 360, [[1880, 0], [995, 3], [600, 18], [600, 5]]),
  service('K1003', 'Shanghai', 'Beijing', 30, 900, [[610, 0], [380, 0], [200, 0], [200, 0]], 'Shanghai', 'Beijing South'),
  service('G2002', 'Shanghai', 'Beijing', 600, 300, [[1830, 1], [960, 4], [576, 12], [576, 0]], 'Shanghai', 'Beijing', true),
  service('G3001', 'Beijing', 'Shanghai', 480, 300, [[1800, 1], [920, 5], [560, 16], [560, 0]]),
  service('D2001', 'Yancheng', 'Beijing', 480, 240, [[200, 12]]),
  service('D2002', 'Yancheng', 'Xian', 360, 240, [[180, 9]]),
  service('D2003', 'Yancheng', 'Xining', 420, 240, [[190, 6]]),
  service('Z21', 'Beijing', 'Lhasa', 780, 1800, [[400, 8]]),
  service('Z22', 'Xian', 'Lhasa', 720, 1680, [[420, 10]]),
  service('Z23', 'Xining', 'Lhasa', 680, 1840, [[410, 7]]),
]

export type Criteria = { from: City; to: City; date: string }
export type SortKey = 'departure' | 'duration' | 'arrival'
export type Sort = { key: SortKey; direction: 1 | -1 }
export type Connection = { first: Service; second: Service; waiting: number } & Record<SortKey, number>

export const secondClass = (train: Service) => train.fares.find(fare => fare.name === fareClasses[2])!
export const bookable = (train: Service) => train.fares.some(fare => fare.inventory > 0)

export function order<T extends Record<SortKey, number>>(items: readonly T[], sort: Sort | null) {
  return sort ? [...items].sort((a, b) => (a[sort.key] - b[sort.key]) * sort.direction) : [...items]
}

export function connectionsFor(from: City, to: City, services: readonly Service[]): Connection[] {
  const plans: Connection[] = []
  for (const first of services.filter(train => train.from === from && train.to !== to)) {
    for (const second of services.filter(train =>
      train.from === first.to && train.to === to && train.fromStation === first.toStation,
    )) {
      const waiting = second.departure - first.arrival
      if (waiting < 30) continue
      plans.push({
        first, second, waiting, departure: first.departure,
        arrival: second.arrival, duration: second.arrival - first.departure,
      })
    }
  }
  return order(plans, { key: 'duration', direction: 1 }).slice(0, 10)
}

export function findJourneys(criteria: Criteria) {
  const isTomorrow = criteria.date === offsetDate(today(), 1)
  const services = timetable.filter(train => !train.tomorrowOnly || isTomorrow)
  const direct = services.filter(train => train.from === criteria.from && train.to === criteria.to)
  return {
    direct,
    connections: direct.length ? [] : connectionsFor(criteria.from, criteria.to, services),
  }
}

export const intervals = ['00:00-24:00', '00:00-06:00', '06:00-12:00', '12:00-18:00', '18:00-24:00'] as const
export type Filters = { type: string; fromStation: string; toStation: string; interval: string }
export const allFilters = (): Filters => ({ type: 'All', fromStation: 'All', toStation: 'All', interval: intervals[0] })

export function filterTrains(trains: readonly Service[], filters: Filters) {
  const intervalIndex = intervals.findIndex(interval => interval === filters.interval)
  const start = (intervalIndex - 1) * 360
  return trains.filter(train =>
    (filters.type === 'All' || /^[GCD]/.test(train.id) === (filters.type === 'G/C/D')) &&
    (filters.fromStation === 'All' || train.fromStation === filters.fromStation) &&
    (filters.toStation === 'All' || train.toStation === filters.toStation) &&
    (intervalIndex <= 0 || (train.departure >= start && train.departure < start + 360)),
  )
}
