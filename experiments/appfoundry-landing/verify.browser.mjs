import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from '../../lib/browser-host.mjs';
import { auditReadability } from '../../lib/prototype-readability.mjs';
import { validateBrief, validateScreens, validateTokens } from '../../lib/stage-validation.mjs';

const siteRoot = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(siteRoot, '../..');
const snapshotDir = join(repoRoot, 'test-results', 'appfoundry-landing');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '': 'text/plain; charset=utf-8',
};

function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const target = resolve(rootDir, '.' + pathname);
      if (!target.startsWith(rootDir)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const info = await stat(target).catch(() => null);
      const filePath = info?.isDirectory() ? join(target, 'index.html') : target;
      const body = await readFile(filePath);
      const mime = mimeTypes[extname(filePath)] ?? 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function verifyStaticContracts() {
  const run = { id: 'appfoundry-obsidian-v8', mode: 'new', platforms: ['web'], protocolVersion: 8 };
  await validateBrief(siteRoot, run);
  const tokens = await validateTokens(siteRoot, run);
  await validateScreens(siteRoot, run);

  const tokensCss = await readFile(join(siteRoot, 'tokens.css'), 'utf8');
  for (const [cssVar, tokenKey] of [
    ['--color-background', 'background'],
    ['--color-surface', 'surface'],
    ['--color-text', 'text'],
    ['--color-accent', 'accent'],
    ['--color-on-accent', 'onAccent'],
  ]) {
    const pattern = new RegExp(`${cssVar}:\\s*${tokens.color[tokenKey]}\\b`, 'i');
    assert.match(tokensCss, pattern, `tokens.css must match design-tokens.json for ${cssVar}`);
  }

  const siteCss = await readFile(join(siteRoot, 'site.css'), 'utf8');
  assert.doesNotMatch(siteCss, /#[0-9a-f]{3,8}\b/i, 'site.css must consume semantic CSS tokens without hardcoded hex colors.');
  assert.doesNotMatch(siteCss, /\brgba?\(/i, 'site.css must consume semantic CSS tokens without hardcoded rgb/rgba colors.');
  assert.doesNotMatch(siteCss, /transition\s*:\s*all\b/i, 'site.css must not use transition: all.');
  assert.match(siteCss, /@view-transition\s*\{[^}]*navigation:\s*auto/i, 'site.css must declare cross-document view transitions.');
  assert.match(siteCss, /prefers-reduced-motion:\s*reduce/i, 'site.css must provide a reduced-motion rule.');

  const protoIndex = JSON.parse(await readFile(join(siteRoot, '.appfoundry/prototype/images.json'), 'utf8'));
  assert.equal(protoIndex.logo?.path, '.appfoundry/prototype/brand/logo.png');
  assert.equal(protoIndex.visualAssets?.length, 4, 'Prototype manifest must record all 4 custom visual assets.');
  console.log('✓ Static v8 contracts, token sync, CSS guardrails, and 5-asset prototype manifest passed.');
}

async function main() {
  await verifyStaticContracts();
  await mkdir(snapshotDir, { recursive: true });
  const { server, baseUrl } = await startStaticServer(siteRoot);
  const browser = await launchChromium();

  try {
    // 1. Fresh visit browser locale detection: en-US -> en, zh-Hans-CN -> zh-CN, fr-FR -> zh-CN fallback
    for (const [locale, expectedLang, expectedH1] of [
      ['en-US', 'en', 'Freeze the spec.'],
      ['zh-Hans-CN', 'zh-CN', '先冻结规格'],
      ['fr-FR', 'zh-CN', '先冻结规格'],
    ]) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      assert.equal(await page.evaluate(() => document.documentElement.lang), expectedLang, `Expected ${expectedLang} for ${locale}`);
      assert.match(await page.locator('h1').textContent(), new RegExp(expectedH1));
      assert.deepEqual(errors, [], `Console/page errors on ${locale}`);
      await ctx.close();
    }
    console.log('✓ Browser locale auto-detection & fallback (en-US, zh-Hans-CN, fr-FR -> zh-CN) passed.');

    // 2. Interactive Live Pipeline Simulator, keyboard language switching, state preservation & reload persistence
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/#start`, { waitUntil: 'networkidle' });
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');

      // Open disclosure and switch simulator to Gate 02 (parallel)
      await page.locator('.disclosure summary').click();
      assert.equal(await page.locator('.disclosure').evaluate((el) => el.open), true);
      await page.locator('[data-gate-btn="parallel"]').click();
      assert.equal(await page.locator('[data-gate-btn="parallel"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#sim-badge').textContent(), 'GATE 02 · CONCURRENT');
      assert.equal(await page.locator('#sim-file-label').textContent(), '.appfoundry/implementation.json');
      assert.equal(await page.locator('#sim-mode-label').textContent(), 'PARALLEL GIT');
      assert.match(await page.locator('#sim-log').textContent(), /worktree\/frontend/);

      // Switch to Chinese via keyboard (focus + Enter): preserves hash, disclosure, AND selected simulator gate
      const zhLink = page.locator('[data-locale-link="zh-CN"]');
      await zhLink.focus();
      await page.keyboard.press('Enter');

      assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
      assert.match(await page.title(), /先冻结规格/);
      assert.match(await page.locator('h1').textContent(), /先冻结规格/);
      assert.equal(await page.locator('[data-primary-action]').textContent().then((s) => s.replace(/\s+/g, ' ').trim()), '查看本机启动 ↓');
      assert.equal(await page.evaluate(() => location.hash), '#start');
      assert.equal(await page.locator('.disclosure').evaluate((el) => el.open), true);
      assert.equal(await page.locator('[data-gate-btn="parallel"]').getAttribute('aria-pressed'), 'true');
      assert.match(await page.locator('#sim-title').textContent(), /互斥目录独立工作树并行/);

      // Verify Replay full run starts on Gate 01 and can be interrupted cleanly by manual gate click
      await page.locator('#replay-run').click();
      assert.equal(await page.locator('#replay-run').getAttribute('data-playing'), 'true');
      assert.equal(await page.locator('[data-gate-btn="spec"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#sim-badge').textContent(), 'GATE 01 · SEALED');
      await page.locator('[data-gate-btn="delivery"]').click();
      assert.equal(await page.locator('#replay-run').getAttribute('data-playing'), 'false');
      assert.equal(await page.locator('#sim-badge').textContent(), 'GATE 04 · DELIVERED');
      assert.equal(await page.locator('#sim-file-label').textContent(), '.appfoundry/DELIVERY.md');

      // Reload inside en-US browser: explicit zh-CN choice MUST persist
      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
      assert.match(await page.locator('h1').textContent(), /先冻结规格/);

      // Switch back to English via keyboard
      const enLink = page.locator('[data-locale-link="en"]');
      await enLink.focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
      assert.match(await page.locator('h1').textContent(), /Freeze the spec/);
      assert.equal(await page.locator('[data-primary-action]').textContent().then((s) => s.replace(/\s+/g, ' ').trim()), 'Set up locally ↓');
      await ctx.close();
    }
    console.log('✓ Live Pipeline Simulator, replay interruption, keyboard bilingual switching & persistence passed.');

    // 3. All 5 bespoke visuals (logo + 4 WebP 3D renders), copy success/fallback & primary CTA
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text) => {
              if (window.__failClipboard) throw new Error('denied');
              window.__copied.push(text);
            },
          },
        });
      });
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });

      // Brand logo renders cleanly at 256x256
      const logoStats = await page.locator('.brand img').evaluate((img) => ({
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      }));
      assert.equal(logoStats.complete, true);
      assert.equal(logoStats.naturalWidth, 256);
      assert.equal(logoStats.naturalHeight, 256);

      // All 4 bespoke 3D studio renders load at 1280x720
      const artworkStats = await page.locator('img.depth-artwork').evaluateAll((imgs) => imgs.map((img) => ({
        src: img.getAttribute('src'),
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      })));
      assert.equal(artworkStats.length, 4);
      for (const art of artworkStats) {
        assert.equal(art.complete, true, `${art.src} must finish loading`);
        assert.equal(art.naturalWidth, 1280, `${art.src} naturalWidth should be 1280`);
        assert.equal(art.naturalHeight, 720, `${art.src} naturalHeight should be 720`);
      }

      // Copy workbench command
      await page.locator('[data-copy="workbench-command"]').click();
      assert.match(await page.locator('#copy-status').textContent(), /已复制启动本机工作台命令/);
      const copied = await page.evaluate(() => window.__copied);
      assert.match(copied[0], /APPFOUNDRY_CODEX_NETWORK=1 npm start/);

      // Copy MCP command with clipboard denied -> graceful fallback
      await page.evaluate(() => { window.__failClipboard = true; });
      await page.locator('[data-copy="mcp-command"]').click();
      assert.match(await page.locator('#copy-status').textContent(), /手动复制/);

      // Primary CTA navigates to #start
      await page.locator('[data-primary-action]').click();
      assert.equal(await page.evaluate(() => location.hash), '#start');
      await ctx.close();
    }
    console.log('✓ Logo + 4 bespoke 1280x720 WebP visuals, copy success/fallback & primary CTA passed.');

    // 4. Script-free static HTML baselines for / and /en/
    for (const [route, expectedLang, expectedH1] of [
      ['/', 'zh-CN', '先冻结规格'],
      ['/en/', 'en', 'Freeze the spec.'],
    ]) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'load' });
      assert.equal(await page.evaluate(() => document.documentElement.lang), expectedLang);
      assert.match(await page.locator('h1').textContent(), new RegExp(expectedH1));
      assert.equal(await page.locator('[data-primary-action]').isVisible(), true);
      assert.equal(await page.locator('#replay-run').isVisible(), false, 'Replay button stays hidden without JS');
      await ctx.close();
    }
    console.log('✓ Script-free static HTML baselines (/ and /en/) passed.');

    // 5. Reduced-motion parity check
    {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: 'zh-CN',
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const scrollBehavior = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
      assert.equal(scrollBehavior, 'auto');
      const heroOpacity = await page.locator('h1').evaluate((el) => Number(getComputedStyle(el).opacity));
      assert.equal(heroOpacity, 1);
      await ctx.close();
    }
    console.log('✓ Reduced-motion static parity passed.');

    // 6. Real-site auditReadability across 1440/768/390 x zh/en + visual snapshots
    const viewports = [
      ['desktop', { width: 1440, height: 900 }],
      ['tablet', { width: 768, height: 1024 }],
      ['narrow', { width: 390, height: 844 }],
    ];
    for (const [localeCode, browserLocale, route, primaryAction] of [
      ['zh', 'zh-CN', '/', '查看本机启动'],
      ['en', 'en-US', '/en/', 'Set up locally'],
    ]) {
      for (const [vpName, size] of viewports) {
        const ctx = await browser.newContext({
          viewport: size,
          locale: browserLocale,
          reducedMotion: 'reduce',
        });
        const page = await ctx.newPage();
        const failedRequests = [];
        page.on('requestfailed', (req) => failedRequests.push(req.url()));
        page.on('response', (res) => { if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`); });
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        assert.deepEqual(failedRequests, [], `Network errors on ${localeCode}/${vpName}`);

        const audit = await page.evaluate(auditReadability, {
          primaryAction,
          viewport: vpName,
          locale: localeCode,
        });
        console.log(`  auditReadability [${localeCode}] ${vpName}: samples=${audit.samples} errors=${audit.errors} warnings=${audit.findings.length - audit.errors}`);
        for (const f of audit.findings) {
          console.log(`    - (${f.severity}) ${f.code}: ${f.detail}${f.text ? ' | ' + f.text : ''}`);
        }
        assert.equal(audit.errors, 0, `Readability errors found on ${localeCode}/${vpName}`);

        if (vpName !== 'tablet') {
          await page.screenshot({
            path: join(snapshotDir, `landing-${vpName}-${localeCode}.png`),
            fullPage: false,
            animations: 'disabled',
          });
          await page.screenshot({
            path: join(snapshotDir, `landing-${vpName}-${localeCode}-full.png`),
            fullPage: true,
            animations: 'disabled',
          });
        }
        await ctx.close();
      }
    }
    console.log('✓ All 6 viewport × locale readability audits passed with 0 errors and snapshots saved.');
  } finally {
    await browser.close();
    server.close();
  }
}

await main();
