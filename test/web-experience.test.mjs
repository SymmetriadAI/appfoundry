import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../lib/browser-host.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { preparePlan } from '../test-support/plan-fixture.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { runChecks } from '../lib/stage-checks.mjs';
import { validateScreens } from '../lib/stage-validation.mjs';
import { interactionChecks, readInteractionEvidence } from '../lib/interaction-evidence.mjs';
import { prepareStageContext } from '../lib/stage-context.mjs';
import { experienceGuide, experienceIntent, planInteractions, regionCandidates, validateExperience } from '../lib/web-experience.mjs';

const run = { id: 'ux-test', mode: 'new', platforms: ['web'], protocolVersion: 13 };
const brief = {
  version: 1, audiences: [{ id: 'dev', name: '开发者', needs: ['看项目进度、历史记录'] }],
  flows: [{ id: 'compare', platform: 'web', audienceId: 'dev', trigger: '查看生成记录',
    steps: ['切换项目比较进度', '回到上一个项目的历史记录'], success: '定位阻塞原因', edgeCases: ['旧响应迟到'] }],
};
const region = { id: 'main', question: '哪项依赖阻塞了联调？', shows: ['edges', 'status'] };
const transition = { id: 'switch-project', kind: 'object', trigger: '切换项目', region: 'main', preserve: [],
  pattern: 'fade', interrupt: '立即切到最后选择的项目', reduced: '立即替换内容' };
const base = { id: 'progress', title: '进度', surface: 'product', platform: 'web', route: '/', flowIds: ['compare'],
  primaryAction: '切换项目', states: ['default'], workspace: 'main', regions: [region], transitions: [transition] };
const view = { ...transition, id: 'inspect-history', kind: 'view', trigger: '打开历史', to: 'history' };
const history = { ...base, id: 'history', title: '历史', route: '/history',
  transitions: [{ ...view, id: 'back-progress', to: 'progress' }] };
const catalog = { version: 1, pages: [{ ...base, transitions: [transition, view] }, history] };
const ui = { platform: 'web', kind: 'ui', flowIds: ['compare'], steps: ['切换项目'], id: 'compare-progress' };

