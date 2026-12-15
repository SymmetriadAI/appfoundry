import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { findFlight, searchFlights, validLeg } from './catalog.ts';
import { Problem, Store, validToken } from './store.ts';
import type { Access, StoreOptions } from './store.ts';

interface Options extends StoreOptions {
  dist: string; secureCookies?: boolean;
  sweepMs?: number; beforeOperation?: (operation: string) => void | Promise<void>;
  onSweepError?: (error: unknown) => void;
}
const contentTypes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
function send(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type'] !== 'application/json') throw new Problem('invalid-request', 415);
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new Problem('invalid-request', 403);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new Problem('invalid-request', 413);
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  throw new Problem('invalid-request');
}
const string = (value: unknown) => typeof value === 'string' ? value : '';

export function createTravelServer(options: Options) {
  const store = new Store(options);
  const server = createServer((req, res) => {
    void handle(req, res).catch(error => {
      if (res.headersSent) { res.end(); return; }
      send(res, { code: error instanceof Problem ? error.message : 'local-error' }, error instanceof Problem ? error.status : 503);
    });
  });
  const sweep = () => {
    try { store.sweep(); }
    catch (error) { options.onSweepError?.(error); }
  };
  const timer = setInterval(sweep, options.sweepMs ?? 500);
  timer.unref();
  server.once('listening', sweep);
  server.once('close', () => clearInterval(timer));
  const root = resolve(options.dist);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!url.pathname.startsWith('/api/')) {
      if (url.pathname === '/') { res.writeHead(302, { Location: '/flights' }); res.end(); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem('invalid-request', 405);
      res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
      const path = resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!path.startsWith(root + sep)) throw new Problem('unavailable', 404);
      const file = extname(path) ? path : resolve(root, 'index.html');
      const data = await readFile(file).catch(() => { throw new Problem('unavailable', 404); });
      res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
      return;
    }
    const route = url.pathname.slice(5);
    const access: Access = {
      session: req.headers.cookie?.match(/(?:^|; *)travel_session=([a-f0-9]{64})(?:;|$)/)?.[1] ?? '',
      guest: string(req.headers['x-checkout-key'])
    };
    const cookie = (id: string) => res.setHeader('Set-Cookie', 'travel_session=' + id + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + (id ? 604800 : 0) + (options.secureCookies ? '; Secure' : ''));
    if (req.method === 'GET') {
      if (route === 'session') { send(res, { user: store.currentUser(access.session) ?? null }); return; }
      if (route === 'orders') {
        const group = url.searchParams.get('group') ?? undefined;
        if (group && group !== 'upcoming' && group !== 'past') throw new Problem('invalid-request');
        await options.beforeOperation?.(group ? 'group-' + group : 'orders');
        send(res, { orders: store.list(access, group), now: store.now() });
        return;
      }
      const ref = /^orders\/(CT-[A-F0-9]{12})$/.exec(route)?.[1];
      if (!ref) throw new Problem('unavailable', 404);
      await options.beforeOperation?.('order-read');
      send(res, { order: store.get(ref, access), now: store.now() });
      return;
    }
    if (req.method !== 'POST') throw new Problem('invalid-request', 405);
    const body = await readBody(req);
    if (route === 'login') {
      await options.beforeOperation?.('login');
      const username = string(body.username).trim();
      cookie(store.logIn(username, string(body.password), access.session));
      send(res, { user: username });
      return;
    }
    if (route === 'logout') { store.logOut(access.session); cookie(''); send(res, {}); return; }
    if (route === 'flights/search') {
      if (!Array.isArray(body.legs) || !body.legs.length || body.legs.length > 6 || !body.legs.every(validLeg)) throw new Problem('invalid-criteria');
      await options.beforeOperation?.('search');
      send(res, searchFlights(body.legs, store.inventory()));
      return;
    }
    if (route === 'flights/check' || route === 'orders') {
      await options.beforeOperation?.(route === 'orders' ? 'submit' : 'fare-check');
      const flight = findFlight(string(body.flightId));
      const fare = flight?.fares.find(item => item.id === body.fareId);
      if (!flight || !fare) throw new Problem('fare-unavailable', 409);
      if (route === 'flights/check') {
        if (!store.inventory()(flight.id, fare.id)) throw new Problem('fare-unavailable', 409);
        send(res, { flight, fare });
        return;
      }
      const passenger = string(body.passenger).trim();
      const submission = string(body.submission);
      if (!passenger || passenger.length > 100 || /[\u0000-\u001f\u007f]/u.test(passenger)) throw new Problem('invalid-passenger');
      if (!validToken(submission)) throw new Problem('invalid-request');
      send(res, { order: store.submit({ flight, fare, passenger }, submission, access), now: store.now() });
      return;
    }
    const action = /^orders\/(CT-[A-F0-9]{12})\/(pay|outcome|cancel-open|cancel|keep)$/.exec(route);
    if (!action) throw new Problem('unavailable', 404);
    const [, ref, operation] = action;
    const id = string(body.id);
    if (operation !== 'pay' && !validToken(id)) throw new Problem('invalid-request');
    if (operation === 'outcome' && typeof body.approved !== 'boolean') throw new Problem('invalid-request');
    await options.beforeOperation?.(operation);
    const order = operation === 'pay' ? store.start(ref, access)
      : operation === 'outcome' ? store.outcome(ref, id, body.approved === true, access)
      : operation === 'cancel-open' ? store.openCancel(ref, id, access)
      : store.cancel(ref, id, operation === 'cancel', access);
    send(res, { order, now: store.now() });
  }
  return server;
}
