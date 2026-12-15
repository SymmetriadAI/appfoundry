import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { browserPage, failure, noOverflow, repo, screenshot, serveBuild, success, workbench } from './browser-harness.mjs';
import { join } from 'node:path';
import { exerciseSearchHistory } from '../../examples/industry/search-browser.mjs';

const docs = join(repo, 'docs/design-guidelines');
const dataDir = join(docs, 'style-library');
const styles = JSON.parse(await readFile(join(dataDir, 'catalog.json'), 'utf8'));
const typefaces = JSON.parse(await readFile(join(dataDir, 'typefaces.json'), 'utf8'));
const { benchmarks } = JSON.parse(await readFile(join(docs, 'reference-library.json'), 'utf8'));
const english = JSON.parse(await readFile(join(repo, 'web/src/design-library/tasks.en.json'), 'utf8'));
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
    assert.ok(style.reviewCheck.zh.trim() && style.reviewCheck.en.trim(), style.id);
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
  assert.equal(await page.locator('.case-card').count(), benchmarks.flatMap(item => item.cases).filter(item => item.surface === 'product').length);
  await page.getByRole('link', { name: '动效', exact: true }).click();
  await page.locator('.motion-card').first().waitFor();
  assert.equal(await page.locator('.motion-demo').count(), 15);
  await page.getByRole('button', { name: '播放动效' }).first().click();
  await page.locator('.motion-sample[data-playing]').waitFor();
  await page.getByRole('link', { name: '视觉风格', exact: true }).click();
  await page.locator('.style-card img').first().waitFor();
  assert.equal(await page.locator('.style-card').count(), 26);
  await page.getByRole('link', { name: '全部风格与动效' }).click();
  await page.locator('.motion-card').first().waitFor();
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

test('task examples filter by surface and brand, retain a shareable task and show its source', async t => {
  const { page, calls } = await browserPage(t, () => success(workbench()), { reducedMotion: 'reduce' });
  await page.goto(host.url + route);
  await page.getByRole('link', { name: '全部任务案例' }).press('Enter');
  const rows = page.locator('.task-cases li');
  const tasks = benchmarks.flatMap(item => item.cases);
  const notes = ['compositionNotes', 'visualCraftNotes', 'motionNotes', 'avoidWhen'];
  assert.deepEqual(Object.keys(english).sort(), tasks.map(item => item.id).sort());
  for (const { id } of tasks) {
    for (const key of ['task', 'reviewCheck', ...notes]) assert.ok(english[id][key]?.trim(), id + '.' + key);
  }
  const brand = benchmarks.find(item => item.id === 'linear-app');
  const task = brand.cases.find(item => item.id === 'linear-app-command-palette');
  assert.equal(await rows.count(), tasks.length);
  const search = page.getByRole('searchbox');
  await search.fill('酒店 订房日历');
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.first().getAttribute('id'), 'case-airbnb-stays-dates');
  const modal = page.getByRole('dialog');
  await exerciseSearchHistory(page, brand, task);
  assert.deepEqual(await modal.locator('dd[lang="zh-CN"]').allTextContents(),
    [task.compositionNotes, task.visualCraftNotes, task.motionNotes, task.avoidWhen]);
  assert.equal(await modal.getByRole('link', { name: /访问参考网站/ }).getAttribute('href'), task.sourceUrl ?? brand.url);
  assert.equal(await modal.getByRole('link', { name: /图片来源/ }).getAttribute('href'), task.capture.url);
  const reviewLink = new URL(await modal.getByRole('link', { name: '筛选此素材' }).getAttribute('href'), page.url());
  assert.equal(reviewLink.searchParams.get('item'), task.id);
  assert.equal(reviewLink.searchParams.get('kind'), task.surface);
  assert.equal(reviewLink.searchParams.get('q'), 'Linear 命令面板');
  assert.equal(await modal.locator('.review-question').innerText(), task.reviewCheck);
  await noOverflow(page);
  await screenshot(page, 'task-cases-desktop-zh.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await screenshot(page, 'task-cases-narrow-zh.png');
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).searchParams.has('case'), false);
  await page.getByRole('button', { name: 'English' }).click();
  await rows.getByRole('button', { name: /keyboard command/ }).click();
  assert.deepEqual(await modal.locator('dd[lang="en"]').allTextContents(), notes.map(key => english[task.id][key]));
  await noOverflow(page);
  await screenshot(page, 'task-cases-narrow-en.png');
  await page.getByRole('button', { name: 'Close preview' }).click();
  await page.getByRole('link', { name: 'Landing page', exact: true }).click();
  assert.equal(await rows.count(), tasks.filter(item => item.surface === 'landing').length);
  await search.fill('Linear 命令面板');
  await page.getByRole('heading', { name: 'No matching examples' }).waitFor();
  await page.getByRole('button', { name: 'Clear search and filters' }).click();
  assert.equal(await rows.count(), tasks.filter(item => item.surface === 'landing').length);
  await noOverflow(page);
  await page.getByRole('link', { name: 'Visual styles', exact: true }).click();
  await page.getByRole('link', { name: 'All styles and motion' }).click();
  assert.equal(await page.locator('.style-card').count(), styles.length);
  assert.deepEqual(calls, []);
});

