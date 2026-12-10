import { readFile } from 'node:fs/promises';
import { BrowserHostError, launchChromium } from './browser-host.mjs';
import { appIconExports, appIconFiles, appIconSource, renderAppIcon } from './stage-app-icon.mjs';
import { brandLogoReference, brandLogoFiles, logoDataUrl, publishBrandLogo } from './stage-brand-logo.mjs';
import { assert, artifact, fileExists, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';

const viewports = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 768, height: 1024 },
  narrow: { width: 390, height: 844 },
  native: { width: 390, height: 844 },
};

export function prototypeTargets(catalog, mode) {
  return catalog.pages.filter((page) => mode !== 'incremental' || catalog.changedPageIds.includes(page.id));
}

export async function capturePrototypes({ cwd, catalog, run, designIcon, generatedLogo, signal, onEvent }) {
  const targets = prototypeTargets(catalog, run.mode);
  const previous = await fileExists(cwd, paths.prototypeIndex)
    ? await readJSON(cwd, paths.prototypeIndex) : {};
  const oldImages = previous.images ?? [];
  let { appIcon, logo } = previous;
  if (!designIcon) appIconFiles(appIcon);
  brandLogoFiles(logo);
  const currentPages = new Set(catalog.pages.map((page) => page.id));
  const replaced = new Set(targets.map((page) => page.id));
  const retained = oldImages.filter((image) => currentPages.has(image.pageId) && !replaced.has(image.pageId));
  if (generatedLogo && retained.length) {
    const retainedPages = new Set(retained.map(image => image.pageId));
    for (const page of catalog.pages.filter(page => retainedPages.has(page.id))) {
      const source = await within(cwd, `${paths.prototype}/${page.id}.html`, { maxBytes: 1_000_000 });
      const html = await readFile(source, 'utf8');
      if (embedBrandLogo(html, '') !== html) {
        targets.push(page);
        replaced.add(page.id);
      }
    }
  }
  const images = retained.filter(image => !replaced.has(image.pageId));
  const newImages = [];
  if (targets.length || designIcon || generatedLogo) {
    const browser = await launchChromium().catch((error) => {
      if (error instanceof BrowserHostError) throw error;
      throw new Error(`Could not start Chromium for prototype capture. Run npx playwright install chromium on the worker. ${error.message}`);
    });
    const stop = () => { void browser.close().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      if (designIcon) {
        const context = await prototypeContext(browser, { width: 32, height: 32 });
        try {
          appIcon = await renderAppIcon(cwd, await context.newPage(), run.id, signal);
          await onEvent?.({ type: 'prototype', message: '已导出应用图标（1024、180、32 px）。' });
        } finally {
          await context.close();
        }
      }
      if (generatedLogo) {
        const context = await prototypeContext(browser, { width: 32, height: 32 });
        try {
          logo = await publishBrandLogo(cwd, await context.newPage(), generatedLogo, run.id, signal);
          await onEvent?.({ type: 'prototype', message: '已生成透明品牌 Logo。' });
        } finally {
          await context.close();
        }
      }
      const logoUrl = logo && targets.length
        ? logoDataUrl(generatedLogo ?? await readFile(await within(cwd, logo.path))) : null;
      for (const target of targets) {
        const source = `${paths.prototype}/${target.id}.html`;
        const authored = await readFile(await within(cwd, source, { maxBytes: 1_000_000 }), 'utf8');
        const html = logoUrl ? embedBrandLogo(authored, logoUrl) : authored;
        assert(/<!doctype html>/i.test(html) && /viewport/i.test(html) && /<body[\s>]/i.test(html),
          `Prototype ${source} must be a complete responsive HTML document.`);
        const sizes = target.platform === 'web' ? ['desktop', 'narrow'] : ['native'];
        if (target.platform === 'web' && target.surface === 'landing') sizes.push('tablet');
        for (const viewport of sizes) {
          signal?.throwIfAborted();
          const context = await prototypeContext(browser, viewports[viewport]);
          try {
            const page = await context.newPage();
            await page.setContent(html, { waitUntil: 'load', timeout: 7_000 });
            const layout = await page.locator('body').evaluate((body) => ({
              visible: body.innerText.trim().length,
              height: document.documentElement.scrollHeight,
              width: document.documentElement.scrollWidth,
            }));
            assert(layout.visible > 5, `Prototype ${source} has no readable content.`);
            assert(layout.height <= 8_000 && layout.width <= viewports[viewport].width + 2,
              `Prototype ${source} overflows at ${viewport}.`);
            const bytes = await page.screenshot({ fullPage: true, animations: 'disabled', timeout: 8_000 });
            const path = `${paths.prototype}/${target.id}-${viewport}.png`;
            await replaceWorkerOutput(cwd, path, bytes);
            const image = {
              pageId: target.id, platform: target.platform, viewport, source, path,
              ...(generatedLogo && html !== authored && { logoRunId: run.id }),
              width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20),
            };
            images.push(image);
            newImages.push({ ...image, title: target.title });
            await onEvent?.({ type: 'prototype', message: `${target.title} / ${viewport}` });
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      await browser.close().catch(() => {});
    }
  }
  signal?.throwIfAborted();
  await replaceWorkerOutput(cwd, paths.prototypeIndex, JSON.stringify({ version: 1, images, appIcon, logo }, null, 2) + '\n');
  const published = [
    await artifact(cwd, paths.prototypeIndex, '原型产物索引'),
    ...await Promise.all(newImages.map((image) => artifact(cwd, image.path, `${image.title} · ${image.viewport}`, 'image'))),
  ];
  if (designIcon) {
    published.push(...await Promise.all(appIconExports.map(({ path, label }) => artifact(cwd, path, label, 'image'))));
  }
  if (generatedLogo) published.push(await artifact(cwd, logo.path, '品牌 Logo · 透明 PNG', 'image'));
  const sources = new Set(newImages.map(image => image.source));
  if (designIcon) sources.add(appIconSource);
  return { artifacts: published, checkpointPaths: [...sources] };
}

function isBrandLogoReference(value) {
  return value.trim().replace(/^\.?\//, '') === brandLogoReference;
}

export function embedBrandLogo(html, dataUrl) {
  return html
    .replace(/(<img\b[^>]*?\s+src\s*=\s*)(["'])([^"']*)\2/gi, (match, attr, quote, path) =>
      isBrandLogoReference(path) ? `${attr}${quote}${dataUrl}${quote}` : match)
    .replace(/(<image\b[^>]*?\s+(?:xlink:)?href\s*=\s*)(["'])([^"']*)\2/gi, (match, attr, quote, path) =>
      isBrandLogoReference(path) ? `${attr}${quote}${dataUrl}${quote}` : match)
    .replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (match, quote, path) =>
      isBrandLogoReference(path) ? `url(${quote || '"'}${dataUrl}${quote || '"'})` : match);
}

async function prototypeContext(browser, viewport) {
  const context = await browser.newContext({ viewport, javaScriptEnabled: false, serviceWorkers: 'block' });
  await context.route('**/*', (route) => route.abort());
  return context;
}
