// Install as tests/appfoundry/follow-approval.mjs in the Yingji application.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createSocial } from '../../apps/api/src/social.mjs';
import { openLocalDatabase } from '../../apps/api/src/db.mjs';
import { loadConfig } from '../../apps/api/src/config.mjs';
import { initializeLocal, readInbox } from '../../apps/api/src/local-cli.mjs';
import { createApiServer } from '../../apps/api/src/server.mjs';
import { createWebHost } from '../../scripts/web-host.mjs';

const requester = 'usr_cheng', author = 'usr_lan', third = 'usr_yu';
let browser;
export async function shutdown() { await browser?.close(); }

export async function openDriver() {
  const dir = await mkdtemp(join(tmpdir(), 'yingji-check-'));
  let db, service, page;
  async function close() {
    try { await page?.close(); }
    finally {
      try { await service?.dispose(); }
      finally { try { await db?.close(); } finally { await rm(dir, { recursive: true, force: true }); } }
    }
  }
  try {
    const config = loadConfig({ APP_MODE: 'local', LOCAL_DATA_DIR: dir });
    await initializeLocal(config);
    db = openLocalDatabase(dir);
    const app = createSocial(db, config);
    await app.unfollow(requester, author);
    await app.unfollow(author, requester);
    const active = (a, b) => db.query("SELECT id,state FROM follows WHERE viewer_id=? AND author_id=? AND state!='withdrawn'", a, b);
    return {
      close, absentId: 'req_missing',
      request: direction => direction === 'reverse' ? app.request(author, requester) : app.request(requester, author),
      withdraw: () => app.unfollow(requester, author),
      block: actor => actor === 'author' ? app.block(author, requester) : app.block(requester, author),
      async approve(persona, id) {
        try {
          const response = await app.approve({ requester, author, third }[persona], id);
          assert.equal(response.state, 'following');
          return 'accept';
        } catch (e) {
          if (e.code === 'withdrawn' && e.status === 409) return 'reject';
          if (e.code === 'denied' && e.status === 404) return 'deny';
          throw e;
        }
      },
      async read() {
        let readable;
        try { readable = (await app.detail(requester, 'photo_rain')).id === 'photo_rain'; }
        catch (e) { assert.equal(e.code, 'denied'); readable = false; }
        const forward = await active(requester, author);
        const reverse = await active(author, requester);
        const blocks = await db.query('SELECT * FROM blocks ORDER BY rowid');
        const notices = (await app.notifications(requester)).items.filter(n => n.kind === 'follow-approved' && n.peerId === author);
        const all = await db.query('SELECT * FROM notices ORDER BY rowid');
        const matched = all.filter(row => notices.some(n => n.id === row.id));
        assert.equal(matched.length, notices.length);
        return { forward, reverse, readable, notices: matched.map(n => n.follow_id),
          revision: [await db.query('SELECT * FROM follows WHERE id = ?', forward[0]?.id ?? ''), matched],
          blocks: blocks.map(b => b.actor_id === author ? 'author' : 'requester'),
          untouched: [blocks, await db.query('SELECT * FROM follows WHERE id != ? ORDER BY rowid', forward[0]?.id ?? ''),
            all.filter(n => !matched.includes(n))] };
      },
      async openQueue() {
        browser ??= await chromium.launch();
        service = await createApiServer({ config, fallback: await createWebHost() });
        service.server.listen(0, '127.0.0.1');
        await once(service.server, 'listening');
        const origin = config.origin = 'http://127.0.0.1:' + service.server.address().port;
        page = await browser.newPage({ baseURL: origin, locale: 'zh-CN', viewport: { width: 412, height: 760 }, reducedMotion: 'reduce' });
        page.setDefaultTimeout(7000);
        const email = 'demo@example.com';
        const send = (suffix, data) => page.request.post('/api/v1/auth/email-code' + suffix, { headers: { Origin: origin }, data });
        assert.equal((await send('', { email })).status(), 202);
        assert.equal((await send('/verify', { email, code: await readInbox(email, config) })).status(), 200);
        await page.goto('/zh-CN/person/feed?view=relationships');
        const text = label => page.getByText(label, { exact: true });
        const incoming = page.locator('li.rel').filter({ has: text('澄') }).filter({ has: text('待你批准') });
        return {
          button: incoming.getByRole('button', { name: '批准', exact: true }),
          feedback: { accept: text('已批准关注申请。'), reject: text('该申请已撤回，列表已刷新。'), retry: text('无法完成此操作，请重试。') },
          async observe() {
            const path = response => new URL(response.url()).pathname;
            const [put, refresh] = await Promise.all([
              page.waitForResponse(r => r.request().method() === 'PUT' && path(r).endsWith('/approval')),
              page.waitForResponse(r => path(r) === '/api/v1/relationships' && r.request().method() === 'GET'),
            ]);
            const match = /^\/api\/v1\/relationships\/requests\/([^/]+)\/approval$/.exec(path(put));
            assert(match && [200,409].includes(put.status()));
            assert.equal(refresh.status(), 200);
            const queue = (await refresh.json()).items.filter(r => r.peer.id === requester && r.state === 'incoming');
            return { requestId: match[1], outcome: put.status() === 200 ? 'accept' : 'reject', pendingIds: queue.map(r => r.requestId) };
          },
        };
      },
    };
  } catch (error) { await close(); throw error; }
}