test('web collections can be browsed and reviewed separately without changing prior decisions', async t => {
  const { page, calls } = await browserPage(t, () => success({ revision: 0, mode: 'prefer', items: {} }),
    { reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  const added = benchmarks.flatMap(brand => brand.cases).filter(item => item.edition === 2);
  const rows = page.locator('.task-cases li');
  await page.goto(host.url + route + '?view=cases&q=Vol.2');
  assert.equal(added.length, 55);
  assert.deepEqual((await rows.evaluateAll(items => items.map(el => el.id))).sort(),
    added.map(item => 'case-' + item.id).sort());
  await page.getByRole('link', { name: '落地页', exact: true }).click();
  await page.getByRole('searchbox').fill('第2辑');
  const landings = added.filter(item => item.surface === 'landing');
  assert.equal(await rows.count(), landings.length);
  const opener = rows.getByRole('button', { name: /Playdate/ });
  await opener.click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('ArrowRight');
  assert.ok(landings.some(item => item.id === new URL(page.url()).searchParams.get('case')));
  await page.getByRole('link', { name: '筛选此素材' }).click();
  await page.getByRole('article').waitFor();
  assert.equal(await page.getByRole('searchbox').inputValue(), '第2辑');
  assert.equal(await page.locator('progress').getAttribute('max'), String(landings.length));
  await noOverflow(page);
  assert.deepEqual(calls.map(input => input.action), ['design_reviews']);
});

test('every image pair is locally archived and versioned, and the gallery loads large images on demand', async t => {
  const { page, calls } = await browserPage(t, () => success(workbench()), { reducedMotion: 'reduce' });
  const requested = new Set();
  page.on('request', request => { if (request.resourceType() === 'image') requested.add(request.url()); });
  const all = benchmarks.flatMap(brand => brand.cases);
  for (const { id, surface, capture } of all) {
    const prefix = join(docs, 'case-images', surface, id);
    const [large, thumb] = await Promise.all(['.webp', '-thumb.webp'].map(suffix => readFile(prefix + suffix)));
    assert.equal(createHash('sha256').update(large).update(thumb).digest('hex'), capture.sha256, id);
    assert.equal(new URL(capture.url).protocol, 'https:');
    assert.match(capture.date, /^\d{4}-\d\d-\d\d$/);
    assert.ok(capture.zh && capture.en && capture.width > 0 && capture.height > 0, id);
    assert.ok(['full', 'section', 'archive', 'official', 'frame', 'screen'].includes(capture.kind), id);
    if (capture.kind === 'frame') assert.ok(Number.isFinite(capture.frameSeconds), id);
  }
  assert.equal(new Set(all.map(item => item.capture.sha256)).size, all.length);
  await page.goto(host.url + route + '?view=cases');
  const thumbnails = page.locator('.case-card img');
  assert.equal(await thumbnails.count(), all.length);
  await thumbnails.evaluateAll(images => Promise.all(images.map(image => {
    image.loading = 'eager';
    return image.decode();
  })));
  assert.ok([...requested].every(url => url.startsWith(host.url + '/assets/') && url.includes('-thumb-')));
  assert.equal(requested.size, all.length);
  await page.locator('.case-card').first().click();
  const dialog = page.getByRole('dialog');
  const canvas = dialog.locator('.case-canvas');
  const large = canvas.locator('img');
  for (let i = 0; i < all.length; i++) {
    const id = new URL(page.url()).searchParams.get('case');
    const item = all.find(item => item.id === id);
    assert.ok(item, id);
    const dimensions = await large.evaluate(async image => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    assert.deepEqual(dimensions, [item.capture.width, item.capture.height], id);
    assert.equal(await dialog.locator('.case-observation').innerText(), item.capture.zh);
    await page.keyboard.press('ArrowRight');
  }
  assert.equal(requested.size, all.length * 2);
  assert.deepEqual(calls, []);
});

test('long landing captures stay visible on mobile, support zoom, paging and scoped review', async t => {
  const { page, calls } = await browserPage(t, () => success({ revision: 0, mode: 'prefer', items: {} }),
    { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const landing = benchmarks.flatMap(item => item.cases).filter(item => item.surface === 'landing');
  await page.goto(host.url + route + '?view=cases&surface=landing');
  const id = 'salesforce-sales-deal-story';
  const opener = page.locator('#case-' + id + ' button');
  await opener.press('Enter');
  const dialog = page.getByRole('dialog');
  const canvas = dialog.locator('.case-canvas');
  await canvas.locator('img').evaluate(img => img.decode());
  assert.ok(await canvas.evaluate(el => el.clientHeight > 200 && el.scrollHeight > el.clientHeight));
  await dialog.getByRole('button', { name: '原始尺寸' }).click();
  assert.ok(await canvas.evaluate(el => el.scrollWidth > el.clientWidth));
  await dialog.getByRole('button', { name: '适应窗口' }).click();
  await page.keyboard.press('ArrowLeft');
  assert.notEqual(new URL(page.url()).searchParams.get('case'), id);
  await dialog.getByRole('button', { name: '下一项' }).click();
  assert.equal(new URL(page.url()).searchParams.get('case'), id);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.closest('.case-card'));
  assert.ok(await opener.evaluate(el => el === document.activeElement));
  await page.getByRole('link', { name: '筛选本库' }).click();
  await page.getByRole('article').waitFor();
  assert.equal(await page.getByLabel('素材类型').inputValue(), 'landing');
  assert.equal(await page.locator('progress').getAttribute('max'), String(landing.length));
  const note = page.locator('#review-note');
  await note.fill('保留这张图的布局');
  await page.getByRole('button', { name: '放大查看' }).click();
  await dialog.locator('img').evaluate(img => img.decode());
  await page.keyboard.press('Escape');
  assert.equal(await note.inputValue(), '保留这张图的布局');
  assert.deepEqual(calls.map(input => input.action), ['design_reviews']);
  await noOverflow(page);
});

test('style searches match design dimensions and bilingual signals across guide navigation', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { reducedMotion: 'reduce' });
  await page.goto(host.url + route + '?view=styles');
  const search = page.getByRole('searchbox');
  await search.fill('复古像素 imagery');
  await page.getByRole('link', { name: '像素与复古街机' }).click();
  await page.getByRole('link', { name: '图像', exact: true }).waitFor();
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('link', { name: 'Imagery', exact: true }).click();
  assert.equal(await search.inputValue(), 'Imagery');
  const hits = await page.locator('.style-card').evaluateAll(links => links.map(link => new URL(link.href).searchParams.get('style')));
  assert.ok(styles.filter(style => style.dimensions.includes('imagery')).every(style => hits.includes(style.id)));
  await search.fill('图像 pixel art');
  await page.locator('.style-card[href*="style=pixel-art-retro-arcade"]').waitFor();
});

test('all guide deep links and actual images load on a narrow viewport', async t => {
  const { page, calls } = await browserPage(t, () => success(workbench()),
    { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.goto(host.url + route + '?view=styles');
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

test('each motion guide plays its own CSS demonstration and honors reduced motion', async t => {
  const { page } = await browserPage(t, () => success(workbench()), { reducedMotion: 'no-preference' });
  const effects = new Set();
  for (const { id } of styles.filter(style => style.kind === 'motion')) {
    await page.goto(host.url + route + '?style=' + id);
    const play = page.getByRole('button', { name: '播放动效' });
    const animated = page.locator('.motion-sample').locator(':scope > *').first();
    assert.equal(await animated.evaluate(element => getComputedStyle(element).animationName), 'none', id);
    await play.press('Enter');
    const effect = await animated.evaluate(element => getComputedStyle(element).animationName);
    assert.notEqual(effect, 'none', id);
    effects.add(effect);
  }
  assert.ok(effects.size >= 12);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '播放动效' }).click();
  assert.equal(await page.locator('.motion-sample i').first().evaluate(element => getComputedStyle(element).animationName), 'none');
  assert.equal(await page.locator('.guide-frames li').count(), 3);
});

test('review queue saves both collections, advances, undoes, filters and restores an item', async t => {
  const data = { revision: 0, mode: 'prefer', items: {} };
  const { page, calls } = await browserPage(t, input => {
    if (input.action === 'design_reviews') return success(data);
    assert.equal(input.action, 'review_design');
    assert.equal(input.expectedRevision, data.revision);
    data.revision++;
    if (input.mode) data.mode = input.mode;
    else data.items[input.id] = { status: input.status, note: input.note, updatedAt: new Date().toISOString() };
    return success(data);
  }, { reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  await page.goto(host.url + route);
  await page.getByRole('link', { name: '人工筛选' }).press('Enter');
  const article = page.getByRole('article');
  const note = page.getByLabel('筛选理由（可选）');
  const first = styles[0];
  const total = styles.length + benchmarks.flatMap(item => item.cases).length;
  await article.getByRole('heading', { name: first.zh }).waitFor();
  assert.equal(await page.locator('.review-list button').count(), total);
  assert.equal(await article.locator('.review-question').innerText(), first.reviewCheck.zh);
  const selected = page.locator('.review-list [aria-current]');
  await selected.press('ArrowDown');
  await article.getByRole('heading', { name: styles[1].zh }).waitFor();
  await selected.press('ArrowUp');
  await article.getByRole('heading', { name: first.zh }).waitFor();
  const mode = page.getByLabel('新运行推荐方式');
  await mode.selectOption('only');
  await page.getByText(/当前没有可推荐的素材/).waitFor();
  await note.fill('保留文字层次');
  await article.getByRole('button', { name: '选为精选' }).press('Enter');
  await article.getByRole('heading', { name: styles[1].zh }).waitFor();
  assert.equal(data.items[first.id].note, '保留文字层次');
  assert.equal(data.items[first.id].status, 'approved');
  assert.equal(await page.locator('progress').getAttribute('value'), '1');
  await article.getByRole('button', { name: '撤销' }).click();
  await article.getByRole('heading', { name: first.zh }).waitFor();
  assert.equal(data.items[first.id].status, 'pending');
  assert.equal(await note.inputValue(), '');
  await mode.selectOption('prefer');
  await page.getByText('推荐方式已保存').waitFor();
  const tasks = benchmarks.find(item => item.id === 'airbnb-stays').cases;
  const task = tasks.find(item => item.id === 'airbnb-stays-dates');
  await page.getByLabel('素材类型').selectOption('product');
  await page.getByRole('searchbox').fill('酒店');
  await page.getByRole('button', { name: new RegExp(task.task) }).click();
  await article.getByText(task.reviewCheck, { exact: true }).waitFor();
  await noOverflow(page);
  await screenshot(page, 'library-review-desktop-zh.png');
  await note.fill('不适合单日预订');
  await article.getByRole('button', { name: '排除推荐' }).click();
  await article.getByRole('button', { name: '撤销' }).waitFor();
  await page.getByLabel('筛选状态').selectOption('excluded');
  await page.reload();
  await article.getByRole('heading', { name: task.task }).waitFor();
  assert.equal(await note.inputValue(), '不适合单日预订');
  await article.getByRole('button', { name: '恢复待筛' }).click();
  await article.getByRole('heading', { name: '没有匹配的素材' }).waitFor();
  assert.equal(data.items[task.id].status, 'pending');
  assert.equal(data.items[task.id].note, '不适合单日预订');
  assert.equal(calls.filter(input => input.action === 'review_design').length, 6);
});

test('review preserves a draft through conflicts, hides private notes on auth failure and handles narrow English', async t => {
  const style = styles.find(item => item.id === 'pixel-art-retro-arcade');
  const data = { revision: 3, mode: 'prefer', items: {
    [style.id]: { status: 'pending', changed: true, note: '旧记录', updatedAt: new Date().toISOString() },
  } };
  const { page } = await browserPage(t, input => {
    if (input.action === 'design_reviews') return success(data);
    if (data.revision === 3) {
      data.items[style.id].note = '其他人的意见';
      data.revision++;
      return failure(409, 'Conflict');
    }
    return failure(401, 'Unauthorized');
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.goto(host.url + route + '?view=review&item=' + style.id);
  const article = page.getByRole('article');
  await article.getByText('内容已更新，请重新核对。').waitFor();
  const note = page.locator('#review-note');
  await note.fill('我的记录');
  const approve = article.getByRole('button', { name: '选为精选' });
  await approve.click();
  await article.getByRole('button', { name: '载入最新结果' }).click();
  await article.getByText(/其他人的意见/).waitFor();
  assert.equal(await note.inputValue(), '我的记录');
  await noOverflow(page);
  await screenshot(page, 'library-review-narrow-zh.png');
  await page.getByRole('button', { name: 'English' }).click();
  await article.getByText(style.reviewCheck.en, { exact: true }).waitFor();
  assert.equal(await note.inputValue(), '我的记录');
  await noOverflow(page);
  await screenshot(page, 'library-review-narrow-en.png');
  await article.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('link', { name: /Sign in on the workbench/ }).waitFor();
  assert.equal(await article.count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /我的记录|其他人的意见/);
});
