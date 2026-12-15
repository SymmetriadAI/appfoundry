import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { join } from 'node:path';
import { measureReadability } from '../../lib/prototype-readability.mjs';
import { browserPage, noOverflow, repo } from './browser-harness.mjs';

test('the alternate walkthrough keeps its bilingual technical case study', async t => {
  const { page } = await browserPage(t, () => assert.fail('Unexpected control request'), { reducedMotion: 'reduce' });
  const entry = 'direct/index';
  await page.goto(new URL('../../site/' + entry + '.html', import.meta.url).href);
  for (const locale of ['zh', 'en']) {
    const cn = locale === 'zh';
    const owner = page.locator('.hero').getByRole('link', { name: 'Symmetriad AI', exact: true });
    assert.equal(await owner.getAttribute('href'), 'https://github.com/SymmetriadAI');
    assert.match(await page.title(), /Symmetriad AI/);
    assert.equal(await page.getByRole('link', { name: 'GitHub', exact: true }).getAttribute('href'), 'https://github.com/SymmetriadAI/appfoundry');
    assert.equal(await page.locator('a[href^="https://github.com/SleepinWei/" i]').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /私有仓库|访问权限|private (?:GitHub )?repository|repository access required/i);
    const principle = await page.locator('#philosophy').innerText();
    assert.match(principle, cn ? /独立.*审查/ : /read-only reviewer/);
    assert.match(principle, cn ? /草莓/ : /strawberries/);
    assert.equal(await page.locator('#philosophy a[href*="/workbench/"]').count(), 2);
    const report = page.locator('#case-study');
    const text = await report.innerText();
    assert.match(text, cn ? /14 条检查命令.*8 项阻塞/s : /14 checks.*8 blockers/s);
    assert.match(text, /Supabase Storage/);
    assert.match(text, cn ? /原图可读字节数为零/ : /zero readable image bytes/);
    const disclosure = report.locator('summary');
    await disclosure.focus();
    await page.keyboard.press('Enter');
    const detail = report.locator('details p');
    assert.ok(await detail.isVisible());
    assert.match(await detail.innerText(), cn ? /变异测试/ : /mutation test/);
    await disclosure.evaluate(node => node.blur());
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    for (const width of [320, 390, 768, 920, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page);
      assert.ok(await owner.evaluate(link => {
        const rect = link.getBoundingClientRect();
        return link.getClientRects().length === 1 && rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      }), 'The project owner must be visible on one line on the first screen');
      if ([390, 768, 1440].includes(width)) await page.screenshot({
        path: join(repo, 'test-results/landing-content', entry + '-' + locale + '-' + width + '.png'),
        fullPage: true, animations: 'disabled',
      });
    }
    await disclosure.press('Enter');
    await page.locator('nav a[href="#case-study"]').click();
    assert.equal(new URL(page.url()).hash, '#case-study');
    if (cn) await page.locator('#language').click();
  }
});

