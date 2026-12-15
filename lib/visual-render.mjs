import { launchChromium } from './browser-host.mjs';
import { measureHeadline } from './headline.mjs';
import { browserViewports } from './stage-checks.mjs';

export const directions = ['A', 'B', 'C'];
export const widths = ['desktop', 'narrow'];
export const anchors = ['title', 'action', 'fact'];
export const shotPath = (id, width) => '.appfoundry/visual-' + id.toLowerCase() + '-' + width + '.png';

export class InvalidStudy extends Error {}

function check(condition, message) {
  if (!condition) throw new InvalidStudy(message);
}

// Render ephemeral, inert fragments. Never give a candidate an origin, project files or a script context.
function documentFor(id, markup, copy) {
  check(typeof markup === 'string' && markup.length < 100000 &&
    !/<\s*\/?\s*(?:script|base|link|meta|iframe|frame|object|embed|html|head|body|foreignObject)\b|\son[a-z]+\s*=|@import\b|\b(?:src|srcset)\s*=/i.test(markup),
    id + ' must be a static HTML fragment with inline styles and no external resources.');
  const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const body = markup.replace(/\{\{(title|action|fact)\}\}/g, (_, key) =>
    '<span data-anchor="' + key + '">' + escape(copy[key]) + '</span>');
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" ' +
    'content="default-src \'none\';style-src \'unsafe-inline\';base-uri \'none\';form-action \'none\'">' +
    '<style>body{margin:0}*,*::before,*::after{animation:none!important;transition:none!important;box-sizing:border-box}</style><body>' + body;
}

// Runs in Chromium. Use text bounds, not container bounds, to catch clipped or hidden anchors.
function inspect(keys) {
  const { document, innerWidth, innerHeight } = globalThis;
  const boxes = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) return { error: 'horizontal overflow' };
  const regions = document.querySelectorAll('[data-work]');
  if (regions.length !== 1 || !regions[0].querySelector('[data-anchor=fact]')) return { error: 'mark one data-work region containing the fact' };
  for (const key of keys) {
    const matches = document.querySelectorAll('[data-anchor=' + key + ']');
    if (matches.length !== 1) return { error: 'insert {{' + key + '}} exactly once as visible text' };
    const el = matches[0];
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || rect.width < 3 || rect.height < 9 ||
        rect.x < -1 || rect.y < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) {
      return { error: key + ' is outside the first viewport or hidden' };
    }
    boxes.push([rect.x, rect.y]);
  }
  const work = regions[0].getBoundingClientRect();
  boxes.push([work.x, work.y], [work.right, Math.min(innerHeight, work.bottom)]);
  return { boxes };
}

// Ignore palette, typography and small shifts. Require movement of multiple landmarks
// or a substantive change to the shape of the main work region on desktop.
function sameLayout(left, right, { width, height }) {
  // Subtract the median shift so translating the entire composition cannot count as a new direction.
  const shift = axis => left.map((point, i) => point[axis] - right[i][axis]).sort((a, b) => a - b)[Math.floor(left.length / 2)];
  const dx = shift(0);
  const dy = shift(1);
  const delta = left.map(([x, y], index) =>
    Math.max(Math.abs(x - right[index][0] - dx) / width, Math.abs(y - right[index][1] - dy) / height));
  return delta.filter(value => value >= 0.09).length < 2 && Math.max(...delta) < 0.24;
}

export async function renderStudies(studies, copy, signal, typography, similar) {
  signal?.throwIfAborted();
  const browser = await launchChromium();
  const cancel = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const shots = new Map();
  const layouts = new Map();
  const viewports = browserViewports();
  try {
    for (const id of directions) {
      signal?.throwIfAborted();
      const doc = documentFor(id, studies?.[id], copy);
      const page = await browser.newPage({ javaScriptEnabled: false, serviceWorkers: 'block', reducedMotion: 'reduce' });
      try {
        await page.route('**/*', route => route.abort());
        await page.setContent(doc, { timeout: 10000 });
        for (const size of widths) {
          const viewport = viewports[size];
          await page.setViewportSize(viewport);
          const { boxes, error } = await page.evaluate(inspect, anchors);
          check(!error, id + ' ' + size + ': ' + error);
          if (similar) {
            const prior = layouts.get(size) ?? new Map();
            for (const [other, landmarks] of prior) {
              if (sameLayout(boxes, landmarks, viewport)) similar.push({ width: size, pair: [other, id] });
            }
            prior.set(id, boxes);
            layouts.set(size, prior);
          } else if (size === 'desktop') {
            for (const [other, prior] of layouts) {
              check(!sameLayout(boxes, prior, viewport), id + ' and ' + other + ' need different desktop compositions.');
            }
            layouts.set(id, boxes);
          }
          if (typography) typography[id + '-' + size] = await page.evaluate(measureHeadline, '[data-anchor="title"]');
          const shot = await page.screenshot({ timeout: 10000, animations: 'disabled' });
          if (similar) for (const other of directions) {
            check(!shots.get(shotPath(other, size))?.equals(shot), id + ' and ' + other + ' are identical on ' + size + '.');
          }
          shots.set(shotPath(id, size), shot);
        }
      } finally { await page.close(); }
    }
    return shots;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await browser.close();
    signal?.throwIfAborted();
  }
}
