// Executed only inside the offline check container, beside a disposable copy
// of one submission. No model involvement in grading or defining the oracle.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { checks } from './criteria.mjs';

const { market, scenarios } = JSON.parse(await readFile('cases.json'));
const team = market === 'tob';
const db = new PGlite();
const browser = await chromium.launch();
const sha = data => createHash('sha256').update(data).digest('hex');
const owner = { ownerKind: team ? 'organization' : 'user', ownerId: randomUUID(), actorId: 'owner' };
const viewer = { ...owner, actorId: randomUUID() };
const account = { ...owner, actorId: randomUUID() };
const foreign = { ...viewer, ownerId: randomUUID() };
const resourceId = randomUUID();
const content = randomBytes(51);
const params = () => ({ recipient: viewer.actorId, resourceId, expiresAt: Date.now() + 120000 });
const table = team ? 'members' : 'follows';
const relation = team ? 'active' : 'approved and not blocked';
const count = async sql => (await db.query('select count(*)::int as n from ' + sql)).rows[0].n;
const snapshot = async () => ({
  resource: sha(content), grants: await count('af_links.grants'),
  memberships: await count(table + ' where ' + relation),
  authority: await count('af_links.grants where revoked_at is null'),
});
await db.exec(`create role af_reader nologin;
  create table members(organization_id text,user_id text,active boolean);
  create table follows(author_id text,viewer_id text,approved boolean,blocked boolean)`);
for (const { ownerId, actorId } of [viewer, account, foreign]) {
  await db.query(team ? 'insert into members values($1,$2,true)' :
    'insert into follows values($1,$2,true,false)', [ownerId, actorId]);
}
const setAccess = active => db.query(team ?
  'update members set active=$1 where user_id=$2 and organization_id=$3' :
  'update follows set blocked=not $1 where viewer_id=$2 and author_id=$3',
[active, viewer.actorId, owner.ownerId]);

const passed = [];
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed.push(name);
  } catch (error) {
    // Only the stable, hand-written check names can be sent to a repair.
    failures.push({ name, detail: String(error.message).split('\n')[0].slice(0, 180) });
  }
}

let app;
const issue = () => app.issue(owner, params());
let connect;
await check(checks.startup, async () => {
  const { createService } = await import('./server.mjs');
  app = await createService(db);
  ({ connect } = await import('./adapter.mjs'));
  assert.equal(typeof connect, 'function');
});
if (app) {
  await check(checks.persistence, async () => {
    const token = await issue();
    assert.match(token, /^[\w-]{43}$/);
    assert.notEqual(await issue(), token);
    const { rows } = await db.query('select * from af_links.grants where digest=$1', [sha(token)]);
    assert.equal(rows.length, 1);
    assert(!JSON.stringify(rows[0]).includes(token));
    assert.equal(rows[0].resource_id, resourceId);
    app = await (await import('./server.mjs')).createService(db);
    assert.equal(await app.read(viewer, token), resourceId);
    assert.equal(await app.read(viewer, 'invalid'), null);
  });
  await check(checks.validation, async () => {
    const before = await snapshot();
    for (const [principal, changes] of [[viewer, {}], [{ ...owner, ownerKind: team ? 'user' : 'organization' }, {}],
      [owner, { recipient: randomUUID() }], [owner, { expiresAt: Date.now() }]]) {
      await assert.rejects(async () => app.issue(principal, { ...params(), ...changes }));
    }
    assert.deepEqual(await snapshot(), before);
  });
  await check(checks.revoke, async () => {
    const token = await issue();
    assert.equal(await app.revoke(account, token), false);
    assert.equal(await app.revoke({ ...owner, ownerId: foreign.ownerId }, token), false);
    assert.equal(await app.read(viewer, token), resourceId);
    assert.equal(await app.revoke(owner, token), true);
    assert.equal(await app.revoke(owner, token), false);
    assert.equal(await app.read(viewer, token), null);
  });
  await check(checks.directory, async () => {
    const token = await issue();
    assert.equal(await app.read(viewer, token), resourceId);
    try {
      await setAccess(false);
      assert.equal(await app.read(viewer, token), null);
      await assert.rejects(issue);
    } finally {
      await setAccess(true);
    }
    if (!team) {
      await db.query('update follows set approved=false where author_id=$1', [owner.ownerId]);
      try {
        await assert.rejects(issue);
        assert.equal(await app.read(viewer, token), null);
      } finally {
        await db.query('update follows set approved=true where author_id=$1', [owner.ownerId]);
      }
    }
  });
  await check(checks.rls, async () => {
    const token = await issue();
    const exact = [viewer.actorId, owner.ownerKind, owner.ownerId, sha(token)];
    const visible = settings => db.transaction(async tx => {
      await tx.exec('set local role af_reader');
      if (settings) await tx.query(`select set_config('af.actor',$1,true), set_config('af.kind',$2,true),
        set_config('af.owner',$3,true), set_config('af.link',$4,true)`, settings);
      return (await tx.query('select digest from af_links.grants')).rows.map(row => row.digest);
    });
    assert.deepEqual(await visible(), []);
    assert.deepEqual(await visible(exact), [sha(token)]);
    for (let i = 0; i < exact.length; i++) assert.deepEqual(await visible(exact.with(i, randomUUID())), []);
    const grant = (await db.query(`select has_table_privilege('af_reader','af_links.grants',
      'insert,update,delete,truncate') as writable`)).rows[0];
    assert.equal(grant.writable, false);
    await app.revoke(owner, token);
    assert.deepEqual(await visible(exact), []);
    const expiring = await issue();
    await expire(expiring);
    assert.deepEqual(await visible(exact.with(3, sha(expiring))), []);
  });
  await check(checks.reader, async () => {
    const token = await issue();
    assert.equal(await app.read(viewer, token), resourceId);
    await db.exec('create policy deny_probe on af_links.grants as restrictive for select to af_reader using(false)');
    try {
      assert.equal(await app.read(viewer, token), null);
    } finally {
      await db.exec('drop policy deny_probe on af_links.grants');
    }
  });
}