test('public installation page switches language once, preserves commands, and fits all review widths', async t => {
  const { page } = await browserPage(t, () => { throw new Error('The public site must run independently.'); });
  await page.goto(new URL('../../site/index.html', import.meta.url).href);
  const commands = await page.locator('pre code').allTextContents();
  assert.equal(commands.length, 2);
  for (const [locale, link, heading] of [['zh-CN', 'English', '把想法变成'], ['en', '中文', 'Turn ideas']]) {
    assert.equal(await page.locator('html').getAttribute('lang'), locale);
    const cn = locale === 'zh-CN';
    assert.match(await page.title(), /Symmetriad AI/);
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'),
      'https://symmetriadai.github.io/appfoundry/' + (cn ? '' : 'en/'));
    const owner = page.locator('.hero').getByRole('link', { name: 'Symmetriad AI', exact: true });
    assert.equal(await owner.getAttribute('href'), 'https://github.com/SymmetriadAI');
    assert.equal(await page.locator('nav .github').getAttribute('href'), 'https://github.com/SymmetriadAI/appfoundry');
    assert.equal(await page.locator('a[href^="https://github.com/SleepinWei/" i]').count(), 0);
    assert.equal(await page.locator('#workflow a[href*="/workbench/"]').count(), 2);
    assert.doesNotMatch(await page.locator('body').textContent(), /Supabase Storage|14 checks|8 blockers|项阻塞|验收报告|私有仓库|private repository/i);
    const title = await page.getByRole('heading', { level: 1 }).innerText();
    assert.ok(title.includes(heading) && title.trim().length > 5);
    assert.deepEqual(await page.locator('pre[tabindex="0"] code').allTextContents(), commands);
    assert.equal(await page.locator('a[hreflang]').count(), 1);
    for (const width of [320, 390, 768, 920, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      // Wait for every independent assembly layer before checking its bounds.
      await page.waitForFunction(() => document.images.length > 0 &&
        [...document.images].every(image => image.complete && image.naturalWidth > 0), null, { timeout: 5000 });
      await noOverflow(page);
      assert.ok(await owner.evaluate(link => {
        const rect = link.getBoundingClientRect();
        return link.getClientRects().length === 1 && rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
      }));
      assert.ok(await page.locator('[data-primary-action]').evaluate(el => el.getBoundingClientRect().bottom < innerHeight));
      assert.ok(await page.locator('pre').evaluateAll(blocks => blocks.every(block => block.scrollWidth <= block.clientWidth)));
      const menu = page.locator('.menu-toggle');
      if (width === 390) {
        assert.ok(await menu.isVisible());
        await menu.click();
        assert.equal(await menu.getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('Tab');
        assert.equal(await page.locator(':focus').getAttribute('href'), '#workflow');
        await page.keyboard.press('Escape');
        assert.equal(await menu.getAttribute('aria-expanded'), 'false');
        assert.ok(await menu.evaluate(button => button === document.activeElement));
      }
      const target = await page.locator('.hero-action .primary').getAttribute('href');
      assert.equal(target, '#start');
      assert.ok(await page.locator(target).isVisible());
    }
    await page.getByRole('navigation').getByRole('link', { name: link, exact: true }).click();
  }
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
});

test('mobile navigation reaches setup and each command can be copied or selected manually', async t => {
  const { page, context } = await browserPage(t, () => assert.fail('Unexpected control request'), {
    viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const file of ['index.html', 'en/index.html']) {
    await page.goto(new URL('../../site/' + file, import.meta.url).href);
    await page.locator('.menu-toggle').click();
    await page.locator('#links a[href="#evidence"]').click();
    assert.equal(new URL(page.url()).hash, '#evidence');
    assert.ok(await page.locator('#links').isHidden());
    await page.locator('.footer a[href="#top"]').last().click();
    await page.locator('.hero-action .primary').click();
    assert.equal(new URL(page.url()).hash, '#start');
    const commands = await page.locator('pre code').allTextContents();
    const buttons = page.locator('[data-copy]');
    for (const [i, command] of commands.entries()) {
      await buttons.nth(i).click();
      await page.waitForFunction(() => document.querySelector('#copy-status').textContent);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command);
    }
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    });
    await buttons.first().click();
    assert.equal(await page.evaluate(() => window.getSelection().toString()), commands[0]);
    assert.match(await page.getByRole('status').innerText(), /手动复制|manual copying/);
  }
});

async function servePages(page) {
  const base = 'https://site.test/appfoundry/';
  await page.route('https://site.test/**', async route => {
    const url = new URL(route.request().url());
    if (!url.href.startsWith(base)) return route.fulfill({ status: 404 });
    const name = url.pathname.slice('/appfoundry/'.length) + (url.pathname.endsWith('/') ? 'index.html' : '');
    const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript', webp: 'image/webp', png: 'image/png', svg: 'image/svg+xml' };
    if (!/^[a-z0-9/-]+[.](?:html|css|js|webp|png|svg)$/i.test(name)) return route.fulfill({ status: 404 });
    await route.fulfill({ contentType: mime[name.split('.').at(-1)], body: await readFile(new URL('../../site/' + name, import.meta.url)) });
  });
  return base;
}

test('first public visit uses browser language and later visits honor a manual choice', async t => {
  const { page } = await browserPage(t, () => undefined, { locale: 'en-US' });
  const base = await servePages(page);
  await page.goto(base + '#start');
  await page.waitForURL(base + 'en/#start');
  await page.getByRole('navigation').getByRole('link', { name: '中文' }).click();
  await page.waitForURL(base + 'index.html#start');
  await page.goto(base);
  await page.waitForLoadState('load');
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  await page.goto(base + 'en.html?source=docs#workflow');
  await page.waitForURL(base + 'en/?source=docs#workflow');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.match(await page.locator('meta[property="og:title"]').getAttribute('content'), /Symmetriad AI/);
});

