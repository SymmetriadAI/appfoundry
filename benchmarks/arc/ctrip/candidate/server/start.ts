import { resolve } from 'node:path';
import { createTravelServer } from './http.ts';

const server = createTravelServer({
  file: resolve(process.env.TRAVEL_DATA ?? '.travel-data/orders.json'),
  dist: resolve('dist'),
  secureCookies: process.env.TRAVEL_SECURE_COOKIES === '1',
  onSweepError: error => console.error('Order expiry will retry:', (error as Error).message)
});
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4173);
server.listen(port, host, () => {
  const address = server.address();
  console.log('Ctrip Travel listening at http://' + host + ':' + (typeof address === 'object' ? address?.port : port));
});
