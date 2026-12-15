import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { designVariables } from '../lib/design-variables.mjs';
import { compileStyles, reactStyles } from '../lib/react-prototype.mjs';
import { paths } from '../lib/stage-files.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const tokens = {
  color: { textMuted: '#344556', accent: '#FFCC00' },
  typography: {
    family: 'system-ui, "PingFang SC", sans-serif', displayFamily: 'Georgia, serif',
    landing: { hero: 'Georgia, serif' }, locales: { zh: { family: '宋体, serif', bodyLineHeight: 1.65 } },
    sizes: { body: 16, small: '0.875rem', title: 'clamp(1rem, 3vw, 3rem)' },
    weights: { body: 500 }, lineHeights: { body: 1.5 }, measure: '64ch',
  },
  spacing: { 2: 8, cardInset: '1.25rem', wide: '24' }, radius: { panel: 14 },
  layout: { breakpoints: { wide: 1040 } }, density: { row: 48 },
  motion: { duration: { reveal: 240 }, easing: { settle: 'cubic-bezier(.2,0,.3,1)' } },
};

test('approved role maps preserve units, fonts, locale and easing without accepting injected declarations', () => {
  const vars = designVariables(tokens);
  for (const item of [
    '--color-text-muted:#344556;', '--type-body:16px;', '--type-title:clamp(1rem, 3vw, 3rem);',
    '--type-small:0.875rem;', '--type-measure:64ch;', '--space-card-inset:1.25rem;', '--space-2:8px;',
    '--space-wide:24px;', '--radius-panel:14px;', '--font-body:system-ui, "PingFang SC", sans-serif;',
    '--font-display:Georgia, serif;', '--font-landing-hero:Georgia, serif;', '--font-zh:宋体, serif;',
    '--leading-zh-body:1.65;', '--leading-body:1.5;', '--weight-body:500;', '--motion-reveal:240ms;',
    '--ease-settle:cubic-bezier(.2,0,.3,1);', '--breakpoint-wide:1040px;', '--density-row:48px;',
  ]) assert.ok(vars.includes(item), item);
  assert.deepEqual(designVariables({
    typography: { family: 'Arial;src:url(test)', sizes: { a: 'calc(12px', b: '2px/*', c: Number.POSITIVE_INFINITY } },
    spacing: { bad: 'url(private)', 'oops}': 2, nested: [3], escaped: 'u\\72l(test)', other: {} },
    color: { text: '</style>', logo: 'image-set("bad")', bg: 'var(--panel))' },
  }), []);
});

test('compiled CSS applies spacing, type and radius in the actual browser', { skip: chromiumUnavailable }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'af-tokens-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, paths.prototype), { recursive: true });
  await writeFile(join(cwd, paths.tokens), JSON.stringify(tokens));
  await writeFile(join(cwd, reactStyles), 'article{padding:var(--space-card-inset);border-radius:var(--radius-panel);' +
    'font:var(--weight-body) var(--type-body)/var(--leading-body) var(--font-display);color:var(--color-text-muted)}');
  const css = await compileStyles(cwd, []);
  assert.equal(await readFile(join(cwd, paths.prototype, '_tokens.css'), 'utf8'), css);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<article>Brief</article>');
  await page.addStyleTag({ content: css });
  const computed = await page.locator('article').evaluate(node => {
    const { padding, borderRadius, fontWeight, lineHeight, fontFamily, color } = getComputedStyle(node);
    return { padding, borderRadius, fontWeight, lineHeight, fontFamily, color };
  });
  assert.deepEqual(computed, { padding: '20px', borderRadius: '14px', fontWeight: '500', lineHeight: '24px',
    fontFamily: 'Georgia, serif', color: 'rgb(52, 69, 86)' });
});
