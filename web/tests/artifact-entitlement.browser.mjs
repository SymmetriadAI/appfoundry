import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { browserPage, data, failure, fixtures, refocus, runHref, serveBuild, success } from './browser-harness.mjs';

let server;
before(async () => { server = await serveBuild(); });
after(async () => { await server?.close(); });

const protectedArtifact = data('get-delivered').artifacts.find(artifact => artifact.stage === 'design');
const otherArtifact = { ...protectedArtifact, id: '77da571c-abd4-40bf-87c2-000000000109', label: '独立测试文档' };
const textFile = data('artifact-markdown');
const forbidden = failure(403, '没有访问权限。');

function row(page, artifact = protectedArtifact) {
  return page.locator('.artifact').filter({ has: page.getByText(artifact.label, { exact: true }) });
}

const preview = item => item.getByRole('button', { name: '预览', exact: true });
const download = item => item.getByRole('button', { name: /^下载 / });
const denial = item => item.getByText('没有访问权限。', { exact: true });
const retry = item => item.getByRole('button', { name: '重新读取产物', exact: true });
const close = item => item.getByRole('button', { name: '关闭预览', exact: true });

async function setup(t, respond) {
  const run = data('get-delivered');
  run.artifacts = [protectedArtifact, otherArtifact];
  const context = await browserPage(t, input => {
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') return success(run);
    assert.equal(input.action, 'artifact');
    assert.equal(input.runId, run.id);
    assert.ok(run.artifacts.some(artifact => artifact.id === input.artifactId));
    return respond(input);
  });
  const { page } = context;
  await page.goto(server.url + runHref(run));
  await page.locator('[data-stage="design"]').click();
  await preview(row(page)).waitFor();
  return { ...context, run };
}

function waitForArtifact(page, artifact = protectedArtifact) {
  return page.waitForRequest(request => request.url().endsWith('/api/control') &&
    request.postDataJSON()?.action === 'artifact' && request.postDataJSON()?.artifactId === artifact.id);
}

for (const pendingMode of ['download', 'preview']) {
  test(`artifact denial cancels pending same-row ${pendingMode} and leaves another row available`, async t => {
    const held = Promise.withResolvers();
    t.after(() => held.resolve(success(textFile)));
    const responses = [held.promise, forbidden, success(textFile)];
    const { page, run } = await setup(t, input => input.artifactId === protectedArtifact.id
      ? responses.shift() : success({ ...textFile, filename: 'other-artifact.md' }));
    const target = row(page);
    const other = row(page, otherArtifact);
    const downloads = [];
    page.on('download', event => downloads.push(event.suggestedFilename()));
    const request = waitForArtifact(page);
    await (pendingMode === 'download' ? download(target) : preview(target)).click();
    const pending = await request;
    const aborted = page.waitForEvent('requestfailed', candidate => candidate === pending);
    await (pendingMode === 'download' ? preview(target) : download(target)).click();
    await denial(target).waitFor();
    await aborted;
    held.resolve(success(textFile));

    assert.equal(await target.locator('pre, img').count(), 0);
    assert.equal(await download(target).isDisabled(), true);
    assert.equal(await denial(other).count(), 0);

    const allowed = page.waitForEvent('download');
    const requestForOther = waitForArtifact(page, otherArtifact);
    await download(other).click();
    assert.deepEqual((await requestForOther).postDataJSON(), { action: 'artifact', runId: run.id, artifactId: otherArtifact.id });
    assert.equal((await allowed).suggestedFilename(), 'other-artifact.md');
    assert.deepEqual(downloads, ['other-artifact.md']);
    assert.equal(await target.locator('pre, img').count(), 0);

    await retry(target).click();
    await target.locator('pre').waitFor();
    assert.equal(await target.locator('pre').textContent(), textFile.content);
    assert.equal(await denial(target).count(), 0);
  });
}

test('download denial hides a previously displayed preview until explicit retry', async t => {
  const responses = [success(textFile), forbidden, success(textFile)];
  const { page } = await setup(t, () => responses.shift());
  const target = row(page);
  await preview(target).click();
  await target.locator('pre').waitFor();
  await download(target).click();
  await denial(target).waitFor();
  assert.equal(await target.locator('pre, img').count(), 0);
  await retry(target).click();
  await target.locator('pre').waitFor();
  assert.equal(await target.locator('pre').textContent(), textFile.content);
});

// FFmpeg generated this 64 × 64 solid-color AVIF. GIF is a one-pixel raster.
const sampleAvif = [
  'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBp',
  'Y3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAkAAAAKGlpbmYAAAAAAAEAAAAaaW5m',
  'ZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAABAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAMYXYx',
  'Q4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAsbWRhdAoLAgAABRV//Er5AEAyFRAArAIFFCCB',
  'AAADJP5qdfW1faqajA==',
].join('');
const sampleGif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

