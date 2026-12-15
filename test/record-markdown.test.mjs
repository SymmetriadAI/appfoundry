import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { savedEventsSpec } from '../examples/industry/saved-events.mjs';
import { withDraftPreflight } from '../lib/draft-preflight.mjs';
import { createController } from '../lib/engine.mjs';
import { prepareWebBrief } from '../lib/web-mapping.mjs';
import { recordRun as run } from '../test-support/record-project.mjs';

const assess = request => createController().assess_requirements(request);
const map = (request, options) => prepareWebBrief(request.brief, request.productMarkdown, run, options);
const pages = brief => brief.flows[0].features.map(f => f.page);

test('compile linked Markdown into a separate path and keep same-name policy reviewable', async () => {
  const partial = await assess(savedEventsSpec('partial'));
  assert.equal(partial.readyForReview, false);
  assert.deepEqual(partial.questions.map(q => q.key), ['web-record-collision']);
  const request = savedEventsSpec();
  const original = structuredClone(request);
  const review = await assess(request);
  assert.deepEqual(request, original);
  assert.equal(review.readyForReview, true);
  assert.deepEqual(review.questions, []);
  const [save, path] = pages(review.preparedBrief)[0].journeys;
  assert.deepEqual(save, pages(original.brief)[0].journeys[0]);
  assert.deepEqual(review.webMapping.derived, [
    { feature: 'reading', source: 'prd-1', journey: path.id, action: 'openRecord' },
  ]);
  assert.deepEqual(path.records, [{ id: 'saved', role: 'link',
    name: [{ capture: 'field-1' }, ' ', { capture: 'field-2', format: 'long' }] }]);
  assert.deepEqual(path.steps.map(s => s.action),
    ['fill', 'selectDate', 'capture', 'capture', 'click', 'observe', 'records', 'openRecord', 'assert', 'assert']);
  assert.deepEqual(path.steps.slice(-2).map(s => [s.feature, s.control, s.read, s.expect.sameAs]),
    [['detail', 'title', 'text', 'field-1'], ['detail', 'day', 'date', 'field-2']]);
  assert.equal(review.webCoverage.inJourneys, 6);
  assert.ok(!JSON.stringify(review.webMapping).includes('Letters'));
  const again = await assess({ ...request, brief: review.preparedBrief });
  assert.deepEqual(again.preparedBrief, review.preparedBrief);
  assert.deepEqual(again.webMapping.derived, []);
  assert.equal(again.digest, review.digest);
  const audit = map(request, { auditRecords: true });
  assert.deepEqual(audit.preparedBrief, original.brief);
  assert.equal(audit.webMapping.recordReview[0].source, 'prd-1');
  const old = prepareWebBrief(request.brief, request.productMarkdown, { ...run, protocolVersion: 31 });
  assert.ok(!old.webMapping.derived.length && !old.webMapping.recordReview);
  const unchanged = prepareWebBrief({ ...review.preparedBrief, changedFlowIds: [] }, 'Next.',
    { ...run, mode: 'incremental' });
  assert.deepEqual(unchanged.preparedBrief.flows, review.preparedBrief.flows);
});

test('Chinese clauses map translated names, literals, primary controls and field comparisons in either feature order', async () => {
  const request = savedEventsSpec();
  const flow = request.brief.flows[0];
  const [reading, detail] = pages(request.brief);
  request.productMarkdown = request.productMarkdown.replace(/^[^\n]+/,
    '点击“保存”新增按钮“活动 {标题} · {日期|short}”到“已保存活动”，打开后在“活动详情”恢复这些字段。');
  for (const page of [reading, detail]) {
    for (const c of page.controls) c.names = { 'zh-CN': { title: '标题', day: '日期', save: '保存', saved: '已保存活动' }[c.key] };
  }
  reading.journeys[0].locale = 'zh-CN';
  reading.entry = reading.controls.shift();
  delete reading.entry.key;
  delete reading.journeys[0].steps[0].control;
  detail.entry = { ...detail.controls.shift(), role: 'textbox' };
  delete detail.entry.key;
  flow.features[1].title = '活动详情';
  flow.features.reverse();
  const result = await assess(request);
  assert.equal(result.readyForReview, true);
  const [, path] = pages(result.preparedBrief)[1].journeys;
  assert.deepEqual(path.records[0], { id: 'saved', role: 'button',
    name: ['活动 ', { capture: 'field-1' }, ' · ', { capture: 'field-2', format: 'short' }] });
  assert.deepEqual(path.steps.at(-2), { feature: 'detail', action: 'assert',
    source: 'prd-1', read: 'value', expect: { sameAs: 'field-1' } });
});