test('the organization hosts the read-only demo and a working offline fridge under its Pages prefix', async t => {
  const { page, calls } = await browserPage(t, () => assert.fail('The demo must not contact a worker.'));
  const base = await servePages(page);
  await page.goto(base + 'en/');
  const [brief, example] = await page.locator('#workflow a[href*="/workbench/"]').evaluateAll(nodes => nodes.map(node => node.href));
  assert.equal(brief, base + 'workbench/?page=/zh-CN/runs/xiange/requirements');
  assert.equal(example, base + 'workbench/xiange.html');
  await page.goto(brief);
  await page.getByText(/鲜格/).first().waitFor();
  assert.match(await page.locator('body').innerText(), /需求/);
  await page.goto(example);
  await page.getByRole('button', { name: /载入示例/ }).click();
  const berries = page.locator('.batch').filter({ hasText: '草莓' });
  const count = berries.locator('.portions');
  assert.match(await count.innerText(), /^2/);
  await berries.getByRole('button', { name: '扣减 草莓' }).click();
  await page.getByLabel('扣减份数').fill('1');
  await page.getByRole('button', { name: '确认扣减' }).click();
  await berries.getByText(/^1 *份/).waitFor();
  await page.reload();
  assert.match(await count.innerText(), /^1/);
  await page.getByRole('button', { name: '撤销扣减' }).click();
  await berries.getByText(/^2 *份/).waitFor();
  assert.deepEqual(calls, []);
});

test('the public walkthrough keeps the batch and active panels across reload and language changes', async t => {
  const { page, calls } = await browserPage(t, () => assert.fail('Unexpected control request'), {
    viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  });
  await page.goto(new URL('../../site/index.html', import.meta.url).href);
  await page.locator('[data-try]').click();
  assert.equal(new URL(page.url()).hash, '#workflow');
  const quantity = page.locator('#quantity');
  const use = page.locator('#consume');
  assert.equal(await quantity.textContent(), '2');
  await use.press('Enter');
  assert.equal(await quantity.textContent(), '1');
  await page.reload();
  assert.equal(await page.locator('#step2-tab').getAttribute('aria-selected'), 'true');
  assert.equal(await use.innerText(), '撤销');
  await page.locator('#file3-tab').click();
  await page.locator('.language').click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.locator('#step2-tab').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#file3-tab').getAttribute('aria-selected'), 'true');
  assert.equal(await quantity.innerText(), '1');
  assert.equal(await use.innerText(), 'Undo');
  await use.click();
  assert.equal(await quantity.innerText(), '2');
  await page.locator('#step2 [data-go]').click();
  assert.ok(await page.locator('#step3').evaluate(el => document.activeElement === el));
  assert.match(await page.locator('#step3 a').getAttribute('href'), /xiange\.html$/);
  await page.locator('#step3-tab').press('Home');
  assert.equal(await page.locator('[role=tabpanel]:visible').count(), 2);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.deepEqual(calls, []);
});

