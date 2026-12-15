import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

// A local HTTP app with distinct, isolated browser sessions and one real
// shared database. The failure variants alter the product, never the checks.
export async function studio(browser, { swapped = false, stale = false, reused = false } = {}) {
  const sessions = new Map();
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE photo (id TEXT PRIMARY KEY, state TEXT, changed INTEGER); " +
    "INSERT INTO photo VALUES ('a','requested',0), ('b','original',0)");
  const list = db.prepare('SELECT * FROM photo ORDER BY changed DESC, id');
  const load = db.prepare('SELECT * FROM photo WHERE id = ?');
  const update = db.prepare('UPDATE photo SET state = ?, changed = changed + 1 WHERE id = ? AND state = ?');
  const actorFor = { request: 'client', deliver: 'editor', receive: 'client' };
  const titles = { request: 'Request retouch', deliver: 'Deliver photo', receive: 'Check delivery' };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const task = url.pathname.slice(1);
    const actor = sessions.get(req.headers.cookie);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!task) return res.end('<h1>Public sample</h1>');
    if (!Object.hasOwn(actorFor, task) || actorFor[task] !== actor) return res.writeHead(403).end();
    let key = url.searchParams.get('photo');
    if (!key) {
      const rows = list.all().filter(row => task !== 'deliver' || row.state === 'requested');
      return res.end(rows.map(row => `<form><button name="photo" value="${row.id}">Open ${row.id.toUpperCase()}</button></form>`).join(''));
    }
    if (swapped && task === 'deliver') key = 'a';
    if (req.method === 'POST') {
      if (task === 'request') update.run('requested', key, 'original');
      if (task === 'deliver') update.run('delivered', key, 'requested');
    }
    const row = load.get(key);
    if (!row) return res.writeHead(404).end();
    const state = stale && task === 'receive' ? 'requested' : row.state;
    const action = req.method === 'POST' ? `<output aria-label="Photo status">${state}</output>` :
      `<form method="POST"><button>${titles[task]}</button></form>`;
    return res.end(`<output aria-label="Photo ID">private-proof-${row.id}</output>${action}`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const actors = [], order = [], contexts = new Set();
  let disposed = false;
  return {
    actors, order, origin,
    rows: () => list.all().map(({ id, state, changed }) => [id, state, changed]),
    get disposed() { return disposed; },
    async openHandoff() {
      return {
        async openActor({ actor, route, viewport, locale }) {
          actors.push(actor);
          const context = reused && contexts.size ? [...contexts][0] : await browser.newContext({ viewport, locale });
          contexts.add(context);
          const value = String(actors.length);
          sessions.set('session=' + value, actor);
          await context.addCookies([{ name: 'session', value, url: origin }]);
          const page = await context.newPage();
          await page.goto(origin + route);
          order.push(await page.getByRole('button').allTextContents());
          return { page, close: () => reused ? page.close() : context.close() };
        },
        async close() {
          for (const context of contexts) await context.close();
          sessions.clear();
          disposed = true;
        },
      };
    },
    async close() {
      try { for (const context of contexts) await context.close(); }
      finally { server.close(); server.closeAllConnections(); db.close(); }
    },
  };
}
