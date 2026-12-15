import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { authorReactSources } from '../lib/parallel-react.mjs';
import { openPreview, reactPage, reactStyles, readComponents } from '../lib/react-prototype.mjs';
import { paths } from '../lib/stage-files.mjs';
import { capturePrototypes } from '../lib/stage-prototype.mjs';
import { pageTrial, prepareJourneyPreview, preparePagePreview, preparePreview, previewGuide, readViews } from '../lib/task-preview.mjs';
import { replayTrial } from '../lib/web-trial-runner.mjs';
import { bindTrial } from '../lib/web-trials.mjs';
import { approvalTrial, op } from '../test-support/approval-trial.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';

const queue = `
export default function Queue({runtime}) {
  const {draft, records, setDraft, navigate} = runtime;
  return <main data-af-page="queue">
    {records.slice().reverse().map(row => <button key={row.key} onClick={() => {
      setDraft({selected: row.key}); navigate('review','/review/'+row.key);
    }}>Inspect {row.label}</button>)}
    <p role="status" aria-label="Pending">{records.filter(row => row.state === 'pending').length}</p>
    <output aria-label="Chosen">{draft.selected}</output>
  </main>;
}`;
const review = `
export default function Review({runtime}) {
  const row = runtime.records.find(item => item.key === runtime.draft.selected);
  return <main data-af-page="review">
    <h1>Photo {row.label}</h1>
    <button onClick={() => runtime.commit(row.key, row.version, 'approved')}>Approve {row.label}</button>
    <p role="status" aria-label="Result">{row.state}</p>
  </main>;
}`;

function project() {
  const data = approvalTrial();
  const { plan, proposal, catalog, task } = data;
  task.pageIds.push('review');
  catalog.pages.push({ id: 'review', platform: 'web', route: '/review/:photo' });
  proposal.steps = [
    op('click', 'button', 'Inspect B'), op('location', '', '', '/review/b', 'review'),
    op('visible', 'heading', 'Photo B', '', 'review'),
    op('click', 'button', 'Approve B', '', 'review'), op('text', 'status', 'Result', 'approved', 'review'),
    op('reload', '', '', '', 'review'), op('text', 'status', 'Result', 'approved', 'review'),
    op('back', '', '', '', 'review'), op('text', 'status', 'Chosen', 'b'), op('text', 'status', 'Pending', '1'),
  ];
  data.trial = bindTrial(proposal, plan, catalog);
  data.views = new Map([['queue', queue], ['review', review]]);
  return data;
}

test('parallel authors keep a complete approval together and receive only the assigned setup and operations',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'af-group-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, '.appfoundry'));
    const { plan, catalog, trial } = project();
    const feed = { id: 'feed', pageIds: ['feed'], roles: ['explore'], journeyIds: [] };
    plan.groups.push({ ...feed, taskIds: ['feed'] });
    plan.tasks.push({ ...feed, actor: 'client', featureIds: ['browse-feed'] });
    plan.contracts.push({ id: 'browse-feed', kind: 'search', pageId: 'feed', actor: 'client' });
    catalog.pages.push({ id: 'feed', platform: 'web', route: '/feed' });
    const steps = [op('fill', 'textbox', 'Filter', 'tulip', 'feed'), op('visible', 'heading', 'Tulip', '', 'feed')];
    const browse = bindTrial({ taskId: 'feed', setup: 'Public flower gallery', route: '/feed', record: null,
      locale: 'en', steps }, plan, catalog);
    const metadata = { sharedComponents: true, localInputs: { sources: { [paths.product]: 'Two separate tasks' } },
      pageReferences: { entries: [{ name: 'photo-list.png', attachment: 1 }] },
      pagesToPrototype: catalog.pages, webTrials: { instructions: previewGuide, trials: [trial, browse] } };
    const named = [];
    async function call(pass, { prompt, parseResponse, images }, details) {
      assert.match(prompt, /does not parse setup/);
      assert.match(prompt, /exact item labels, counts and states/);
      assert.match(prompt, /every exact accessible role, name and named ancestor/);
      if (pass === 'generation') {
        assert.match(prompt, /photo-list\.png/);
        assert.deepEqual(images, ['photo-list.png']);
        assert.match(prompt, /_components[.]jsx/);
        const connect = view => 'import {Action} from "./_components.jsx";' +
          view.replace('({runtime}) {', '(props) { const runtime = useProduct(props.locale,props);')
            .replaceAll('<button', '<Action').replaceAll('</button>', '</Action>');
        return parseResponse({ jsx0: connect(queue), jsx1: connect(review),
          components: 'export function Action(props) {return <button {...props} />}',
          jsx2: 'export default function Feed(props) {const {filter,search}=useProduct(props.locale,props);return <main data-af-page="feed"><input aria-label="Filter" onChange={e=>search(e.target.value)}/>{filter==="tulip" && <h1>Tulip</h1>}</main>}',
          css: 'main{margin:12px}', summary: 'One visual system' });
      }
      named.push(details.owner);
      assert.doesNotMatch(prompt, /photo-list\.png/);
      assert.deepEqual(images, []);
      if (details.owner === 'approve') {
        assert.match(prompt, /Two pending revisions/);
        assert.match(prompt, /\/review\/b/);
        assert.doesNotMatch(prompt, /Public flower gallery|browse-feed|tulip/);
        return parseResponse({ body0: 'return props.runtime', body1: 'return props.runtime' });
      }
      assert.match(prompt, /Public flower gallery/);
      assert.doesNotMatch(prompt, /Two pending revisions|approve-photo|Inspect B/);
      return parseResponse({ body2: 'const [filter,search] = React.useState("");return {filter,search}' });
    }
    await authorReactSources(cwd, metadata, ['photo-list.png'], call, undefined, plan);
    assert.deepEqual(named.sort(), ['approve', 'feed']);
    const views = await readViews(cwd, catalog.pages);
    const components = await readComponents(cwd);
    assert.match(components, /function Action/);
    const browser = await launchChromium();
    t.after(() => browser.close());
    for (const task of [trial, browse]) {
      const session = await openPreview(browser, { ...await preparePreview({ plan, catalog, views, trial: task, components }),
        viewport: { width: 390, height: 844 }, locale: 'en', css: '', assets: new Map() });
      try {
        await session.load();
        await replayTrial(session, task);
        session.check();
      } finally { await session.context.close(); }
    }
    plan.groups[1].pageIds.push('review');
    await assert.rejects(authorReactSources(cwd, metadata, [], assert.fail, undefined, plan), /Ambiguous/);
  });

