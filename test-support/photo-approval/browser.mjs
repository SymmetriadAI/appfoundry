import assert from 'node:assert/strict';
import { recordFeature } from './.appfoundry/feature-probe.mjs';
import { recordInteraction } from './.appfoundry/motion-audit.mjs';
import { fillStorage, shutdown, start } from './tests/appfoundry/web-e2e.mjs';

try {
  for (const locale of ['zh', 'en']) for (const [name, width, height] of [['desktop', 1440, 900], ['narrow', 390, 844]]) {
    const { page, close, readRecords, external } = await start(locale === 'zh' ? 'zh-CN' : 'en', { width, height });
    const title = locale === 'en' ? 'Photo approvals' : '审核照片';
    const section = page.locator('[data-af-feature="approve-photo"]');
    assert.equal(await page.locator('h1').innerText(), title, 'web-i18n-product');
    assert.ok(await page.evaluate(() => globalThis.document.body.scrollWidth <= globalThis.innerWidth), 'photo-ui');
    await page.screenshot({ path: 'test-results/appfoundry/' + locale + '-' + name + '.png' });
    if (locale === 'en') {
      await recordFeature('approve-once', section);
      await page.emulateMedia({ reducedMotion: width === 390 ? 'reduce' : 'no-preference' });
      await recordInteraction(page, 'approve-item', () => page.getByRole('button', { name: 'Approve B' }).click());
      await recordFeature('approve-once', section);
      assert.equal((await readRecords()).filter(row => row.state === 'approved').length, 1, 'approve-once');
      await page.reload();
      assert.equal(await page.getByLabel('Pending').innerText(), '1');
    }
    assert.equal(external.length, 0, 'private');
    await close();
  }
  const { page, readRecords, close } = await start();
  await fillStorage(page);
  await page.getByRole('button', { name: 'Approve B' }).click();
  await recordFeature('approve-once', page.locator('section[data-af-state="error"]'));
  assert.ok((await readRecords()).every(row => row.state === 'pending'));
  await page.evaluate(() => {
    for (const key of Object.keys(globalThis.localStorage)) {
      if (key !== 'photos') globalThis.localStorage.removeItem(key);
    }
  });
  await page.getByRole('button', { name: 'Approve B' }).click();
  await page.locator('section[data-af-state="approved"]').waitFor({ timeout: 3000 });
  assert.equal(await page.getByLabel('Pending').innerText(), '1');
  await close();
} finally { await shutdown(); }