async function project(t, product = '项目工作台') {
  const cwd = await mkdtemp(join(tmpdir(), 'af-interaction-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, '.appfoundry');
  await mkdir(dir);
  await writeFile(join(dir, 'PRODUCT.md'), product);
  await writeFile(join(dir, 'brief.json'), JSON.stringify(brief));
  await writeFile(join(dir, 'pages.json'), JSON.stringify(catalog));
  return { dir, cwd };
}

test('stage instructions follow the current brief and apply shared design rules once', async t => {
  const { cwd, dir } = await project(t);
  const context = { cwd, run, stage: 'design' };
  const initial = (await prepareStageContext(context)).metadata.experience;
  assert.equal(initial.rules.filter(rule => rule === experienceGuide.design).length, 1);
  assert.ok(initial.rules.includes(experienceGuide.navigation));
  assert.ok(!initial.rules.includes(experienceGuide.evidence));
  for (const stage of ['frontend', 'integration', 'debug']) {
    const { metadata } = await prepareStageContext({ ...context, stage });
    const guidance = metadata.experience.rules.join(' ');
    assert.match(guidance, /immediate move to another control before the next frame/);
    assert.match(guidance, /observe loaded records before counting/);
  }
  await writeFile(join(dir, 'brief.json'), JSON.stringify({ ...brief, flows: [{ ...brief.flows[0], trigger: 'Top navigation only' }] }));
  const revised = (await prepareStageContext(context)).metadata.experience;
  assert.equal(revised.intent.nav, 'off');
  assert.ok(!revised.rules.includes(experienceGuide.navigation));
});

const searchPlan = (trigger, pattern = 'none') => planInteractions(run, brief, '', {
  pages: [{ ...base, workspace: undefined, transitions: [{ ...transition, id: 'primary', kind: 'local', trigger, pattern }] }],
}, { cases: [ui] });

test('the approved page transition determines whether the interaction needs motion', () => {
  assert.equal(searchPlan('Query trains')[0].animated, false);
  assert.equal(searchPlan('Query trains', 'fade')[0].animated, true);
});

test('a persistent header cannot start an interaction early or in the wrong region',
  { skip: chromiumUnavailable, timeout: 20000 }, async t => {
    const { dir } = await project(t);
    const helper = join(dir, 'motion-audit.mjs');
    await copyFile(new URL('../lib/motion-audit.mjs', import.meta.url), helper);
    await writeFile(join(dir, 'acceptance.json'), JSON.stringify({ interactions: searchPlan('Query trains') }));
    const { recordInteraction } = await import(pathToFileURL(helper));
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('http://trains.test/**', route => route.fulfill({
      contentType: 'text/html', body: '<header>Travel</header><main hidden data-af-region="main"><button>Search</button></main>',
    }));
    const load = async move => {
      await page.goto('http://trains.test/');
      await page.evaluate(move => {
        const main = document.querySelector('main');
        main.onclick = () => { main.textContent = 'Results'; };
        setTimeout(() => {
          if (move) history.pushState({}, '', '/different');
          main.hidden = false;
        }, 150);
      }, move);
    };
    let inputs = 0;
    const measure = () => recordInteraction(page, 'primary', async () => {
      inputs++;
      assert.ok(await page.getByRole('button').isVisible());
      await page.getByRole('button').click();
    });
    await load(false);
    assert.equal((await measure()).trace.changed, true);
    await load(true);
    await assert.rejects(measure(), /Wrong starting route/);
    await page.goto('http://trains.test/');
    await page.evaluate(() => {
      const main = document.querySelector('main');
      main.hidden = false;
      main.after(main.cloneNode(true));
    });
    await assert.rejects(measure(), /one visible changing region/);
    assert.equal(inputs, 1);
  });

test('an instant local result still needs real input, a visible change and both motion modes',
  { skip: chromiumUnavailable, timeout: 30000 }, async t => {
    const { cwd, dir } = await project(t);
    const helper = join(dir, 'motion-audit.mjs');
    await copyFile(new URL('../lib/motion-audit.mjs', import.meta.url), helper);
    const interactions = searchPlan('Query trains');
    await writeFile(join(dir, 'acceptance.json'), JSON.stringify({ interactions }));
    const { recordInteraction, recordMotion } = await import(pathToFileURL(helper));
    const check = { kind: 'web-e2e', flowIds: ui.flowIds, caseIds: [ui.id] };
    const entries = interactionChecks(interactions, [check]).get(check);
    assert.deepEqual(entries.map(e => e.mode), ['normal', 'reduced']);
    const browser = await launchChromium({ headless: true });
    t.after(() => browser.close());
    for (const entry of entries) {
      const page = await browser.newPage({ reducedMotion: entry.mode === 'normal' ? 'no-preference' : 'reduce' });
      await page.route('http://trains.test/', route => route.fulfill({ contentType: 'text/html', body: `<main data-af-region="main">
        <button onclick="document.querySelector('output').textContent='G1001'">Search</button><output>Ready</output></main>` }));
      await page.goto('http://trains.test/');
      const measure = () => recordInteraction(page, 'primary', async () => {
        await page.getByRole('button').press('Enter');
        assert.equal(await page.locator('output').textContent(), 'G1001');
      });
      const motion = await recordMotion(page, measure);
      assert.equal(motion.reducedMotion, entry.mode === 'reduced');
      assert.equal(motion.errors, 0);
      const { trace } = await readInteractionEvidence(cwd, entry);
      assert.equal(trace.changed, true);
      assert.deepEqual(trace.frames, []);
      if (entry.mode === 'normal') {
        await assert.rejects(readInteractionEvidence(cwd, { ...entry, step: { ...entry.step, animated: true } }), /progression/);
      }
      await measure();
      await assert.rejects(readInteractionEvidence(cwd, entry), /content/);
      await page.close();
    }
  });

test('v13 scopes the sidebar by task, supports opt-outs, and reviews facts without blocking alternatives', () => {
  const intent = idea => experienceIntent({ ...run, idea }, {});
  assert.equal(intent('ToB 运营图表和一次性申请表').nav, 'auto');
  assert.equal(intent('工作台品牌的一次性报名表').nav, 'auto');
  assert.equal(intent('反复切换项目，需要保留上下文').nav, 'required');
  assert.equal(intent('工作台，比较历史记录，不要侧边栏').nav, 'off');
  assert.equal(intent('工作台详情，减弱动态时不要动效').staticOnly, false);
  assert.equal(intent('完全静态，不要动画').staticOnly, true);
  assert.deepEqual(regionCandidates([region, { ...region, id: 'list', shows: ['status', 'edges'] },
    { ...region, id: 'finder', actions: ['search'] }]), [['main', 'list']]);
  assert.doesNotThrow(() => validateExperience({ pages: [{ ...base, workspace: undefined, primaryAction: null,
    transitions: [{ pattern: 'none', reason: '只读凭证，没有操作' }] }] }, run, { flows: [] }));
});

test('screen repairs identify the exact transition and the violated constraint', () => {
  const validate = fields => validateExperience({ pages: [{ ...base, workspace: undefined,
    transitions: [{ ...transition, kind: 'local', ...fields }] }] }, run, { flows: [] });
  assert.doesNotThrow(() => validate({}));
  assert.throws(() => validate({ kind: 'object' }), /progress transition switch-project.*without a workspace.*local/);
  assert.throws(() => validate({ preserve: ['main'] }), /switch-project.*preserve.*excluding main/);
  assert.throws(() => validate({ reduced: '' }), /switch-project.*description for reduced/);
  assert.throws(() => validate({ id: 'invalid id' }), /unique slug id/);
  assert.throws(() => validate({ region: 'wrong' }), /region from this page/);
});

test('approved pages validate the same affected regions, destinations and case bindings', async t => {
  const { cwd } = await project(t);
  {
    const scoped = run;
    const parsed = await validateScreens(cwd, scoped);
    const steps = planInteractions(scoped, brief, '', parsed, { cases: [{ ...ui, id: 'brand-logo-web' }, ui] });
    assert.deepEqual(steps.map(s => s.id), ['switch-project', 'inspect-history', 'back-progress']);
    assert.equal(steps[1].destination, '/history');
    assert.equal(steps[1].caseId, ui.id);
    assert.throws(() => planInteractions(scoped, brief, '', parsed, { cases: [] }), /UI acceptance/);
    assert.throws(() => validateExperience({ pages: [{ ...base, transitions: [] }] }, scoped, brief), /representative/);
    assert.throws(() => validateExperience({ pages: [{ ...base, workspace: undefined }] }, scoped, brief), /workspace/);
    assert.throws(() => validateExperience({ pages: [catalog.pages[0], { ...history, workspace: 'other' }] }, scoped, brief), /destination/);
    assert.throws(() => validateExperience({ pages: [{ ...base, transitions: [{ ...transition, pattern: 'none', reason: '快' }] }] },
      scoped, brief), /animate/);
    assert.doesNotThrow(() => validateExperience({ pages: [{ ...base, transitions: [{ ...transition, pattern: 'none', reason: '用户明确要求' }] }] },
      scoped, brief, '不要动效'));
  }
  const retained = { ...history, regions: undefined, transitions: undefined };
  const incremental = { version: 1, pages: [base, retained], changedPageIds: ['progress'] };
  validateExperience(incremental, { ...run, mode: 'incremental' }, brief);
  assert.equal(planInteractions({ ...run, mode: 'incremental' }, brief, '', incremental, { cases: [ui] }).length, 1);
  assert.deepEqual(planInteractions({ ...run, protocolVersion: 12 }, brief, '', catalog, {}), []);
  assert.deepEqual(planInteractions(run, brief, '', { pages: [{ ...base, surface: 'landing' }] }, {}), []);
});

test('page-scoped UI cases survive reordering and reject ambiguous flows before freeze', async t => {
  const current = { ...run, protocolVersion: 27 };
  const list = { ...ui, pageIds: [base.id] };
  const log = { ...ui, id: 'compare-history', pageIds: [history.id] };
  const change = { ...list, id: 'change-project', transitionIds: [transition.id] };
  const plan = (cases, model = catalog, settings = current) =>
    planInteractions(settings, brief, '', model, { cases }).map(s => [s.pageId, s.id, s.caseId]);
  const expected = [
    [base.id, transition.id, change.id], [base.id, view.id, list.id], [history.id, 'back-progress', log.id],
  ];
  assert.deepEqual(plan([log, list, change]), expected);
  assert.deepEqual(plan([change, log, list, { ...log, id: 'web-i18n-product' }]), expected);
  assert.deepEqual(plan([ui], { pages: [base] }), [[base.id, transition.id, ui.id]]);
  assert.deepEqual(plan([log, list], catalog, { ...run, protocolVersion: 26 }).map(row => row[2]), [log.id, log.id, log.id]);
  assert.throws(() => plan([ui]), /progress transition.*pageIds/);
  assert.throws(() => plan([log]), /progress transition/);
  assert.throws(() => plan([log, list, { ...list, id: 'second' }]), /transitionIds/);
  assert.throws(() => plan([log, list, change, { ...change, id: 'copy' }]), /transitionIds/);
  for (const pageIds of [[], 'progress', [base.id, base.id], ['unknown']]) {
    assert.throws(() => plan([log, { ...list, pageIds }]), /pageIds must/);
  }
  assert.throws(() => plan([list, { ...change, flowIds: ['other'] }]), /pageIds must/);
  assert.throws(() => plan([log, list, { ...change, transitionIds: ['back-progress'] }]), /transitionIds must/);
  assert.throws(() => plan([log, list, { ...ui, transitionIds: [transition.id] }]), /transitionIds must/);
  const { cwd } = await project(t);
  const { metadata } = await prepareStageContext({ cwd, run: current, stage: 'contracts' });
  assert.match(metadata.experience.rules.join(' '), /source pageIds.*transitionIds/);
  assert.match(metadata.experience.rules.join(' '), /share exactly one flow/);
});

test('a shared screen binds each interaction to its intended flows independently of array order', () => {
  const current = { ...run, protocolVersion: 27 };
  const flowIds = ['compare', 'edit'];
  const page = { ...base, flowIds };
  const both = { ...ui, pageIds: [base.id], flowIds };
  const compare = { ...both, id: 'compare-only', flowIds: ['compare'] };
  const edit = { ...both, id: 'edit-only', flowIds: ['edit'] };
  const model = ids => ({ pages: [{ ...page, transitions: [{ ...transition, flowIds: ids }] }] });
  const plan = (ids, cases = [both], settings = current) =>
    planInteractions(settings, brief, '', model(ids), { cases });
  for (const ids of [null, [], 'edit', ['missing'], ['edit', 'edit']]) {
    assert.throws(() => validateExperience(model(ids), current, brief), /distinct flowIds/);
    assert.throws(() => plan(ids), /distinct flowIds/);
  }
  assert.throws(() => plan(), /switch-project.*shares several flows.*flowIds/);
  assert.deepEqual(plan(undefined, [edit])[0].flowIds, ['edit']);
  const [bound] = plan(['edit'], [compare, edit]);
  assert.equal(bound.caseId, edit.id);
  assert.deepEqual(bound.flowIds, ['edit']);
  assert.throws(() => plan(['edit'], [both, { ...compare, transitionIds: [transition.id] }]), /conflicts/);
  assert.throws(() => plan(flowIds, [edit, compare]), /needs one UI case/);
  const shared = plan(flowIds.toReversed());
  assert.deepEqual(shared[0].flowIds, flowIds);
  assert.deepEqual(shared, plan(flowIds, [{ ...both, flowIds: flowIds.toReversed() }]));
  const check = { kind: 'web-e2e', caseIds: [both.id], flowIds };
  const partial = { ...check, flowIds: ['compare'] };
  assert.throws(() => interactionChecks(shared, [partial]), /Missing Web E2E/);
  assert.throws(() => interactionChecks([{ ...shared[0], flowIds: [] }], [check]), /Invalid interaction flows/);
  assert.deepEqual([...interactionChecks(shared, [check, partial]).keys()], [check]);
  const [legacy] = plan(undefined, [both], { ...run, protocolVersion: 26 });
  assert.equal(legacy.flowId, 'compare');
  assert.equal(legacy.flowIds, undefined);
  assert.ok(interactionChecks([legacy], [partial]).has(partial));
});

async function approvedPlan(t, version = 13) {
  const { dir, cwd } = await project(t);
  const currentRun = { ...run, protocolVersion: version };
  const planDigest = await preparePlan(cwd, currentRun, { page: { ...base, id: 'main', transitions: [{ ...transition, id: 'primary' }] } });
  const approved = { ...currentRun, planDigest };
  await verifyFreeze(cwd, approved);
  const acceptance = JSON.parse(await readFile(join(dir, 'acceptance.json'), 'utf8'));
  const helper = join(dir, 'motion-audit.mjs');
  return { dir, cwd, approved, helper, acceptance };
}

test('approved product binds the worker probe to a single covering check and preserves v12 plans', async t => {
  const { cwd, approved, acceptance, helper } = await approvedPlan(t);
  const check = { kind: 'web-e2e', flowIds: ['compare'], caseIds: ['ui-review'] };
  assert.equal(acceptance.interactions[0].workspace, 'main');
  assert.throws(() => interactionChecks(acceptance.interactions, [{ ...check, flowIds: [] }]), /Missing/);
  const plan = interactionChecks(acceptance.interactions, [{ ...check }, check]);
  assert.equal(plan.size, 1);
  assert.equal(plan.get(check).length, 4);
  await assert.rejects(readInteractionEvidence(cwd, plan.get(check)[0]), /ENOENT|missing/i);
  await writeFile(helper, 'export const modified = true;');
  await assert.rejects(verifyFreeze(cwd, approved), /motion-audit/);
  const old = await approvedPlan(t, 12);
  assert.equal(old.acceptance.interactions, undefined);
  assert.equal(old.acceptance.motionEvidence, undefined);
});

const workspace = `<!doctype html><meta charset="utf-8">
<style>
body{margin:0;font:16px system-ui}
aside{position:fixed;left:0;top:0;bottom:0;z-index:1;width:220px;background:white}
aside[data-af-nav=collapsed]{width:60px}
aside[data-af-nav=closed]{display:none}
aside[data-af-nav=expanded]~main{margin-left:220px}
aside:is([data-af-nav=collapsed],[data-af-nav=peek])~main{margin-left:60px}
button{display:block;padding:10px}
[aria-current=true]{background:navy;color:white}
main{padding:28px}
@keyframes spin{to{transform:rotate(360deg)}}
#loader{display:inline-block;animation:spin 1s linear infinite}
</style>
<button id="drawer" aria-label="菜单" data-af-sidebar-toggle="main">菜单</button>
<aside data-af-sidebar="main">
<button id="pin" data-af-sidebar-toggle="main">固定</button>
<button data-af-object="a" aria-current="true">A</button>
<button data-af-object="b">B</button>
</aside>
<main data-af-region="main" data-af-object="a">
<button id="historyView">历史记录</button>
<h1>项目 A</h1><div data-af-region="graph">联调依赖前端和后端两个任务</div>
<details><summary>详细</summary><div data-af-region="copy">联调依赖前端和后端两个任务</div></details>
<span id="loader">↻</span></main>
<script>
const bar=document.querySelector('aside'), main=document.querySelector('main');
const small=innerWidth<600, set=s=>bar.dataset.afNav=s, state=()=>bar.dataset.afNav;
drawer.hidden=!small; if(!small)drawer.style.display="none";
set(small?'closed':localStorage.getItem('pref')||'expanded');
pin.onclick=()=>{set(state()==='expanded'?'collapsed':'expanded');localStorage.setItem('pref',state())};
drawer.onclick=()=>{set('open');pin.focus()};
bar.onmouseenter=()=>{if(state()==='collapsed')set('peek')};
bar.onmouseleave=()=>{if(state()==='peek')set('collapsed')};
window.onkeydown=e=>{if(e.key==='Escape'){if(small){set('closed');drawer.focus()}else set('collapsed')}};
const flags=new URLSearchParams(location.search);
let turns=0;
historyView.onclick=()=>{
  history.pushState({},'',flags.has('wrong')?'/lost':'/history');
  main.querySelector('h1').textContent='历史记录';
  main.animate([{opacity:.4},{opacity:1}],{duration:210});
};
const links=[...bar.querySelectorAll('[data-af-object]')];
for(const link of links)link.onclick=()=>{
  for(const item of links)item.setAttribute('aria-current',String(item===link));
  main.querySelector('h1').textContent='项目 '+link.textContent;
  if(!flags.has('stale'))main.dataset.afObject=link.dataset.afObject;
  if(flags.has('detach'))bar.remove();
  if(flags.has('late')&&++turns===4)setTimeout(()=>main.dataset.afObject='b',320);
  if(flags.has('hide')){bar.hidden=true;setTimeout(()=>bar.hidden=false,85)}
  if(!flags.has('instant')&&(!matchMedia('(prefers-reduced-motion:reduce)').matches||flags.has('force')))
    main.animate([{transform:'translateY(8px)',opacity:0.4},{transform:'translateY(0)',opacity:1}],{duration:210});
};
</script>`;

function withIndex() {
  const settings = { ...run, protocolVersion: 27 };
  const index = { ...history, workspaceSelection: 'none',
    transitions: [...history.transitions, { ...transition, id: 'filter', kind: 'local' }] };
  const model = { ...catalog, pages: [catalog.pages[0], index] };
  const cases = [{ ...ui, pageIds: [base.id, history.id] }];
  return { model, index, settings, compile: () => planInteractions(settings, brief, '', model, { cases }) };
}

test('a workspace can have an explicit index without weakening record switches', () => {
  const { model, settings, compile } = withIndex();
  validateExperience(model, settings, brief);
  const [change, leave, open, filter] = compile();
  assert.equal(change.selection, undefined);
  assert.deepEqual(leave.selection, { from: 'selected', to: 'none' });
  assert.deepEqual(open.selection, { from: 'none', to: 'selected' });
  assert.deepEqual(filter.selection, { from: 'none', to: 'none' });
  assert.throws(() => validateExperience(model, { ...run, protocolVersion: 26 }, brief), /v27 workspace/);
  for (const patch of [{ workspace: undefined }, { workspaceSelection: 'maybe' }, { transitions: [transition] }]) {
    const example = withIndex();
    Object.assign(example.index, patch);
    assert.throws(example.compile, /workspaceSelection|selected record/);
  }
});

test('an index proves no selection and requires the clicked record at the destination',
  { skip: chromiumUnavailable, timeout: 16000 }, async t => {
    const { cwd, dir } = await project(t);
    const helper = join(dir, 'motion-audit.mjs');
    await copyFile(new URL('../lib/motion-audit.mjs', import.meta.url), helper);
    const interactions = withIndex().compile();
    await writeFile(join(dir, 'acceptance.json'), JSON.stringify({ interactions }));
    const { recordInteraction } = await import(pathToFileURL(helper));
    const check = { kind: 'web-e2e', flowIds: ui.flowIds, caseIds: [ui.id] };
    const entries = interactionChecks(interactions, [check]).get(check);
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const body = `<aside data-af-sidebar="main"><button data-af-object="a">A</button><button data-af-object="b">B</button></aside>
      <main data-af-region="main"><p>Index</p><button>Filter</button><button data-af-object="a">Open</button>
      <button>History</button></main><script>
      const area = document.querySelector('main'), summary = document.querySelector('p');
      const [a,b,filter,openItem,back] = document.querySelectorAll('button');
      filter.onclick = () => { summary.textContent = 'Filtered'; };
      openItem.onclick = () => {
        const target = location.search === '?wrong' ? b : a;
        target.setAttribute('aria-current','true');
        area.dataset.afObject = target.dataset.afObject;
        summary.textContent = target.textContent;
        history.pushState({},'','/');
      };
      back.onclick = () => {
        a.removeAttribute('aria-current'); delete area.dataset.afObject;
        summary.textContent = 'Index'; history.pushState({},'', '/history');
      };
      if(location.search === '?stale') { b.hidden=true; b.setAttribute('aria-current','true'); }
      if(location.search === '?duplicate') for (const item of [a,b]) item.setAttribute('aria-current','true');
      if(location.search === '?rails') a.parentElement.after(a.parentElement.cloneNode(true));
      if(location.search === '?empty') area.dataset.afObject = '';
      </script>`;
    await page.route('http://workbench.test/**', route => route.fulfill({ contentType: 'text/html', body }));
    const measure = (id, name) => recordInteraction(page, id, () => page.getByRole('button', { name, exact: true }).click());
    const proof = id => readInteractionEvidence(cwd, entries.find(e => e.step.id === id && e.mode === 'reduced'));
    await page.goto('http://workbench.test/history');
    for (const [id, name] of [['filter', 'Filter'], ['back-progress', 'Open'], [view.id, 'History']]) {
      await measure(id, name);
      assert.equal((await proof(id)).trace.objectMatches, true);
    }
    await page.goto('http://workbench.test/history?wrong');
    await measure('back-progress', 'Open');
    await assert.rejects(proof('back-progress'), /content, selection/);
    for (const flag of ['stale', 'duplicate', 'empty', 'rails']) {
      await page.goto('http://workbench.test/history?' + flag);
      await assert.rejects(measure('filter', 'Filter'), /no selected record/);
    }
    await page.goto('http://workbench.test/');
    await assert.rejects(measure(view.id, 'History'), /selected desktop sidebar object/);
  });

test('a view switch must reach its planned destination while retaining the selected object', { skip: chromiumUnavailable }, async t => {
  const { cwd, dir } = await project(t);
  const helper = join(dir, 'motion-audit.mjs');
  await copyFile(new URL('../lib/motion-audit.mjs', import.meta.url), helper);
  const interactions = planInteractions(run, brief, '', catalog, { cases: [ui] });
  await writeFile(join(dir, 'acceptance.json'), JSON.stringify({ interactions }));
  const { recordInteraction } = await import(pathToFileURL(helper));
  const check = { kind: 'web-e2e', flowIds: ui.flowIds, caseIds: [ui.id] };
  const entry = interactionChecks(interactions, [check]).get(check).find(item => item.step.id === view.id);
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://workbench.test/**', route => route.fulfill({ contentType: 'text/html', body: workspace }));
  const measure = () => recordInteraction(page, view.id, () => page.getByRole('button', { name: '历史记录' }).click());
  await page.goto('http://workbench.test/?wrong');
  await assert.rejects(measure(), /destination/);
  await page.goto('http://workbench.test/');
  await measure();
  assert.equal((await readInteractionEvidence(cwd, entry)).trace.stable, true);
});

test('real input distinguishes a moving region from an unrelated spinner, hidden sidebar or stale result',
  { skip: chromiumUnavailable, timeout: 45000 }, async t => {
    const { cwd, helper, acceptance } = await approvedPlan(t);
    const { recordInteraction, recordNavigation, inspectRegions } = await import(pathToFileURL(helper));
    const check = { kind: 'web-e2e', flowIds: ['compare'], caseIds: ['ui-review'] };
    const [normal, reduced, desktop, narrow] = interactionChecks(acceptance.interactions, [check]).get(check);
    const read = entry => readInteractionEvidence(cwd, entry);
    const browser = await launchChromium({ headless: true });
    t.after(() => browser.close());
    async function open(options) {
      const page = await browser.newPage(options);
      await page.route('http://workbench.test/**', route => route.fulfill({ contentType: 'text/html', body: workspace }));
      await page.goto('http://workbench.test/');
      return page;
    }
    const page = await open({ viewport: { width: 1280, height: 800 } });
    const report = () => page.evaluate(inspectRegions, ['graph', 'copy']);
    assert.deepEqual((await report()).repeated, []);
    await page.locator('summary').click();
    assert.deepEqual((await report()).repeated, [['graph', 'copy']]);
    await recordNavigation(page, 'main');
    assert.equal((await read(desktop)).samples[3].state, 'peek');
    const touch = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await recordNavigation(touch, 'main');
    assert.equal((await read(narrow)).samples[1].state, 'open');
    await touch.close();
    await page.bringToFront();
    await page.locator('summary').click();
    const go = flag => page.goto('http://workbench.test/?' + flag);
    const toB = () => page.getByRole('button', { name: 'B', exact: true }).click();
    const toA = () => page.getByRole('button', { name: 'A', exact: true }).press('Enter');
    const measure = () => recordInteraction(page, 'primary', toB, toA);
    await measure();
    const result = await read(normal);
    assert.deepEqual(result.regionReview.repeated, [['graph', 'copy']]);
    assert.equal(result.back.input, 'keydown');
    assert.equal(result.reversed, true);
    assert.ok(result.trace.frames.length >= 2);
    await go('late');
    await measure();
    await assert.rejects(read(normal), /Rapid/);
    await go('instant');
    await measure();
    await assert.rejects(read(normal), /No visible progression/);
    await go('hide');
    await measure();
    await assert.rejects(read(normal), /Sidebar/);
    await go('detach');
    await assert.rejects(measure(), /sidebar/);
    await go('stale');
    await assert.rejects(measure(), /matching/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await go('');
    await measure();
    assert.equal((await read(reduced)).trace.frames.length, 0);
    await go('force');
    await measure();
    await assert.rejects(read(reduced), /spatial motion/);
  });

test('the check runner accepts fresh production interaction evidence and rejects a stale pass on replay',
  { skip: chromiumUnavailable || process.platform === 'win32', timeout: 60000 }, async t => {
    const { cwd, approved } = await approvedPlan(t);
    const previous = process.env.APPFOUNDRY_CHECK_RUNNER;
    process.env.APPFOUNDRY_CHECK_RUNNER = 'host';
    t.after(() => {
      if (previous === undefined) delete process.env.APPFOUNDRY_CHECK_RUNNER;
      else process.env.APPFOUNDRY_CHECK_RUNNER = previous;
    });
    execFileSync('git', ['init', '-q'], { cwd });
    const put = (file, value) => writeFile(join(cwd, file), typeof value === 'string' ? value : JSON.stringify(value));
    const info = { name: 'workbench-browser-test', version: '1.0.0' };
    const scripts = { lint: 'node lint.mjs', typecheck: 'node --check browser.mjs', build: 'node build.mjs', browser: 'node browser.mjs' };
    await put('package.json', { ...info, scripts });
    await put('package-lock.json', { ...info, lockfileVersion: 3, packages: { '': info } });
    await put('src.html', workspace);
    await put('build.mjs', "import {copyFile} from 'node:fs/promises'; await copyFile('src.html','index.html');");
    await put('lint.mjs', "import {readFile} from 'node:fs/promises'; if ((await readFile('src.html','utf8')).includes('debugger')) process.exit(1);");
    const visualSnapshots = ['zh', 'en'].flatMap(locale => ['desktop', 'narrow'].map(viewport => ({
      viewport, locale, pageId: 'main', path: 'test-results/appfoundry/' + locale + '-' + viewport + '.png',
    })));
    await put('.appfoundry/checks.json', { version: 1, install: [{ cwd: '.', manager: 'npm' }], checks: [
      { id: 'lint', kind: 'lint', cwd: '.', script: 'lint', ruleFiles: ['lint.mjs'] },
      { id: 'types', kind: 'typecheck', cwd: '.', script: 'typecheck' },
      { id: 'build', kind: 'build', cwd: '.', script: 'build' },
      { id: 'browser', kind: 'web-e2e', cwd: '.', script: 'browser', testFiles: ['browser.mjs'], flowIds: ['compare'],
        caseIds: ['compare', 'ui-review', 'privacy', 'web-i18n-product'], visualSnapshots },
    ] });
    await put('browser.mjs', `
      import assert from 'node:assert/strict';
      import {chromium} from ${JSON.stringify(import.meta.resolve('playwright'))};
      import {recordMotion,recordInteraction,recordNavigation} from './.appfoundry/motion-audit.mjs';
      const browser=await chromium.launch();
      try {
        for(const small of [false,true]){
          const page=await browser.newPage({viewport:small?{width:390,height:844}:{width:1440,height:900},hasTouch:small});
          const requests=[];
          page.on('request',req=>requests.push(req.url()));
          await page.route('http://workbench.test/', route => route.fulfill({ path:'index.html',contentType:'text/html' }));
          await page.goto('http://workbench.test/');
          const preset=small?'narrow':'desktop';
          // web-i18n-product
          for (const locale of ['zh','en']) {
            await page.evaluate(lang => {
              document.documentElement.lang = lang;
              document.querySelector('h1').textContent = lang === 'en' ? 'Project A' : '项目 A';
            }, locale);
            await page.screenshot({path:'test-results/appfoundry/'+locale+'-'+preset+'.png'});
          }
          await page.reload();
          await recordNavigation(page,'main');
          if(!small)for(const reducedMotion of ['no-preference','reduce']){
            await page.emulateMedia({reducedMotion});
            await recordMotion(page,()=>page.locator('summary').click());
            if(reducedMotion==='reduce'&&process.argv.includes('--omit'))continue;
            // compare, ui-review
            await recordInteraction(page,'primary',async()=>{
              await page.locator('aside [data-af-object=b]').click();
              assert.equal(await page.locator('h1').textContent(),'项目 B');
            },async()=>{
              await page.locator('aside [data-af-object=a]').click();
              assert.equal(await page.locator('h1').textContent(),'项目 A');
            });
          }
          // privacy
          assert.ok(requests.every(url=>url === 'http://workbench.test/'));
          await page.close();
        }
      } finally {await browser.close()}
    `);
    await verifyFreeze(cwd, approved, { checks: true });
    const result = await runChecks({ cwd, run: approved });
    assert.equal(result.passed, true, JSON.stringify(result.evidence.filter(row => !row.passed)));
    assert.deepEqual(result.evidence.at(-1).interactions.map(i => i.mode), ['normal', 'reduced', 'desktop', 'narrow']);
    await put('package.json', { ...info, scripts: { ...scripts, browser: 'node browser.mjs --omit' } });
    const replay = await runChecks({ cwd, run: approved, preview: true });
    assert.equal(replay.passed, false);
    assert.equal(replay.evidence.at(-1).exitCode, 0);
    assert.match(replay.evidence.at(-1).output, /interaction-primary-reduced.json/);
  });

test('v29 captures a real transition frame, measures rapid reversals and rejects invalid timing evidence',
  { skip: chromiumUnavailable, timeout: 30000 }, async t => {
    const { cwd, helper, acceptance } = await approvedPlan(t, 29);
    const { recordInteraction } = await import(pathToFileURL(helper));
    const check = { kind: 'web-e2e', flowIds: ['compare'], caseIds: ['ui-review'] };
    const [normal, reduced] = interactionChecks(acceptance.interactions, [check]).get(check);
    assert.equal(normal.step.frameAudit, 'capture');
    const browser = await launchChromium();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.route('http://workbench.test/**', route => route.fulfill({
      contentType: 'text/html', body: workspace.replaceAll('duration:210', 'duration:360'),
    }));
    await page.goto('http://workbench.test/');
    const measure = () => recordInteraction(page, 'primary',
      () => page.getByRole('button', { name: 'B', exact: true }).click(),
      () => page.getByRole('button', { name: 'A', exact: true }).click());
    const raw = await measure();
    const { trace, back } = await readInteractionEvidence(cwd, normal);
    assert.equal(trace.midpoint.status, 'captured');
    assert.equal(trace.timing.sampledIntervals, trace.count - 1);
    assert.ok(trace.timing.maxFrameMs >= trace.timing.p95FrameMs);
    assert.ok(trace.timing.firstChangeMs >= trace.timing.firstFrameMs);
    assert.equal(back.timing.rapidClickFrameMs.length, 2);
    assert.equal(raw.trace.inputTime, undefined);
    assert.equal((await readFile(join(cwd, trace.midpoint.path))).toString('ascii', 1, 4), 'PNG');
    raw.trace.midpoint.ms = 100000;
    await writeFile(join(cwd, normal.path), JSON.stringify(raw));
    await assert.rejects(readInteractionEvidence(cwd, normal), /out-of-range/);
    raw.trace.timing.intervals[0] = -1;
    await writeFile(join(cwd, normal.path), JSON.stringify(raw));
    await assert.rejects(readInteractionEvidence(cwd, normal), /frame timings/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await measure();
    const still = await readInteractionEvidence(cwd, reduced);
    assert.equal(still.trace.midpoint, undefined);
    assert.deepEqual(still.trace.frames, []);
    assert.ok(still.trace.timing.sampledIntervals > 0);
  });
