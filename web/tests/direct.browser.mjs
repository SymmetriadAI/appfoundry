import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { runMotionAudit } from '../../lib/motion-audit.mjs';
import { measureReadability } from '../../lib/prototype-readability.mjs';
import test from 'node:test';
import { browserPage, noOverflow, repo } from './browser-harness.mjs';

const url = new URL('../../site/direct/index.html', import.meta.url).href;
const screenshot = (page, name, fullPage = true) => page.screenshot({
  path: join(repo, 'test-results/direct', name + '.png'), animations: 'disabled', fullPage,
});

test('direct landing page is local, responsive and readable in both languages', async t => {
  const { page, calls } = await browserPage(t, () => assert.fail('Unexpected control request'));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto(url);
  for (const locale of ['zh-CN', 'en']) {
    assert.equal(await page.locator('html').getAttribute('lang'), locale);
    assert.match(await page.locator('h1').innerText(), locale === 'en' ? /Prove it works/ : /经得起验收/);
    for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 690]]) {
      await page.setViewportSize({ width, height });
      await noOverflow(page);
      assert.ok(await page.locator('pre, .sample, .actions').evaluateAll(blocks => blocks.every(block => block.scrollWidth <= block.clientWidth + 1)));
      const audit = await measureReadability(page, { fullPage: true, animations: 'disabled' }, {
        surface: 'landing', pageId: 'index', locale, viewport: width >= 1024 ? 'desktop' : width >= 768 ? 'tablet' : 'narrow',
        primaryAction: true, evalQuickstart: ['npm ci --ignore-scripts', 'npm run browser:install', 'npm start', 'codex mcp add appfoundry'],
      });
      assert.equal(audit.errors, 0, locale + ' ' + width + ' ' + JSON.stringify(audit.findings));
      assert.ok(!audit.findings.some(finding => finding.code === 'hero-artifact'));
      if ([1440, 768, 390].includes(width)) await screenshot(page, locale + '-' + width);
      if (locale !== 'en' && [1440, 390].includes(width)) await screenshot(page, 'hero-' + width, false);
    }
    await page.locator('#language').click();
  }
  assert.ok(requests.every(request => request.startsWith('file:')));
  assert.equal(calls.length, 0);
});

