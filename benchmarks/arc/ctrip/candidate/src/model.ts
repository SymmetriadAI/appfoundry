export const airports = [
  ['PEK', 'Beijing', 'Capital'], ['PVG', 'Shanghai', 'Pudong'],
  ['CAN', 'Guangzhou', 'Baiyun'], ['CTU', 'Chengdu', 'Shuangliu'],
  ['SZX', 'Shenzhen', 'Bao’an'], ['HKG', 'Hong Kong', 'International'],
  ['NRT', 'Tokyo', 'Narita'], ['SIN', 'Singapore', 'Changi'],
  ['ICN', 'Seoul', 'Incheon'], ['BKK', 'Bangkok', 'Suvarnabhumi'],
  ['LHR', 'London', 'Heathrow'], ['CDG', 'Paris', 'Charles de Gaulle']
] as const;

export interface Leg { from: string; to: string; date: string }
export interface Flight extends Leg {
  id: string; airline: string; number: string; depart: string; arrive: string;
  duration: string; departureAt: number; fares: Fare[];
}
export interface Fare { id: string; name: string; amount: number; baggage: string; changes: string; refunds: string }
export interface Group { leg: Leg; flights: Flight[] }
export type Status = 'Unpaid' | 'Paid' | 'Closed';
export interface Order {
  ref: string; flight: Flight; fare: Fare; passenger: string; deadline: number;
  status: Status; reason?: 'expired' | 'cancelled'; attempt?: string;
  paymentFailed: boolean; history: { event: string; at: number }[];
}
export const city = (code: string) => airports.find(([id]) => id === code)?.[1] ?? code;
export const money = (amount: number) => 'CNY ' + new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(amount);
export function dateLabel(date: string) {
  return new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'));
}