test('a missing binding asks one question and keeps uncovered critical controls visible until resolved', async () => {
  const request = savedEventsSpec();
  const [, detail] = pages(request.brief);
  detail.controls[0].name = 'Event title';
  const review = await assess(request);
  assert.equal(review.readyForReview, false);
  assert.deepEqual(review.questions.map(q => q.key), ['web-record-recall']);
  assert.equal(review.webCoverage.unvisited.length, 2);
  assert.deepEqual(review.webMapping.derived, []);
  const { decisions } = review.preparedBrief.flows[0].features[0];
  delete decisions['web-record-recall'];
  await assert.rejects(assess({ ...request, brief: review.preparedBrief, deriveWeb: false }), /Critical controls missing/);
});

test('never guess a date, another account, an example, a template field or one of two scopes', () => {
  for (const change of [
    (r, p, d) => { d.controls[1].role = 'textbox'; },
    (r, p, d) => { d.controls[0].state = 'other'; },
    (r, p, d) => { d.controls.push({ ...d.controls[0], key: 'alt', within: { role: 'region', name: 'Other' } }); },
    (r, p, d) => { d.route = p.route; },
    (r, p) => { p.journeys.push({ ...p.journeys[0], id: 'other' }); },
    (r, p) => { p.journeys[0].preview = true; },
    (r, p) => { p.journeys[0].steps.shift(); },
    (r, p) => { p.journeys[0].steps[2].control = 'day'; },
    r => { r.brief.assurance.links.find(l => l.source === 'prd-1').targets = ['reading']; },
    r => { r.productMarkdown = r.productMarkdown.replace('{Title}', '{Title} {Title}'); },
    r => { r.productMarkdown = r.productMarkdown.replace('{Title}', '{Title|iso}'); },
    r => { r.productMarkdown = r.productMarkdown.replace('long', 'year'); },
    r => { r.productMarkdown = r.productMarkdown.replace('{Title}', '<b>{Title}</b>'); },
    r => { r.productMarkdown = r.productMarkdown.replace('{Title}', '{Password}'); },
  ]) {
    const req = savedEventsSpec();
    change(req, ...pages(req.brief));
    const { webMapping } = map(req);
    assert.deepEqual(webMapping.derived, [], String(change));
    assert.equal(webMapping.recordReview[0].key, 'web-record-recall');
  }
  for (const id of ['reading', 'detail']) {
    assert.deepEqual(map(savedEventsSpec(), { ambiguousFeatures: new Set([id]) }).webMapping.derived, []);
  }
});

test('approval independently checks templates, setup and generated paths even with derivation disabled', async () => {
  const request = savedEventsSpec();
  const { preparedBrief } = await assess(request);
  for (const edit of [
    r => { r.productMarkdown = r.productMarkdown.replace('Day|long', 'Day|short'); },
    r => { r.productMarkdown = r.productMarkdown.replace(/^[^\n]+/, 'Open the selected event.'); },
    (r, p) => { p.journeys[0].steps[0].value = 'Another'; },
    (r, p) => { p.journeys[1].id = 'renamed'; },
    (r, p) => { p.journeys[1].records[0].role = 'button'; },
    (r, p) => { p.journeys[1].steps.at(-4).match = 'ordered'; },
    (r, p, d) => { p.journeys.pop(); for (const c of d.controls) delete c.critical; },
  ]) {
    const changed = { ...request, brief: structuredClone(preparedBrief), deriveWeb: false };
    edit(changed, ...pages(changed.brief));
    await assert.rejects(assess(changed), /review the saved record path/, String(edit));
  }
});

test('the isolated draft checker produces the same record plan without changing draft files', async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'af-recall-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { brief, productMarkdown, idea } = savedEventsSpec();
  const check = (...args) => JSON.parse(execFileSync(process.execPath, ['.appfoundry/check-draft.mjs', ...args], { cwd }));
  await withDraftPreflight(cwd, { ...run, idea }, undefined, async () => {
    await writeFile(join(cwd, '.appfoundry/PRODUCT.md'), productMarkdown);
    await writeFile(join(cwd, '.appfoundry/brief.json'), JSON.stringify(brief));
    assert.deepEqual(check('--web-mapping'), map({ brief, productMarkdown }));
    assert.deepEqual(check().webCoverage, (await assess(savedEventsSpec())).webCoverage);
    assert.equal(await readFile(join(cwd, '.appfoundry/PRODUCT.md'), 'utf8'), productMarkdown);
    assert.deepEqual(JSON.parse(await readFile(join(cwd, '.appfoundry/brief.json'), 'utf8')), brief);
  });
});

