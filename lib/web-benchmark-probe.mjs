// Executed by the verification runner. The product server runs in its own process.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';

const { driver, item, views, directory } = JSON.parse(process.argv[1]);
const { chromium } = await import(driver);

async function exercise(page, locale, capture) {
  const target = name => page.getByTestId(name);
  const click = name => target(name).click();
  async function text(name) {
    await target(name).waitFor({ state: 'visible' });
    const content = (await target(name).innerText()).trim();
    assert(content, name + ' is empty');
    return content;
  }
  async function changed(name, before) {
    await page.waitForFunction(([name, before]) => {
      const element = document.querySelector('[data-testid="' + name + '"]');
      return element?.innerText.trim() && element.innerText.trim() !== before;
    }, [name, before]);
    return text(name);
  }
  async function language(lang) {
    await page.waitForFunction(lang => document.documentElement.lang.split('-')[0] === lang, lang);
  }
  await language(locale);
  const ready = {
    'appfoundry-devtool': 'setup-link', 'pulse-saas': 'book-demo', 'solstice-roasters': 'roast-light',
    'ops-approval-workbench': 'pending-release', 'habit-journal-app': 'habit',
  }[item.id];
  await target(ready).first().waitFor();
  await capture('start');
  switch (item.id) {
    case 'appfoundry-devtool': {
      const review = await text('gallery-review');
      const example = await text('gallery-example');
      assert.match(review, /\b14\b/);
      assert.match(review, /\b8\b/);
      assert.match(review, /Supabase\s+Storage/i);
      assert.match(example, locale === 'zh' ? /链接|网址|URL|地址/ : /link|url|address/i);
      assert.match(example, locale === 'zh' ? /原图|照片|图片|图像|文件/ : /photo|image|file|original/i);
      const label = await text('setup-link');
      await click('setup-link');
      for (const command of item.quickstartCommands) assert((await text('setup')).includes(command), 'Missing ' + command);
      await page.waitForFunction(() => {
        const box = document.querySelector('[data-testid="setup"]').getBoundingClientRect();
        return box.top < innerHeight && box.bottom > 0;
      });
      await click('copy-start');
      await page.waitForFunction(async value => await navigator.clipboard.readText() === value, item.quickstartCommands[0]);
      await capture('action');
      const other = locale === 'en' ? 'zh' : 'en';
      await click('lang-' + other);
      await language(other);
      await page.reload();
      await language(other);
      assert.notEqual(await text('gallery-review'), review);
      assert.notEqual(await text('gallery-example'), example);
      assert.notEqual(await text('setup-link'), label);
      break;
    }
    case 'pulse-saas': {
      await click('book-demo');
      await target('email').fill('invalid');
      await click('submit');
      await text('email-error');
      assert(!await target('success').isVisible());
      await capture('action');
      await target('email').fill('demo+' + locale + '@example.org');
      await click('submit');
      await text('success');
      assert(!await target('email-error').isVisible());
      break;
    }
    case 'solstice-roasters': {
      assert(!await target('preference').isVisible(), 'Confirmation shown before selection');
      await click('roast-light');
      await capture('action');
      await click('customize');
      assert.match(await text('preference'), /浅|light/i);
      assert.match(await text('delivery'), /(?:两|二|2)\s*周|14\s*天|fortnight|(?:two|2)\s+weeks|14\s+days/i);
      break;
    }
    case 'ops-approval-workbench': {
      const count = await text('pending-count');
      assert.match(count, /^[1-9]\d*$/);
      await target('pending-release').first().click();
      const history = await text('audit');
      assert.doesNotMatch(await text('decision'), /已批准|approved/i);
      await click('approve');
      await target('confirm').waitFor();
      await capture('action');
      await click('confirm');
      assert.match(await changed('audit', history), /批准|通过|approv/i);
      assert.match(await text('decision'), /批准|通过|approved/i);
      assert.equal(Number(await changed('pending-count', count)), Number(count) - 1);
      break;
    }
    case 'habit-journal-app': {
      const week = await text('week');
      assert(!await target('habit').isChecked());
      await click('habit');
      assert(await target('habit').isChecked());
      await changed('week', week);
      await click('reflect');
      const note = locale === 'en' ? 'Morning walk by the lake.' : '早上沿湖散步。';
      await target('note').fill(note);
      await capture('action');
      await click('save');
      await text('saved');
      await page.reload();
      await target('habit').waitFor();
      assert(await target('habit').isChecked());
      await changed('week', week);
      if (!await target('note').isVisible()) await click('reflect');
      assert.equal(await target('note').inputValue(), note);
      break;
    }
    default: assert.fail('Unknown task');
  }
  await capture('finish');
}

const browser = await chromium.launch();
try {
  for (const { viewport, width, height, locale } of views) {
    const server = fork('eval-server.mjs', [], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let context;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      server.once('exit', () => controller.abort());
      const [port] = await once(server, 'message', { signal: controller.signal }).finally(() => clearTimeout(timer));
      assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Expected IPC port number');
      const origin = 'http://127.0.0.1:' + port;
      context = await browser.newContext({
        locale: locale === 'zh' ? 'zh-CN' : 'en-US', viewport: { width, height },
        serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'],
      });
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      await page.goto(origin);
      await exercise(page, locale, async state => {
        assert.equal(new URL(page.url()).origin, origin);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal overflow at ' + state);
        await page.screenshot({ animations: 'disabled', path: directory + '/' + [viewport, locale, state].join('-') + '.png' });
      });
      console.log(viewport, locale, 'passed');
    } catch (error) {
      throw new Error(viewport + ' ' + locale + ': ' + error.message, { cause: error });
    } finally {
      server.kill('SIGKILL');
      await context?.close();
    }
  }
} finally {
  await browser.close();
}
