import { readFile } from 'node:fs/promises';
import { assert, describes, isRecord, paths, replaceWorkerOutput, within } from './stage-files.mjs';

export const appIconSource = `${paths.prototype}/app-icon/icon.svg`;
export const appIconAssets = {
  master: { path: `${paths.prototype}/app-icon/icon-1024.png`, size: 1024, label: '应用图标 · 1024 px' },
  favicon: { path: `${paths.prototype}/app-icon/favicon-32.png`, size: 32, label: 'Web favicon · 32 px' },
  touch: { path: `${paths.prototype}/app-icon/apple-touch-icon-180.png`, size: 180, label: 'Web 主屏幕图标 · 180 px' },
};
export const appIconExports = Object.values(appIconAssets);

export function appIconFiles(icon) {
  if (icon === undefined) return [];
  assert(isRecord(icon) && describes(icon.runId) && icon.source === appIconSource
    && Array.isArray(icon.exports) && icon.exports.length === appIconExports.length
    && appIconExports.every(({ path, size }, index) =>
      icon.exports[index]?.path === path && icon.exports[index]?.size === size),
  'Invalid application icon entries in the prototype index.');
  return [appIconSource, ...appIconExports.map(({ path }) => path)];
}

export async function renderAppIcon(cwd, page, runId, signal) {
  const svg = await readFile(await within(cwd, appIconSource, { maxBytes: 64 * 1024 }), 'utf8');
  const imageUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  await page.setContent(`<style>body { margin: 0 } img { display: block; width: 100vw; height: 100vh }</style>
<img src="${imageUrl}">`, { waitUntil: 'load', timeout: 7_000 });
  await page.evaluate(async (svg) => {
    const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const root = document.documentElement;
    const shapes = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line',
      'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'desc']);
    const safePaint = /^url\(#[a-zA-Z_][\w.-]*\)$/;
    if (document.doctype || root.localName !== 'svg' || root.getAttribute('viewBox')?.trim() !== '0 0 1024 1024') {
      throw new Error('Application icon must be a static SVG with viewBox="0 0 1024 1024".');
    }
    if (root.hasAttribute('width') || root.hasAttribute('height')) {
      throw new Error('Application icon SVG must use its square viewBox for sizing.');
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.namespaceURI !== 'http://www.w3.org/2000/svg' || !shapes.has(element.localName)) {
        throw new Error(`Unsupported element in application icon: ${element.localName}.`);
      }
      for (const { localName, namespaceURI, value } of element.attributes) {
        if (localName === 'xmlns' && namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
        if (namespaceURI || /^(?:on|href$|style$)/i.test(localName)
          || (/url\s*\(/i.test(value) && !safePaint.test(value))) {
          throw new Error(`Application icon uses a non-static attribute: ${localName}.`);
        }
      }
    }
    if ([...document.childNodes].some((node) => node.nodeType === Node.PROCESSING_INSTRUCTION_NODE)) {
      throw new Error('Application icon cannot use XML processing instructions.');
    }

    const image = window.document.querySelector('img');
    await image.decode();

    const canvas = window.document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    for (const size of [1024, 32]) {
      canvas.width = size;
      canvas.height = size;
      context.drawImage(image, 0, 0, size, size);
      const { data } = context.getImageData(0, 0, size, size);
      let visiblePixels = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        if (data[offset + 3] !== 255) throw new Error('Application icon needs an opaque full-bleed background.');
        if (size === 32 && Math.max(
          Math.abs(data[0] - data[offset]),
          Math.abs(data[1] - data[offset + 1]),
          Math.abs(data[2] - data[offset + 2]),
        ) >= 32) visiblePixels++;
      }
      if (size === 32 && visiblePixels < 10) {
        throw new Error('Application icon needs a visible mark at favicon size.');
      }
    }
  }, svg);

  for (const { path, size } of appIconExports) {
    signal?.throwIfAborted();
    await page.setViewportSize({ width: size, height: size });
    // Chromium screenshots with a background produce RGB PNGs for native app stores.
    const bytes = await page.screenshot({ animations: 'disabled', timeout: 8_000 });
    await replaceWorkerOutput(cwd, path, bytes);
  }
  return { runId, source: appIconSource, exports: appIconExports.map(({ path, size }) => ({ path, size })) };
}
