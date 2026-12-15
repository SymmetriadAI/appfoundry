// Independent local product diagnostics. No ARC selectors, fixtures or scoring.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

export async function walk({ url, sandbox, candidate, mode, setTime }) {
  const browser = await chromium.launch({ headless: true });
  const passed = [];
  const record = name => { passed.push(name); console.log('PASS', name); };
  const data = async () => JSON.parse(await readFile(join(sandbox, 'orders.json'))).orders;
  const now = Date.parse('2030-04-11T12:00:00+08:00');
  setTime(now);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const visible = name => page.getByText(name, { exact: true }).first().waitFor();
  const shot = async name => {
    await page.screenshot({ path: join(sandbox, name + '.png'), fullPage: true, animations: 'disabled' });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' horizontal overflow');
  };
  async function book(name, roundTrip = false, dropReceipt = false) {
    await page.goto(url);
    await field('From').fill('Beijing');
    await field('To').fill('Shanghai');
    await field('Departure date').fill('2031-05-14');
    if (roundTrip) {
      await button('Round trip').click();
      await button('Add return').click();
      await field('Return date').fill('2031-05-13');
      await button('Search flights').click();
      await page.getByRole('alert').filter({ hasText: 'on or after' }).waitFor();
      await field('Return date').fill('2031-05-14');
    }
    await button('Search flights').click();
    if (roundTrip) {
      await visible('Leg 2 · Shanghai → Beijing');
      const inbound = page.getByRole('article').filter({ hasText: 'CA1502' });
      assert.match(await inbound.innerText(), /PVG[\s\S]*PEK/);
      await inbound.getByRole('button', { name: 'See fares' }).waitFor();
      record('Earlier return rejected, same-day reverse leg shown');
    }
    await button('See fares').first().click();
    if (roundTrip) await shot('fares');
    await page.getByRole('button', { name: /Choose Economy Light/ }).first().click();
    await field('Passenger name').fill(name);
    if (dropReceipt) {
      await page.route('**/api/orders', async route => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      }, { times: 1 });
    }
    await button('Submit order').click();
    if (dropReceipt) await page.getByRole('alert').filter({ hasText: 'Could not save' }).waitFor();
    else await button('Pay now').waitFor();
    const orders = (await data()).filter(o => o.passenger === name);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].status, 'Unpaid');
    if (!dropReceipt) await visible(orders[0].ref);
    return orders[0];
  }
  try {
    console.log('Evidence', sandbox);
    if (mode === 'loss') {
      // Fill the local fare through the UI, then lose only the final response.
      for (let i = 1; i <= 5; i++) await book('Guest ' + i);
      const saved = await book('Last guest', false, true);
      await page.reload();
      await page.waitForURL(/\/(flights|checkout\/CT-[A-F0-9]+)$/);
      const path = new URL(page.url()).pathname;
      if (path === '/flights') await page.getByText(/fare is no longer available/).waitFor();
      const after = await data();
      const last = after.filter(o => o.passenger === 'Last guest');
      assert.equal(last.length, 1);
      assert.equal(last[0].deadline, saved.deadline);
      const recovered = path === '/checkout/' + saved.ref && await button('Pay now').isVisible();
      await shot('lost-receipt');
      const result = { candidate, occupied: after.length, committed: last[0].status,
        duplicate: last.length > 1, afterReload: path === '/flights' ? 'search' : 'order', recovered };
      await writeFile(join(sandbox, 'loss.json'), JSON.stringify(result, null, 2) + '\n');
      assert(recovered, 'The order was saved but checkout did not recover it after losing the response.');
      return;
    }
    await page.goto(new URL('/', url).href);
    await button('Search flights').waitFor();
    await shot('entry');
    const guest = await book('Guest One', true);
    await button('Pay now').click();
    await button('Simulate failure').click();
    await page.getByRole('alert').filter({ hasText: 'Payment failed' }).waitFor();
    await page.reload();
    await visible(guest.ref);
    await button('Pay now').click();
    await button('Simulate success').click();
    await visible('Fare rules');
    await visible('Paid');
    await shot('paid');
    const [paid] = await data();
    assert.equal(paid.ref, guest.ref);
    assert.equal(paid.deadline, guest.deadline);
    assert.equal(paid.status, 'Paid');
    record('Guest failure, reload and retry paid the original order');
    await link('Log in').click();
    await field('Username').fill('ctrip_user');
    await field('Password').fill('Travel1234');
    await button('Log in').click();
    await link('My account').click();
    await visible('No orders yet');
    assert.equal(await page.getByText(guest.ref).count(), 0);
    record('Guest order absent from the signed-in account');
    await page.setViewportSize({ width: 390, height: 844 });
    const account = await book('Account One');
    await link('My account').click();
    await button('Cancel order').click();
    await button('Keep order').click();
    await button('Pay now').waitFor();
    await button('Cancel order').click();
    await button('Confirm cancellation').click({ trial: true });
    await shot('confirmation');
    await button('Confirm cancellation').click();
    await visible('Closed');
    await page.reload();
    await visible(account.ref);
    await visible('Closed');
    assert.equal(await button('Pay now').count(), 0);
    record('Mobile keep then confirm cancellation persisted on reload');
    const expiring = await book('Account Two');
    await page.close();
    assert.equal(expiring.deadline - now, 900000);
    const stored = async () => (await data()).find(o => o.ref === expiring.ref);
    setTime(expiring.deadline - 1);
    await delay(1100);
    assert.equal((await stored()).status, 'Unpaid');
    setTime(expiring.deadline);
    for (let i = 0; i < 30 && (await stored()).status === 'Unpaid'; i++) await delay(100);
    assert.equal((await stored()).reason, 'expired');
    assert.deepEqual((await data()).map(o => o.status), ['Paid', 'Closed', 'Closed']);
    assert.deepEqual(errors, []);
    record('With all pages closed the service expires only the unpaid order at 15 minutes');
    await writeFile(join(sandbox, 'walk.json'), JSON.stringify({ candidate, serverClock: 'controlled', passed }, null, 2) + '\n');
  } catch (error) {
    if (!page.isClosed()) await page.screenshot({ path: join(sandbox, 'error.png') });
    throw error;
  } finally {
    await browser.close();
  }
}