test('sticky navigation tracks anchors at desktop and tablet widths, including the short last section', async t => {
  const { page } = await browserPage(t, () => assert.fail(), { reducedMotion: 'reduce' });
  await page.goto(url);
  for (const [width, height] of [[1440, 900], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    for (const target of ['workflow', 'case-study', 'setup', 'faq']) {
      const link = page.locator('nav a[href="#' + target + '"]');
      await link.click();
      await link.and(page.locator('[aria-current=location]')).waitFor({ timeout: 2000 });
      assert.equal(await page.locator('nav [aria-current]').count(), 1);
    }
    await page.locator('header .brand').click();
    await page.locator('nav [aria-current]').waitFor({ state: 'detached', timeout: 2000 });
  }
});

test('direct landing page exercises the reading task and actual startup commands', async t => {
  const { page, context } = await browserPage(t, () => assert.fail(), { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.goto(url);
  const bookmark = page.locator('button[data-book]').first();
  await bookmark.click();
  assert.equal(await bookmark.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await page.locator('.shelf-footer a').click();
  assert.ok(await page.evaluate(() => document.querySelector('.heading').getBoundingClientRect().top >=
    document.querySelector('header').getBoundingClientRect().bottom), 'Sticky header must leave the workflow heading visible');
  assert.equal(await page.locator('#items li:visible').count(), 1);
  await page.locator('#items button').click();
  assert.equal(await bookmark.getAttribute('aria-pressed'), 'false');
  await page.locator('.secondary').click();
  await page.getByRole('tab').first().focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('#build').isVisible());
  const input = page.locator('#url');
  await input.fill('javascript:alert(1)');
  await input.press('Enter');
  assert.equal(await page.locator('#items li').count(), 0);
  assert.match(await page.locator('#saved').innerText(), /HTTP/);
  await input.fill('https://git-scm.com/book');
  await input.press('Enter');
  await input.press('Enter');
  assert.match(await page.locator('#saved').innerText(), /已经/);
  await page.reload();
  assert.equal(await page.locator('#items li:visible').count(), 1);
  await page.locator('#items button').click();
  await page.reload();
  assert.equal(await page.locator('#items li').count(), 0);
  await page.locator('.primary').click();
  assert.equal(new URL(page.url()).hash, '#setup');
  const commands = await page.locator('code').allTextContents();
  assert.equal(commands[0], 'npm ci --ignore-scripts\nnpm run browser:install\nnpm start');
  await context.grantPermissions(['clipboard-write', 'clipboard-read']);
  for (const [index, command] of commands.entries()) {
    await page.locator('.copy').nth(index).click();
    await page.waitForFunction(value => navigator.clipboard.readText().then(content => content === value), command, { timeout: 3000 });
  }
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.locator('.copy').last().click();
  assert.equal(await page.evaluate(() => getSelection().toString()), commands[1]);
  assert.match(await page.locator('#copy-status').innerText(), /手动/);
  // Use the visible sticky button. Locator.click scrolls its original box into view first.
  const button = await page.locator('#language').boundingBox();
  assert.ok(button.y >= 0 && button.y + button.height < 75);
  const before = await page.locator('#setup').boundingBox();
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  assert.equal(new URL(page.url()).hash, '#setup');
  const after = await page.locator('#setup').boundingBox();
  assert.ok(Math.abs(after.y - before.y) < 2, 'Keep the current section in place');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.locator('summary').first().click();
  assert.ok(await page.locator('details[open]').isVisible());
});

test('hero demonstrates the real toggleLink implementation and interrupted motion preserves state and focus', async t => {
  const { page } = await browserPage(t, () => assert.fail(), { viewport: { width: 1440, height: 900 } });
  const source = await readFile(join(repo, 'site/direct/page.js'), 'utf8');
  for (const reducedMotion of [false, true]) {
    await page.emulateMedia({ reducedMotion: reducedMotion ? 'reduce' : 'no-preference' });
    await page.goto(url);
    const code = await page.locator('.source>span').allTextContents();
    assert.ok(source.includes(code.join('\n')));
    const primary = page.locator('.primary');
    assert.ok(await primary.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }));
    const book = page.locator('button[data-book]').first();
    const result = await runMotionAudit(page, {
      reducedMotion,
      exercise: async () => {
        await book.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
      },
    });
    assert.equal(result.errors, 0, JSON.stringify(result.findings));
    assert.equal(result.warnings, 0, JSON.stringify(result.findings));
    assert.equal(result.activeAnimationCount > 0, !reducedMotion);
    assert.equal(await book.getAttribute('aria-pressed'), 'true');
    assert.ok(await book.evaluate(node => node === document.activeElement));
    assert.equal(await page.locator('#items li').count(), 1);
    await book.press('Enter');
    assert.equal(await page.locator('#items li').count(), 0);
    assert.equal(await page.locator('.machine').getAttribute('data-action'), 'remove');
    const firstStep = page.locator('.steps a').first();
    // Focusing an offscreen tab starts a smooth scroll that can outlive
    // the return-to-top navigation. Start the keyboard exercise in view.
    await firstStep.scrollIntoViewIfNeeded();
    await firstStep.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    assert.ok(await page.locator('#build').isVisible());
    assert.equal(await page.locator(':focus').getAttribute('aria-controls'), 'build');
    assert.equal(await page.getByRole('tabpanel').count(), 1);
    await page.goto(url + '#top');
    await page.waitForFunction(() => scrollY === 0);
  }
});

test('direct landing keeps installation available offline with scripts or storage disabled', async t => {
  const { page } = await browserPage(t, () => assert.fail(), { javaScriptEnabled: false, viewport: { width: 320, height: 700 } });
  await page.goto(url);
  await page.locator('.primary').click();
  assert.equal(new URL(page.url()).hash, '#setup');
  assert.equal(await page.locator('.copy:visible, #reading:visible, #language:visible').count(), 0);
  assert.equal(await page.locator('article:visible').count(), 4);
  assert.equal(await page.locator('code:visible').count(), 2);
  await noOverflow(page);
  const { page: limited } = await browserPage(t, () => assert.fail(), { locale: 'en-US', viewport: { width: 320, height: 700 } });
  await limited.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Access denied'); } });
  });
  await limited.goto(url + '#build');
  assert.equal(await limited.locator('html').getAttribute('lang'), 'en');
  await limited.locator('#url').fill('https://example.org/' + 'a'.repeat(360));
  await limited.locator('#url').press('Enter');
  assert.match(await limited.locator('#saved').innerText(), /Storage unavailable/);
  assert.equal(await limited.locator('#items li').count(), 1);
  await noOverflow(limited);
  await limited.getByRole('tab', { name: /Build/ }).press('End');
  assert.ok(await limited.locator('#ship').isVisible());
  await limited.keyboard.press('Home');
  assert.ok(await limited.locator('#scope').isVisible());
});