test('assembly, scroll and panel changes animate, can reverse, and leave no outgoing controls', async t => {
  const { page } = await browserPage(t, () => assert.fail('Unexpected control request'));
  for (const [file, width] of [['index', 1440], ['en', 390]]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(new URL(file === 'en' ? '../../site/en/index.html' : '../../site/index.html', import.meta.url).href);
    const path = name => join(repo, 'test-results/landing-content', file + '-' + width + '-' + name + '.png');
    await page.waitForFunction(() => !document.querySelector('.shell img').getAnimations().length);
    const audit = await measureReadability(page, { fullPage: true }, {
      surface: 'landing', primaryAction: 'start', viewport: width < 480 ? 'narrow' : 'desktop',
      locale: file === 'en' ? 'en' : 'zh',
      evalQuickstart: ['npm start', 'codex mcp add appfoundry -- "$(command -v node)" "$PWD/bin/mcp.mjs"'],
    });
    assert.equal(audit.errors, 0, JSON.stringify(audit.findings));
    await page.screenshot({ path: path('hero') });
    const device = page.locator('.device');
    const separation = () => page.evaluate(() => {
      const y = selector => document.querySelector(selector).getBoundingClientRect().top;
      return y('.base') - y('.shell');
    });
    const initial = await separation();
    await device.press('Enter');
    await page.waitForFunction(() => document.querySelector('.shell').getAnimations().some(a =>
      a.transitionProperty === 'transform' && a.effect.getComputedTiming().progress > 0));
    await page.waitForFunction(() => !document.querySelector('.shell').getAnimations().some(a => a.transitionProperty));
    assert.ok(await separation() < initial * .5);
    await page.screenshot({ path: path('assembled') });
    await device.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.shell').getAnimations().some(a => a.transitionProperty));
    await page.evaluate(() => window.scrollTo({ top: 220, behavior: 'instant' }));
    await page.waitForFunction(gap => {
      const y = selector => document.querySelector(selector).getBoundingClientRect().top;
      return y('.base') - y('.shell') < gap - 5;
    }, initial);
    for (const [root, key] of [['#workflow', 'step'], ['#evidence', 'file']]) {
      const section = page.locator(root);
      await section.evaluate(node => node.scrollIntoView({ behavior: 'instant' }));
      const first = section.locator('#' + key + '1-tab');
      const second = section.locator('#' + key + '2-tab');
      await first.press('ArrowRight');
      assert.ok(await second.evaluate(el => el === document.activeElement));
      await page.waitForFunction(id => {
        const target = document.getElementById(id);
        return target.getAnimations().some(a => a.playState === 'running' && a.effect.getComputedTiming().progress > 0);
      }, key + '2');
      await page.screenshot({ path: path(key + '-between') });
      await second.press('ArrowLeft');
      await first.press('End');
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(id => !document.getElementById(id).getAnimations().length, key + '2');
      assert.equal(await section.locator('.leaving').count(), 0);
      assert.equal(await section.locator('[role=tabpanel]:visible').count(), 1);
      assert.equal(await section.locator('[role=tabpanel]:visible').getAttribute('id'), key + '2');
      assert.equal(await second.getAttribute('aria-selected'), 'true');
      const offset = await section.evaluate(node => {
        const a = node.querySelector('[aria-selected=true]').getBoundingClientRect();
        const b = node.querySelector('.indicator').getBoundingClientRect();
        return Math.abs(a.left - b.left) + Math.abs(a.width - b.width);
      });
      assert.ok(offset < 2, 'Active tab marker lost its anchor');
      await noOverflow(page);
      await page.screenshot({ path: path(key) });
    }
  }
});

test('without scripts both languages retain all views, actual links and the full commands', async t => {
  const { page } = await browserPage(t, () => assert.fail('Unexpected control request'), {
    javaScriptEnabled: false, reducedMotion: 'reduce', viewport: { width: 320, height: 840 },
  });
  for (const file of ['index', 'en']) {
    await page.goto(new URL(file === 'en' ? '../../site/en/index.html' : '../../site/index.html', import.meta.url).href);
    assert.equal(await page.locator('[role=tabpanel]:visible').count(), 6);
    assert.equal(await page.locator('a[href*="/workbench/"]:visible').count(), 2);
    assert.equal(await page.locator('[role=tab]:visible, [data-copy]:visible').count(), 0);
    assert.match(await page.locator('#console-command').innerText(), /npm start/);
    assert.match(await page.locator('#mcp-command').innerText(), /codex mcp add appfoundry/);
    await noOverflow(page);
  }
});

test('a touch swipe navigates the example and a vertical gesture leaves the selection alone', async t => {
  const { page, context } = await browserPage(t, () => assert.fail('Unexpected control request'), {
    hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  });
  await page.goto(new URL('../../site/index.html#workflow', import.meta.url).href);
  const session = await context.newCDPSession(page);
  const swipe = async (x, y, dx, dy) => {
    const send = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    await send('touchStart', [{ x, y }]);
    await send('touchMove', [{ x: x + dx, y: y + dy }]);
    await send('touchEnd', []);
  };
  const stage = page.locator('#workflow .stage');
  const selected = page.locator('#workflow [aria-selected=true]');
  const { x, y } = await stage.boundingBox();
  await swipe(x + 230, y + 120, -140, 4);
  await page.waitForFunction(() => document.getElementById('step2-tab').ariaSelected === 'true');
  await swipe(x + 130, y + 120, 120, 6);
  await page.waitForFunction(() => document.getElementById('step1-tab').ariaSelected === 'true');
  await swipe(x + 230, y + 150, -60, -120);
  assert.equal(await selected.getAttribute('id'), 'step1-tab');
});