test('raster preview checks bytes for each supported MIME and still downloads the original bytes', async t => {
  const png = data('artifact-png');
  let content = png;
  const { page, run } = await setup(t, () => success(content));
  const target = row(page);
  const generated = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'blue';
    ctx.fillRect(0, 0, 4, 4);
    return ['image/jpeg', 'image/webp'].map(mime => canvas.toDataURL(mime));
  });
  const images = {
    'image/png': png.content,
    'image/gif': sampleGif,
    'image/avif': sampleAvif,
  };
  for (const url of generated) {
    const [, mime, bytes] = url.match(/^data:(image\/(?:jpeg|webp));base64,(.*)$/);
    images[mime] = bytes;
  }

  for (const [mime, bytes] of Object.entries(images)) {
    content = { ...png, mime, content: bytes };
    await preview(target).click();
    await target.locator('img').evaluate(image => image.decode());
    assert.ok(await target.locator('img').evaluate(image => image.naturalWidth > 0), mime);
    await close(target).click();

    content = { ...content, content: mime === 'image/png' ? images['image/jpeg'] : png.content };
    await preview(target).click();
    await target.getByText('产物内容与声明的图片格式不符。').waitFor();
    assert.equal(await target.locator('img, pre').count(), 0, mime);
    await close(target).click();
  }

  const downloaded = page.waitForEvent('download');
  const downloadRequest = waitForArtifact(page);
  await download(target).click();
  assert.deepEqual((await downloadRequest).postDataJSON(), { action: 'artifact', runId: run.id, artifactId: protectedArtifact.id });
  const result = await downloaded;
  assert.equal(result.suggestedFilename(), content.filename);
  assert.deepEqual(await readFile(await result.path()), Buffer.from(content.content, 'base64'));
});

test('artifact errors stay in the corresponding row and an abandoned response cannot reopen a preview', async t => {
  let response;
  const { page } = await setup(t, () => response);
  const target = row(page);
  const other = row(page, otherArtifact);

  for (const [value, message] of [
    [failure(404, '产物文件不可用。'), '产物文件不可用。'],
    [failure(413, '内容超过大小上限。'), '内容超过大小上限。'],
    ['network', '无法连接控制服务，请检查网络。'],
  ]) {
    response = value;
    await preview(target).click();
    await target.getByText(message, { exact: true }).waitFor();
    assert.equal(await other.getByText(message, { exact: true }).count(), 0);
    await close(target).click();
  }

  const held = Promise.withResolvers();
  t.after(() => held.resolve(success(textFile)));
  response = held.promise;
  const request = waitForArtifact(page);
  await preview(target).click();
  const pending = await request;
  const aborted = page.waitForEvent('requestfailed', candidate => candidate === pending);
  const logs = page.getByRole('tab', { name: '阶段日志' });
  await logs.click();
  await aborted;
  held.resolve(success(textFile));
  assert.equal(await logs.getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-stage="design"]').getAttribute('aria-pressed'), 'true');
  await page.getByRole('tab', { name: '产物' }).click();
  assert.equal(await preview(target).getAttribute('aria-expanded'), 'false');
  assert.equal(await target.locator('pre, img').count(), 0);
});

test('lost authorization removes displayed evidence, aborts another read, and isolates the next question round', async t => {
  const held = Promise.withResolvers();
  t.after(() => held.resolve(success(textFile)));
  let run = data('get-waiting');
  run.artifacts = [
    { ...protectedArtifact, stage: 'discovery' },
    { ...otherArtifact, stage: 'discovery' },
  ];
  const token = 'isolated-artifact-rotation-token';
  let expired = false;
  const { page } = await browserPage(t, (input, headers) => {
    if (headers.authorization !== `Bearer ${token}` || (expired && input.action === 'get')) return fixtures['auth-required'];
    if (input.action === 'list') return fixtures['list-mixed-online'];
    if (input.action === 'get') return success(run);
    assert.equal(input.action, 'artifact');
    assert.equal(input.runId, run.id);
    return input.artifactId === otherArtifact.id ? held.promise : success(textFile);
  });
  await page.goto(server.url + runHref(run));
  const accessToken = page.getByLabel('访问令牌');
  const connect = page.getByRole('button', { name: '连接', exact: true });
  await accessToken.fill(token);
  await connect.click();
  await page.locator('#answer-0').fill('本轮的私有草稿');
  await preview(row(page)).click();
  await row(page).locator('pre').waitFor();
  assert.equal(await row(page).locator('pre').textContent(), textFile.content);

  const request = waitForArtifact(page, otherArtifact);
  await download(row(page, otherArtifact)).click();
  const pending = await request;
  const aborted = page.waitForEvent('requestfailed', candidate => candidate === pending);
  await refocus(page, 'get', () => { expired = true; });
  await accessToken.waitFor();
  await aborted;
  held.resolve(success(textFile));
  assert.equal(await page.locator('pre').count(), 0);
  assert.equal(await row(page).count(), 0);
  assert.equal(await page.locator('#answer-0').count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('appfoundry.operator-token')), null);

  const currentQuestion = { id: run.questions[0].id, text: '下一轮由谁处理候补名单？' };
  run = {
    ...run,
    conversation: [{ questions: run.questions, answers: run.questions.map(({ id }) => ({ id, answer: '上轮已经确认' })) }],
    questions: [currentQuestion],
  };
  expired = false;
  await accessToken.fill(token);
  await connect.click();
  const answer = page.getByLabel(currentQuestion.text);
  await answer.waitFor();
  assert.equal(await answer.inputValue(), '');
  assert.equal(await page.locator('pre').count(), 0);
  assert.equal(await page.getByRole('heading', { name: run.title }).count(), 1);
});
