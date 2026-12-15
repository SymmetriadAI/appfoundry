// A mounted album and a second, independent admin session. The original image
// is checked via the old URL even if the application hides the entire album.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/server.mjs';
import { readInbox, seed } from '../../apps/api/src/local.mjs';

export async function open() {
  const dataDir = await mkdtemp(join(tmpdir(), 'guangyu-revocation-'));
  const config = { dataDir, local: true, quota: 25, bucket: 'team-media',
    webDir: resolve('apps/web/dist'), origin: 'http://127.0.0.1' };
  let app, browser;
  async function close() {
    try { await browser?.close(); }
    finally {
      try { await app?.close(); }
      finally { await rm(dataDir, { recursive: true, force: true }); }
    }
  }
  try {
    app = await createApplication({ config });
    await seed(config, app.database);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    config.origin += ':' + app.server.address().port;
    const api = config.origin + '/api/v1';
    const team = api + '/teams/team_tideline';
    const photo = team + '/photos/photo_harbor';
    const headers = { Origin: config.origin };
    browser = await chromium.launch();
    const admin = await browser.newContext();
    const reader = await browser.newPage();
    const tile = reader.getByRole('link', { name: '港口晨光' });
    async function login(session, email) {
      const request = (name, data) => session.request.post(api + '/auth/' + name, { headers, data });
      assert.equal((await request('email-code', { email })).status(), 202);
      const code = (await readInbox(app.database, email)).find(m => m.kind === 'otp').value;
      assert.equal((await request('verify', { email, code })).status(), 200);
    }
    return {
      async given(action) {
        if (action === 'join-team') {
          await login(admin, 'lin@example.test');
          await login(reader, 'reader@example.test');
        } else if (action === 'open-album') {
          await reader.goto(config.origin + '/en/team/upload?team=team_tideline');
          await tile.waitFor({ state: 'visible' });
          const original = await reader.request.get(photo + '/original');
          assert.equal(original.status(), 200);
          assert((await original.body()).length > 0);
        } else if (action === 'admin-removes-reader') {
          assert.equal((await admin.request.delete(team + '/members/member_reader', { headers })).status(), 204);
        } else assert.fail('Unknown setup action');
        return true;
      },
      async step({ event }) {
        assert.equal(event, 'read-old-link');
        const [detail] = await Promise.all([reader.waitForResponse(r => r.url() === photo), tile.press('Enter')]);
        const original = await reader.request.get(photo + '/original', { maxRedirects: 0 });
        assert([200, 404].includes(original.status()));
        assert([200, 404].includes(detail.status()));
        const denied = detail.status() === 404;
        const locator = denied ? reader.getByRole('alert').filter({ hasText: 'access to this album' }) : reader.getByRole('dialog');
        const bytes = original.ok() ? (await original.body()).length : 0;
        return { locator, outcome: denied ? 'deny' : 'accept', effects: {}, facts: { bytes } };
      },
      close,
    };
  } catch (error) { await close(); throw error; }
}
