import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { browserPage, noOverflow, repo, serveBuild, success, workbench } from './browser-harness.mjs';
import { join } from 'node:path';

const docs = join(repo, 'docs/design-guidelines');
const dataDir = join(docs, 'style-library');
const styles = JSON.parse(await readFile(join(dataDir, 'catalog.json'), 'utf8'));
const typefaces = JSON.parse(await readFile(join(dataDir, 'typefaces.json'), 'utf8'));
const route = '/design-library.html';
let host;

before(async () => { host = await serveBuild(); });
after(async () => { await host?.close(); });

test('all 41 design styles have full guides, typography rules and original WebP images', async () => {
  for (const [kind, count] of [['ui', 26], ['motion', 15]]) {
    assert.deepEqual(styles.filter(style => style.kind === kind).map(style => style.number),
      Array.from({ length: count }, (_, index) => index + 1));
  }
  assert.equal(new Set(styles.map(style => style.id)).size, styles.length);
  await Promise.all(styles.map(async style => {
    assert.match(style.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(style.summary && style.intent && style.fit.length && style.avoid.length, style.id);
    assert.ok(style.guidelines.length >= 4 && style.guidelines.every(rule => rule.title && rule.text), style.id);
    assert.ok(style.examples.length && style.examples.every(example => example.scope && example.observe), style.id);
    assert.ok(style.sources.length && style.sources.every(source => source.note), style.id);
    assert.ok([...style.examples, ...style.sources].every(link => link.title && new URL(link.url).protocol === 'https:'), style.id);
    const { heading, body, utility, landing, rules } = style.typography;
    assert.equal(Boolean(landing), style.kind === 'ui', style.id);
    if (landing) {
      assert.ok(landing.heading && landing.body, style.id);
      if (landing.hero) assert.ok(['zh', 'en'].some(lang => landing.hero[lang] !== landing.heading[lang]), style.id);
    }
    assert.ok(rules.length >= 2 && rules.every(rule => rule.trim()), style.id);
    if (utility) assert.ok(utility.label.trim(), style.id);
    for (const pair of [heading, body, utility, landing?.hero, landing?.heading, landing?.body].filter(Boolean)) {
      for (const lang of ['zh', 'en']) {
        const weight = lang === 'zh' ? pair.zhWeight ?? pair.weight : pair.weight;
        assert.match(weight, /^[1-9]00(?:–[1-9]00)?$/, style.id);
        const [min, max = min] = weight.split('–').map(Number);
        assert.ok(min <= max, style.id);
        const font = typefaces[pair[lang]];
        assert.ok(font, `${style.id}: unknown family ${pair[lang]}`);
        assert.equal(font.script, lang, pair[lang]);
        assert.equal(new URL(font.url).protocol, 'https:', pair[lang]);
        if (font.licenseUrl) assert.equal(new URL(font.licenseUrl).protocol, 'https:', pair[lang]);
        assert.ok(font.fallbacks.length && /^(?:sans-serif|serif|monospace)$/.test(font.fallbacks.at(-1)), pair[lang]);
        for (let weight = min; weight <= max; weight += 100) {
          assert.ok(font.weights.includes(weight), `${style.id}: ${pair[lang]} does not support ${weight}`);
        }
      }
    }
    assert.ok(style.visual.motif);
    if (style.kind === 'motion') assert.equal(style.visual.frames.length, 3, style.id);
    const img = await readFile(join(dataDir, 'images', style.id + '.webp'));
    assert.equal(img.toString('ascii', 0, 4), 'RIFF', style.id);
    assert.equal(img.toString('ascii', 8, 12), 'WEBP', style.id);
  }));
});

test('workbench links to searchable design catalogue and keyboard-accessible detail', async t => {
  const { page } = await browserPage(t, () => success(workbench()));
  await page.goto(host.url);
  await page.getByRole('link', { name: '设计库' }).click();
  await page.getByRole('heading', { name: '设计库', level: 1 }).waitFor();
  assert.equal(await page.locator('.style-card').count(), styles.length);
  const search = page.getByRole('searchbox', { name: '搜索设计库' });
  await search.fill('Ｂｅｎｔｏ－Ｇｒｉｄ');
  await page.getByRole('button', { name: /^功能与结构/ }).click();
  const link = page.getByRole('link', { name: '便当盒布局', exact: true });
  await link.waitFor();
  await link.press('Enter');
  await page.getByRole('heading', { name: '便当盒布局', level: 1 }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('style'), 'bento-grid');
  const guide = page.getByRole('searchbox', { name: '在本指南中搜索' });
  await guide.fill('网页案例');
  const chapter = page.getByRole('navigation', { name: '指南章节' }).getByRole('link');
  assert.equal(await chapter.count(), 1);
  await chapter.press('Enter');
  assert.equal(new URL(page.url()).hash, '#examples');
  await page.reload();
  await page.locator('#examples').getByRole('heading', { name: '网页案例' }).waitFor();
  await page.getByRole('link', { name: '返回设计目录' }).click();
  assert.equal(await search.inputValue(), 'Ｂｅｎｔｏ－Ｇｒｉｄ');
  assert.equal(await page.getByRole('button', { name: /^功能与结构/ }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: /^全部样式/ }).click();
  await search.fill('得意黑');
  await page.getByRole('status').getByText('1 个样式').waitFor();
  await page.getByRole('link', { name: '趣味与孟菲斯风格', exact: true }).waitFor();
  await search.fill('Press Start 2P');
  await page.getByRole('status').getByText('2 个样式').waitFor();
  const pixel = page.getByRole('link', { name: '像素与复古街机', exact: true });
  await pixel.waitFor();
  await pixel.click();
  await guide.fill('Press Start 2P');
  const fonts = page.getByRole('link', { name: '中英文字体', exact: true });
  await fonts.press('Enter');
  assert.equal(new URL(page.url()).hash, '#typography');
  const fontTable = page.getByRole('table', { name: 'Landing Page' });
  assert.ok(await fontTable.getByRole('link', { name: 'Press Start 2P', exact: true }).count());
  const resources = page.getByText('字体回退与授权', { exact: true });
  await resources.press('Enter');
  await page.locator('#typography details[open] code').first().waitFor();
  await noOverflow(page);
  await page.getByRole('link', { name: '返回设计目录' }).click();
  await search.fill('no-style-2748');
  await page.getByRole('heading', { name: '没有匹配的样式' }).waitFor();
  await page.getByRole('button', { name: '清除搜索和筛选' }).click();
  assert.equal(await search.inputValue(), '');
  assert.equal(await page.locator('.style-card').count(), styles.length);
});

test('all guide deep links and actual images load on a narrow viewport', async t => {
  const { page, calls } = await browserPage(t, () => success(workbench()),
    { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.goto(host.url + route);
  await page.getByLabel('类别', { exact: true }).selectOption('storytelling');
  assert.equal(await page.locator('.style-card').count(), styles.filter(style => style.category === 'storytelling').length);
  await noOverflow(page);
  for (const style of styles) {
    await page.goto(`${host.url}${route}?style=${style.id}`);
    await page.getByRole('heading', { name: style.zh, level: 1 }).waitFor();
    const img = page.getByRole('img', { name: style.visual.motif, exact: true });
    await img.evaluate(element => element.decode());
    assert.equal(await img.evaluate(element => element.naturalWidth), 960);
    assert.equal(await page.locator('#examples a').count(), style.examples.length);
    assert.equal(await page.locator('#sources a').count(), style.sources.length);
    const { heading, utility, landing } = style.typography;
    const typography = page.getByRole('table', { name: style.kind === 'ui' ? '产品界面' : '动效示例' });
    assert.equal(await typography.locator('tbody tr').count(), utility ? 3 : 2);
    const headingFonts = typography.locator('tbody tr').first().getByRole('link');
    assert.deepEqual(await headingFonts.allTextContents(), [typefaces[heading.zh].zhName ?? heading.zh, heading.en]);
    if (landing) {
      const marketing = page.getByRole('table', { name: 'Landing Page' });
      const rows = marketing.locator('tbody tr');
      assert.equal(await rows.count(), landing.hero ? 3 : 2);
      const headline = landing.hero ?? landing.heading;
      assert.deepEqual(await rows.first().getByRole('link').allTextContents(),
        [typefaces[headline.zh].zhName ?? headline.zh, headline.en]);
      await rows.first().getByRole('rowheader', { name: landing.hero ? '首屏标题 H1' : '标题 H1 / H2' }).waitFor();
    }
    await noOverflow(page);
  }
  await page.goto(host.url + route + '?style=missing');
  await page.getByRole('heading', { name: '找不到该样式' }).waitFor();
  assert.deepEqual(calls, []);
});

test('landing reference search opens a case from the design library and preserves the source filter', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { viewport: { width: 390, height: 844 } });
  await page.goto(host.url + route);
  await page.getByRole('link', { name: /Landing Page 参考库/ }).press('Enter');
  const search = page.getByRole('searchbox', { name: '搜索案例' });
  await search.fill('旅行');
  await page.getByRole('status').getByText('1 个案例', { exact: true }).waitFor();
  const entry = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Fora', exact: true }) });
  assert.match(await entry.getByRole('link', { name: '手机长图' }).getAttribute('href'), /mobile-full.jpg$/);
  await page.getByLabel('资料来源').selectOption('sqrap');
  await page.getByRole('button', { name: '清除搜索和筛选' }).waitFor();
  await page.reload();
  assert.equal(await search.inputValue(), '旅行');
  assert.equal(await page.getByLabel('资料来源').inputValue(), 'sqrap');
  await page.getByRole('button', { name: '清除搜索和筛选' }).click();
  await page.getByRole('link', { name: '首屏缩略图' }).first().waitFor();
  await noOverflow(page);
});
