import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { launchChromium } from '../lib/browser-host.mjs';
import { bindingsFor, verifyModules } from '../lib/module-handoff.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { freezePackages } from '../test-support/package-fixture.mjs';

const entry = 'src/main.jsx';
const app = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EmailCodeForm } from '../appfoundry-kit/v1/auth.ui.mjs';
import { InviteForm } from '../appfoundry-kit/v1/organization.ui.mjs';
import { CheckoutForm } from '../appfoundry-kit/v1/billing.ui.mjs';
import { UploadForm } from '../appfoundry-kit/v1/storage.ui.mjs';
import { FollowForm } from '../appfoundry-kit/v1/social.ui.mjs';
import { RecipientLinkForm } from '../appfoundry-kit/v1/share-link.ui.mjs';
const labels = Object.fromEntries(('email send code verify change busy error success invite role ' +
  'checkout upload file request withdraw unfollow issue recipient revoke').split(' ').map(s => [s, s]));
const actions = window.actions = [];
function App() {
  const [recipient, select] = useState('');
  const [relationship, follow] = useState('none');
  return <main>
    <EmailCodeForm labels={labels} send={email => actions.push(email)}
      verify={(email, code) => { if (code !== '0123') throw new Error('private error');
        actions.push([email, code]); }}/>
    <InviteForm labels={labels} roles={[{id:'member', label:'Reader'}]}
      invite={(email,role) => actions.push([email,role])}/>
    <CheckoutForm labels={labels} payer="Workspace" quote="$15" checkout={() => {
      actions.push('pay');
      return new Promise(resolve => { window.finish = resolve; });
    }}/>
    <UploadForm labels={labels} types={['text/plain']} maxBytes={4}
      upload={async file => actions.push(await file.text())}/>
    <FollowForm labels={labels} relationship={relationship}
      update={action => follow(action === 'request' ? 'pending' : 'none')}/>
    <RecipientLinkForm labels={labels} recipient={recipient} issue={select} revoke={() => select('')}/>
  </main>;
}
createRoot(document.getElementById('root')).render(<App/>);`;

test('a UI-only selection uses the registered surface and cannot bring in a server or migration', async t => {
  const { run, root, manifest, plan } = await freezePackages(t, 'mixed', () => ({ parts: ['ui'], uiEntry: entry }));
  assert.equal(manifest.files.length, 7);
  assert.ok(manifest.files.every(file => file.endsWith('.ui.mjs')));
  assert.equal(plan.kitMutations, undefined);
  assert.throws(() => bindingsFor(run, manifest.bindings, [{ platform: 'web', entryFile: 'wrong.jsx' }]), /uiEntry/);
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'service.mjs'), 'export const version = 1;');
  const write = source => writeFile(join(root, entry), source);
  await write(app.replace('import { InviteForm }', 'import type { InviteForm }').replace('InviteForm labels', 'form labels'));
  await assert.rejects(verifyModules(root, run, true), /must use/);
  await write(app);
  await verifyModules(root, run, true);
});

test('frozen React modules submit scoped actions once, retry failures and preserve the exact OTP and file',
  { skip: chromiumUnavailable, timeout: 30000 }, async t => {
    const { root } = await freezePackages(t, 'mixed', () => ({ parts: ['ui'], uiEntry: entry }));
    await mkdir(join(root, 'src'));
    await writeFile(join(root, entry), app);
    const result = await build({
      entryPoints: [join(root, entry)],
      nodePaths: [join(process.cwd(), 'node_modules')], bundle: true, write: false, platform: 'browser',
    });
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: result.outputFiles[0].text });
    const form = name => page.getByRole('form', { name, exact: true });
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await form('send').getByLabel('email').fill('reader@example.org');
    await click('send');
    await form('verify').getByLabel('code').fill('bad');
    await click('verify');
    assert.equal(await form('verify').getByRole('alert').innerText(), 'error');
    await form('verify').getByLabel('code').fill('0123');
    await click('verify');
    await form('invite').getByLabel('email').fill('new@example.org');
    await form('invite').getByRole('combobox').selectOption('member');
    await click('invite');
    await form('checkout').evaluate(node => { node.requestSubmit(); node.requestSubmit(); });
    assert.ok(await form('checkout').getByRole('button').isDisabled());
    await page.evaluate(() => window.finish());
    for (const text of ['oversize', 'data']) {
      await form('upload').getByLabel('file').setInputFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
      await click('upload');
      await form('upload').getByText(text === 'data' ? 'success' : 'error', { exact: true }).waitFor();
    }
    await click('request');
    await click('withdraw');
    await form('issue').getByLabel('recipient').fill('reader');
    await click('issue');
    await form('revoke').getByText('reader').waitFor();
    await click('revoke');
    await form('issue').waitFor();
    assert.deepEqual(await page.evaluate(() => window.actions),
      ['reader@example.org', ['reader@example.org', '0123'], ['new@example.org', 'member'], 'pay', 'data']);
  });