test('a preview scopes record access and virtual imports to the actor and owning pages', async () => {
  const data = project();
  await assert.rejects(preparePreview({ ...data, trial: { ...data.trial, actor: 'viewer' } }), /Missing initial|Unauthorized/);
  const slice = { name: 'ProductSlice-review', landing: 'other', product: 'review', specifier: './ProductSlice-review.jsx',
    jsx: 'export default function Shared() { return <strong>Compare</strong> }' };
  for (const specifier of [slice.specifier, 'approved:page1', 'node:fs', 'react-dom/client']) {
    data.views.set('queue', 'import Other from "' + specifier + '"; export default Other;');
    await assert.rejects(preparePreview({ ...data, slices: [slice] }), /unsupported preview import/);
  }
  data.views.set('queue', 'import {Action} from "./_components.jsx"; export default Action;');
  await assert.rejects(preparePreview(data), /unsupported preview import/);
  for (const path of ['../secret.jsx', './review.jsx', './_components.jsx', slice.specifier, 'node:fs']) {
    const components = 'import "' + path + '";export function Action() {return <button/>}';
    await assert.rejects(preparePreview({ ...data, components, slices: [slice] }), /unsupported preview import/);
  }
});

test('an offline application carries a selected photo through detail, durable approval, reload and browser back',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const data = project();
    const preview = await preparePreview(data);
    assert.doesNotMatch(preview.bundle.toString(), /Two pending revisions|approve-photo|nextState/);
    for (const width of [390, 1440]) {
      const session = await openPreview(browser, {
        ...preview, viewport: { width, height: 844 }, css: 'main { margin: 2rem }', assets: new Map(), locale: 'en',
      });
      try {
        await session.load();
        assert.equal(await session.page.locator('html').getAttribute('lang'), 'en');
        assert.equal(await session.page.evaluate(async () => {
          try { await fetch('https://remote.invalid/x'); return 'unexpected'; } catch { return 'blocked'; }
        }), 'blocked');
        const captures = [];
        await replayTrial(session, data.trial, async (page, index) =>
          captures.push([new URL(page.url()).pathname, index]));
        assert.deepEqual(captures, [['/queue',0],['/review/b',5],['/queue',10]]);
        assert.deepEqual(session.writes, ['b']);
        assert.deepEqual(session.readRecords().map(r => r.version), [1, 2]);
        session.check();
      } finally { await session.context.close(); }
    }
  });

const bilingualReview = review.replace('Review({runtime})', 'Review({runtime,locale,setLocale})')
  .replace('<h1>Photo', '<nav data-locale-switcher=""><button onClick={()=>setLocale("zh-CN")}>中文</button>' +
    '<button onClick={()=>setLocale("en")}>English</button></nav><h1>{locale==="en"?"Photo":"照片"}');