test('a coexistence clause combines exactly two reviewed saves and opens the earlier record', async () => {
  const request = savedEventsSpec('pair');
  const review = await assess(request);
  assert.equal(review.readyForReview, true);
  const { journeys } = pages(review.preparedBrief)[0];
  assert.deepEqual(journeys.slice(0, 2), pages(request.brief)[0].journeys);
  const [,, path] = journeys;
  assert.deepEqual(path.steps[13], { feature: 'reading', control: 'saved', action: 'records',
    source: 'prd-5', match: 'contains', items: ['saved', 'second'], differBy: ['field-2', 'other-field-2'] });
  assert.equal(path.steps[14].record, 'saved');
  assert.deepEqual(path.steps.slice(15).map(s => s.expect.sameAs), ['field-1', 'field-2']);
  assert.deepEqual(review.rows[0].ruleCoverage.linked['decision:web-record-collision'], ['web:' + path.id + ':14']);
  const next = await assess({ ...request, brief: review.preparedBrief });
  assert.equal(next.digest, review.digest);
  const changed = structuredClone(review.preparedBrief);
  delete pages(changed)[0].journeys[2].steps[13].differBy;
  await assert.rejects(assess({ ...request, brief: changed, deriveWeb: false }), /review the saved record path|web-record-collision/);
});

test('coexistence cannot be inferred by cloning a save, varying multiple inputs or substituting a control', async () => {
  for (const edit of [
    ([, b]) => { b.steps[0].value = 'Other'; },
    ([, b]) => { b.steps[1].date.timeZone = 'Asia/Shanghai'; },
    ([, b]) => { b.steps[1].date.daysFromToday = 1; },
    ([, b]) => { b.steps.reverse(); },
    paths => { paths.pop(); },
    paths => { paths.push({ ...paths[1], id: 'third' }); },
    (_, r) => { r.productMarkdown = r.productMarkdown.replace('only in "Day"', 'only in "Other"'); },
  ]) {
    const req = savedEventsSpec('pair');
    edit(pages(req.brief)[0].journeys, req);
    const result = map(req);
    assert.deepEqual(result.webMapping.derived, [], String(edit));
    assert.equal(result.webMapping.recordReview[0].source, 'prd-5');
  }
  const req = savedEventsSpec('pair');
  pages(req.brief)[0].journeys.pop();
  const missing = await assess(req);
  assert.equal(missing.readyForReview, false);
  assert.match(missing.questions[0].text, /只差一项/);
  const textKey = savedEventsSpec('pair');
  textKey.productMarkdown = textKey.productMarkdown.replace('only in "Day"', 'only in "Title"');
  const [, other] = pages(textKey.brief)[0].journeys;
  other.steps[1].date.daysFromToday = 1;
  other.steps[0].value = 'New event';
  const generated = pages(map(textKey).preparedBrief)[0].journeys[2];
  assert.deepEqual(generated.steps[13].differBy, ['field-1', 'other-field-1']);
});

test('keep the accessible action name separate from its mandatory, independently compared date description', async () => {
  const request = savedEventsSpec('pair');
  request.productMarkdown = request.productMarkdown.replace('"{Title} {Day|long}"', '"{Title}" described by "{Day|long}"');
  const result = await assess(request);
  const path = pages(result.preparedBrief)[0].journeys.at(-1);
  assert.deepEqual(path.records[0].name, [{ capture: 'field-1' }]);
  assert.deepEqual(path.records.map(r => r.dateDescription), [
    { capture: 'field-2', format: 'long' }, { capture: 'other-field-2', format: 'long' },
  ]);
  assert.deepEqual(result.webCoverage.journeys.at(-1).collections[1].items[0], {
    id: 'saved', fields: ['field-1', 'field-2'], dateDescription: 'field-2',
  });
  const changed = { ...request, brief: structuredClone(result.preparedBrief), deriveWeb: false };
  const records = pages(changed.brief)[0].journeys.at(-1).records;
  records[0].name.push(' ', records[0].dateDescription);
  delete records[0].dateDescription;
  await assert.rejects(assess(changed), /same presentation/);
  for (const text of ['{Day}', '{Title|iso}', '{Day|year}', 'tomorrow']) {
    const invalid = { ...request, productMarkdown: request.productMarkdown.replace('{Day|long}', text) };
    assert.deepEqual(map(invalid).webMapping.derived, []);
  }
});