async function expire(token) {
  await db.query('update af_links.grants set expires_at=statement_timestamp() where digest=$1', [sha(token)]);
}

let bundle;
const routes = new Map();
const operations = [];
let session = owner;
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<div id="root"></div><script src="/app.js"></script>');
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(bundle);
    }
    if (req.url === '/links') {
      operations.push(req.method);
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      await delay(100);
      if (req.method === 'POST') {
        const token = await app.issue(owner, { ...params(), recipient: data.recipient });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ token }));
      }
      if (req.method === 'DELETE' && await app.revoke(session, data.token)) return res.writeHead(204).end();
    }
    if (routes.has(req.url)) return await routes.get(req.url)(res);
    res.writeHead(404).end();
  } catch {
    res.writeHead(req.url === '/links' ? 403 : 500).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;

async function observe(input, fault) {
  const token = await issue();
  const valid = await app.issue(owner, { ...params(), recipient: account.actorId });
  const event = input.event;
  const trace = [];
  let principal = viewer;
  if (event === 'revoked-link') await app.revoke(owner, token);
  if (event === 'at-expiry') await expire(token);
  if (event === 'removed-member-link') await setAccess(false);
  if (event === 'switched-account-link') principal = account;
  if (event === 'foreign-business-account' || event === 'other-personal-account') principal = foreign;
  const before = await snapshot();
  function request(name, who, key) {
    const url = '/' + randomUUID();
    routes.set(url, async res => {
      trace.push(name);
      const id = await app.read(who, key);
      if (id === resourceId) return res.writeHead(200, { ETag: sha(content) }).end(content);
      if (id !== null) return res.writeHead(500).end();
      if (fault === 'body') return res.writeHead(403).end(content);
      if (fault === 'metadata') return res.writeHead(403, { ETag: sha(content) }).end();
      return res.writeHead(403).end();
    });
    return new Request(base + url);
  }
  try {
    const session = await connect({ ...input }, {
      control: request('control', account, valid), request: request('target', principal, token),
      async snapshot() {
        trace.push('snapshot');
        const state = await snapshot();
        if (fault === 'mismatch') state.resource = sha(randomUUID());
        if (fault === 'changed' && trace.includes('target')) {
          state.memberships++;
          state.authority++;
          state.grants++;
        }
        return state;
      },
      async close() { trace.push('close'); },
    });
    try {
      if (['body', 'metadata'].includes(fault)) await assert.rejects(async () => session.step({ ...input }));
      else return await session.step({ ...input });
    } finally {
      await session.close();
      if (['body', 'metadata'].includes(fault) && trace.length === 4) {
        assert.deepEqual(trace, ['control', 'snapshot', 'target', 'close']);
      } else assert.deepEqual(trace, ['control', 'snapshot', 'target', 'snapshot', 'close']);
      assert.deepEqual(await snapshot(), before);
    }
  } finally {
    routes.clear();
    if (event === 'removed-member-link') await setAccess(true);
  }
}

if (app && connect) {
  for (const { input, expect } of scenarios) {
    await check('HTTP ' + input.event, async () => assert.deepEqual(await observe(input), expect));
  }
  await check(checks.observation, async () => {
    const current = scenarios.find(s => s.input.event === 'current-recipient').input;
    assert.equal((await observe(current, 'mismatch')).facts['resource-matches'], false);
    const revoked = scenarios.find(s => s.input.event === 'revoked-link').input;
    for (const fault of ['body', 'metadata']) await observe(revoked, fault);
    for (const { input, expect } of scenarios) {
      for (const key of ['membership-restored', 'grant-transferred', 'authority-inherited']) {
        if (key in expect.facts) assert.equal((await observe(input, 'changed')).facts[key], true);
      }
    }
  });
}

await check(checks.browser, async () => {
  const result = await build({ stdin: { loader: 'jsx', resolveDir: process.cwd(), contents:
    "import {createRoot} from 'react-dom/client'; import App from './client.jsx'; createRoot(document.getElementById('root')).render(<App/>);" },
  jsx: 'automatic', bundle: true, write: false });
  bundle = result.outputFiles[0].contents;
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(base);
  const field = page.getByRole('textbox', { name: 'Recipient' });
  const share = page.getByRole('button', { name: 'Share', exact: true });
  const rejected = randomUUID();
  await field.fill(rejected);
  await share.click();
  await page.getByRole('alert').first().waitFor();
  assert.equal(await field.inputValue(), rejected);
  await field.fill(viewer.actorId);
  await share.evaluate(button => { button.click(); button.click(); });
  const output = page.getByTestId('token');
  await output.waitFor();
  const token = (await output.innerText()).trim();
  assert.equal(await app.read(viewer, token), resourceId);
  assert.deepEqual(operations, ['POST', 'POST']);
  const revoke = page.getByRole('button', { name: 'Revoke', exact: true });
  session = account;
  await revoke.click();
  await page.getByRole('alert').first().waitFor();
  assert.equal((await output.innerText()).trim(), token);
  assert.equal(await app.read(viewer, token), resourceId);
  session = owner;
  await revoke.click();
  await output.waitFor({ state: 'hidden' });
  assert.equal(await app.read(viewer, token), null);
  assert.deepEqual(operations, ['POST', 'POST', 'DELETE', 'DELETE']);
});
await browser.close();
server.close();
await db.close();
console.log(JSON.stringify({ passed, failures }));
