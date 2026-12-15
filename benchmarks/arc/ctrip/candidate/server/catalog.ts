import { airports } from '../src/model.ts';
import type { Fare, Flight, Group, Leg } from '../src/model.ts';

const routes = [
  ['PEK', 'PVG', 'Air China', 'CA1501', 'CA1502', '08:30', '10:45', '2h 15m', 680],
  ['PEK', 'PVG', 'China Eastern', 'MU5106', 'MU5107', '13:15', '15:30', '2h 15m', 760],
  ['PEK', 'CAN', 'Air China', 'CA1315', 'CA1316', '09:25', '12:45', '3h 20m', 890],
  ['PVG', 'CAN', 'China Southern', 'CZ3524', 'CZ3525', '10:00', '12:35', '2h 35m', 720],
  ['PVG', 'CTU', 'China Eastern', 'MU5401', 'MU5402', '08:15', '11:25', '3h 10m', 820],
  ['PVG', 'SZX', 'China Eastern', 'MU5331', 'MU5332', '09:40', '12:10', '2h 30m', 740],
  ['PVG', 'NRT', 'China Eastern', 'MU523', 'MU524', '09:05', '13:05', '3h', 1260],
  ['PEK', 'NRT', 'Air China', 'CA925', 'CA926', '09:35', '14:00', '3h 25m', 1390],
  ['CAN', 'SIN', 'China Southern', 'CZ3039', 'CZ3040', '10:55', '15:05', '4h 10m', 1480],
  ['PVG', 'SIN', 'Singapore Airlines', 'SQ827', 'SQ828', '09:10', '14:35', '5h 25m', 1880],
  ['PVG', 'ICN', 'Korean Air', 'KE898', 'KE897', '10:55', '13:55', '2h', 1120],
  ['CAN', 'BKK', 'China Southern', 'CZ357', 'CZ358', '08:35', '10:45', '3h 10m', 1100],
  ['PEK', 'LHR', 'Air China', 'CA937', 'CA938', '14:10', '17:50', '11h 40m', 3260],
  ['PVG', 'CDG', 'China Eastern', 'MU553', 'MU554', '00:15', '07:05', '13h 50m', 3480]
] as const;
const zone: Record<string, string> = { NRT: 'Asia/Tokyo', ICN: 'Asia/Seoul', SIN: 'Asia/Singapore', BKK: 'Asia/Bangkok', CDG: 'Europe/Paris', LHR: 'Europe/London' };
const codes = new Set<string>(airports.map(([code]) => code));
export function validLeg(value: unknown): value is Leg {
  if (!value || typeof value !== 'object') return false;
  const { from, to, date } = value as Leg;
  if (!codes.has(from) || !codes.has(to) || from === to || typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) return false;
  const day = new Date(date + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date;
}
function atLocal(date: string, time: string, airport: string) {
  const wallTime = Date.parse(date + 'T' + time + ':00Z');
  const offset = new Intl.DateTimeFormat('en', { timeZone: zone[airport] ?? 'Asia/Shanghai', timeZoneName: 'longOffset' })
    .formatToParts(wallTime).find(part => part.type === 'timeZoneName')?.value.slice(3);
  return Date.parse(date + 'T' + time + ':00' + (offset || 'Z'));
}
function localTime(at: number, airport: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone[airport] ?? 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}
export function schedule(leg: Leg): Flight[] {
  return routes.flatMap(([origin, destination, airline, outbound, inbound, morning, arrival, duration, amount]) => {
    const reverse = leg.from === destination && leg.to === origin;
    if (!reverse && !(leg.from === origin && leg.to === destination)) return [];
    const number = reverse ? inbound : outbound;
    const depart = reverse ? '16:40' : morning;
    const departureAt = atLocal(leg.date, depart, leg.from);
    const parts = duration.match(/(\d+)h(?: (\d+)m)?/)!;
    const arrive = localTime(departureAt + (Number(parts[1]) * 60 + Number(parts[2] ?? 0)) * 60000, leg.to);
    const fares: Fare[] = [
      { id: 'light', name: 'Economy Light', amount, baggage: '7 kg cabin bag', changes: 'Changes incur a fee plus any fare difference.', refunds: 'Fare is non-refundable.' },
      { id: 'flex', name: 'Economy Flex', amount: amount + 240, baggage: '7 kg cabin bag + 20 kg checked bag', changes: 'Changes allowed. Fare difference may apply.', refunds: 'Refund allowed before departure, subject to a fee.' }
    ];
    return [{ ...leg, airline, number, depart, arrive: arrive || arrival, duration, departureAt, fares, id: [leg.from, leg.to, leg.date, number].join('_') }];
  });
}
export function findFlight(id: string) {
  const [from, to, date] = id.split('_');
  const leg = { from, to, date };
  return validLeg(leg) ? schedule(leg).find(item => item.id === id) : undefined;
}
export function searchFlights(legs: Leg[], available: (flightId: string, fareId: string) => boolean): Group[] {
  return legs.map(leg => ({
    leg,
    flights: schedule(leg).map(flight => ({ ...flight, fares: flight.fares.filter(fare => available(flight.id, fare.id)) }))
      .filter(flight => flight.fares.length > 0)
  }));
}