test('captures reach B through the queue and stop before approval even after switching languages',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const data = project();
    const { plan, catalog, trial } = data;
    const [queuePage, detail] = catalog.pages;
    const unrouted = { ...trial, steps: [trial.steps[0]] };
    assert.equal(pageTrial(plan, [unrouted, trial], detail.id), trial);
    assert.equal(pageTrial(plan, [unrouted, trial], queuePage.id), unrouted);
    data.views.set('review', bilingualReview);
    const resources = await preparePagePreview(data, detail);
    assert.doesNotMatch(resources.bundle.toString(), /Two pending revisions|Inspect B|\/review\/b/);
    for (const locale of ['zh', 'en']) {
      const session = await openPreview(browser, { ...resources, locale, assets: new Map(), css: '',
        viewport: { width: 390, height: 844 } });
      try {
        await session.load();
        assert.equal(new URL(session.page.url()).pathname, '/review/b');
        assert.equal(await session.page.locator('h1').innerText(), locale === 'en' ? 'Photo B' : '照片 B');
        assert.deepEqual(session.writes, []);
        session.check();
      } finally { await session.context.close(); }
    }
    const path = { id: 'owned', actor: trial.actor, flowIds: [trial.id], steps: [{ target: { pageId: 'queue' } }] };
    const signed = await prepareJourneyPreview(data, [{ ...trial, actor: 'viewer' }, trial], path);
    assert.equal(signed.app.actor, trial.actor);
    assert.equal(signed.app.enter, undefined);
    await assert.rejects(prepareJourneyPreview(data, [trial], { ...path, actor: 'viewer' }), /Missing preview/);
  });

test('normal and reduced prototype captures repeat a preceding write in separate sessions on both widths',
  { skip: chromiumUnavailable }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'af-routed-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, paths.prototype), { recursive: true });
    const { catalog, plan, proposal } = project();
    const [start, detail] = catalog.pages;
    start.regions = [];
    Object.assign(detail, { title: 'Decision', surface: 'product', regions: [{ id: 'approved-b', shows: ['decision'] }] });
    proposal.steps = [op('click', 'button', 'Approve B'), op('location', '', '', '/review/b', 'review'),
      op('visible', 'heading', 'Photo B', '', 'review')];
    const trial = bindTrial(proposal, plan, catalog);
    const approve = queue.replace('Inspect', 'Approve').replace('onClick={() => {',
      'onClick={async () => { if (draft.selected || await runtime.commit(row.key, 1, "approved") !== 200) return;');
    const receipt = bilingualReview.replace('<h1>', '<h1 data-af-region={row.state+"-"+row.key}>');
    for (const [file, content] of [[paths.tokens, '{"color":{},"typography":{"sizes":{}}}'],
      [reactStyles, 'main{padding:12px}'], [reactPage('queue'), approve], [reactPage('review'), receipt]]) {
      await writeFile(join(cwd, file), content);
    }
    const run = { id: 'routed', mode: 'new', platforms: ['web'], protocolVersion: 33 };
    const { diagnostics, firstViews } = await capturePrototypes({ cwd, catalog, run, webTasks: plan, webTrials: { trials: [trial] } });
    const shots = diagnostics.filter(d => d.pageId === 'review');
    assert.deepEqual(shots.map(d => d.viewport + '/' + d.locale), ['desktop/zh', 'narrow/zh', 'desktop/en', 'narrow/en']);
    for (const shot of shots) {
      assert.deepEqual(shot.regionReview.missing, []);
      assert.ok(firstViews.get(shot.path).length > 1000);
    }
  });

test('a stale version cannot overwrite a newer decision even when a second control is clicked',
  { skip: chromiumUnavailable }, async t => {
    const browser = await launchChromium();
    t.after(() => browser.close());
    const data = project();
    data.views.set('queue', `
      import {useState} from 'react';
      export default function Conflict({runtime}) {
        const [code, setCode] = useState(0);
        return <main><button onClick={async () => setCode(await runtime.commit('b',1,'approved'))}>Approve B</button>
          <output>{code}</output></main>;
      }`);
    const session = await openPreview(browser, { ...await preparePreview(data), css: '', assets: new Map(), locale: 'en',
      viewport: { width: 390, height: 844 } });
    try {
      await session.load();
      for (const status of ['200','409']) {
        await session.page.getByRole('button', { name: 'Approve B' }).click();
        await session.page.getByText(status, { exact: true }).waitFor({ timeout: 2500 });
      }
      assert.deepEqual(session.writes, ['b']);
      session.check();
    } finally { await session.context.close(); }
  });
