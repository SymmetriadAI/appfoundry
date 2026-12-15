// Copied into the frozen acceptance tree. The project adapter supplies only
// the real browser session, never measurements or expected outcomes.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { matchesRoute } from './feature-probe.mjs';
import { runMotionAudit } from './motion-audit.mjs';
import { measureReadability } from './prototype-readability.mjs';

const sizes = { desktop: [1440, 900], narrow: [390, 844], tablet: [768, 1024] };
function summarize({ errors, warnings, findings, reducedMotion, samples }) {
  const first = findings.find(item => item.severity === 'error');
  return { errors, warnings, reducedMotion, samples, ...(first && { firstError: first.code + ' ' + first.detail }) };
}

export async function inspectRepairs(adapter, pages) {
  const views = [];
  const contexts = new WeakSet();
  for (const { id, route, surface, primaryAction } of pages) {
    const widths = surface === 'landing' ? Object.keys(sizes) : ['desktop', 'narrow'];
    for (const locale of ['zh', 'en']) for (const viewport of widths) {
      const [width, height] = sizes[viewport];
      const view = { id, locale, viewport };
      for (const reducedMotion of [false, true]) {
        const session = await adapter.openVisual({ pageId: id, route, locale: locale === 'zh' ? 'zh-CN' : 'en',
          viewport: { width, height }, reducedMotion: reducedMotion ? 'reduce' : 'no-preference' });
        try {
          const { page } = session;
          const context = page.context();
          assert(!contexts.has(context), 'A fresh browser context is required for each visual observation.');
          contexts.add(context);
          assert.deepEqual(page.viewportSize(), { width, height });
          assert(matchesRoute(route, page.url()), 'Wrong repair route for ' + id);
          assert.equal(await page.evaluate(() => globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches), reducedMotion);
          const root = page.locator('[data-af-page="' + id + '"]');
          await root.waitFor({ state: 'visible', timeout: 5_000 });
          if (reducedMotion) {
            const maxHeight = Math.min(24000, Math.max(8000, Math.floor(11520000 / width)));
            const heightPx = await page.evaluate(() => globalThis.document.documentElement.scrollHeight);
            assert(heightPx <= maxHeight, 'Visual repair exceeds capture bounds.');
            view.readability = summarize(await measureReadability(page, {
              clip: { x: 0, y: 0, width, height: heightPx }, animations: 'disabled', scale: 'css', timeout: 8_000,
            }, { pageId: id, locale, viewport, surface, primaryAction, maxHeight, protocolVersion: 34 }));
          }
          view[reducedMotion ? 'reduced' : 'normal'] = summarize(await runMotionAudit(page, { reducedMotion }));
        } finally {
          await session.close();
        }
      }
      views.push(view);
    }
  }
  return views;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , token, ...ids] = process.argv;
  assert(/^[a-f0-9]{32}$/.test(token) && ids.length && new Set(ids).size === ids.length);
  const { pages } = JSON.parse(await readFile('.appfoundry/pages.json'));
  const selected = ids.map(id => pages.find(page => page.id === id && page.platform === 'web'));
  assert(selected.every(Boolean));
  const adapter = await import('../tests/appfoundry/visual-repair.mjs');
  try {
    const views = await inspectRepairs(adapter, selected);
    await mkdir('test-results/appfoundry', { recursive: true });
    await writeFile('test-results/appfoundry/visual-' + token + '.json', JSON.stringify({ token, views }), { flag: 'wx' });
  } finally {
    await adapter.shutdown?.();
  }
}
