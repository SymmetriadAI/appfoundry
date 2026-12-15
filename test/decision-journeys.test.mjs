import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium } from '../lib/browser-host.mjs';
import { inspectRequirements, traceRequirements } from '../lib/requirements.mjs';
import { compileScenarios } from '../lib/scenario-plan.mjs';
import { exercise } from '../lib/scenario-runner.mjs';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { bindOptionDetails, bindOptions, optionRun as run } from '../test-support/option-project.mjs';

function build(project = bindOptions()) {
  const { brief, acceptance } = project;
  const report = traceRequirements(brief, run, acceptance);
  const freeze = () => compileScenarios(run, brief, report, acceptance);
  const plan = freeze();
  const paths = plan.scenarios.filter(s => s.input.journey);
  return { ...project, report, freeze, plan, paths };
}

test('compiled walks cover both directions of every choice and survive row reordering', () => {
  const project = bindOptions();
  const { report, paths, plan } = build(project);
  assert.deepEqual(report.decisionTables[0].web, { directions: 8, journeys: ['table-options-1','table-options-2'] });
  assert.equal(paths.length, 2);
  const [summary] = report.webCoverage.journeys;
  assert.deepEqual(summary.actions, paths[0].input.journey.steps.map(s => s.action));
  assert.deepEqual(summary.observations.map(o => o.expected),
    paths[0].input.journey.steps.filter(s => s.action === 'assert').map(s => s.expected));
  assert.equal(report.webCoverage.inJourneys, 3);
  assert.equal(report.webOutcomes.compared.length, 1);
  const toggles = paths.map(p => p.input.journey.steps.filter(s => s.toggle).map(s => s.action + ' ' + s.toggle));
  assert.deepEqual(toggles, [
    ['check rush', 'check wrap', 'uncheck rush', 'uncheck wrap'],
    ['check wrap', 'check rush', 'uncheck wrap', 'uncheck rush'],
  ]);
  const totals = paths.map(p => p.input.journey.steps.filter(s => s.label === 'Total').map(s => s.expected));
  assert.deepEqual(totals, [[1000,1500,1600,1200,1000],[1000,1200,1600,1500,1000]]);
  assert.deepEqual(paths.map(p => p.input.journey.steps.filter(s => s.label === 'Wrap').map(s => s.expected)),
    [[null,null,100,200,null],[null,200,100,null,null]]);
  project.table.rows.reverse();
  assert.deepEqual(build(project).plan, plan);
  project.table.rows[0].then.total = 1601;
  const updated = build(project);
  assert(updated.paths.every((s, i) => s.id !== paths[i].id));
});

test('all initial selections for one to three inputs visit every directed edge and re-check unrelated choices', () => {
  for (let n = 1; n <= 3; n++) for (let mask = 0; mask < 2 ** n; mask++) {
    const project = bindOptions();
    const { table, feature } = project;
    const keys = ['a','b','c'].slice(0,n);
    const selected = Object.fromEntries(keys.map((k,i) => [k, { initial: !!(mask & (1 << i)) }]));
    table.inputs = selected;
    table.outputs = { enabled: { type: 'boolean' } };
    table.rows = [{ when: { a: true }, then: { enabled: true }, sources: ['prd-2'] },
      { when: { a: false }, then: { enabled: false }, sources: ['prd-3'] }];
    table.web.inputs = Object.fromEntries(keys.map(k => [k,k]));
    table.web.outputs = { enabled: { control: 'memo', read: 'editable' } };
    feature.page.controls = keys.map(key => ({ role: 'checkbox', key, name: key, state: 'ready' }))
      .concat({ role: 'textbox', key: 'memo', name: 'Message', state: 'ready' });
    const { paths } = build(project);
    const transitions = new Set();
    for (const { input: { journey } } of paths) {
      let state = mask;
      assert(journey.steps.length <= 40);
      for (const s of journey.steps) {
        if (s.toggle) {
          const to = state ^ (1 << keys.indexOf(s.toggle));
          transitions.add(state + '/' + to);
          state = to;
        } else {
          const bit = s.read === 'editable' ? 0 : keys.indexOf(s.target.key);
          assert.equal(s.expected, Boolean(state & (1 << bit)));
        }
      }
    }
    assert.equal(transitions.size, n * 2 ** n);
  }
});

test('freezing checks the source table again and rejects altered or incomplete translations', () => {
  for (const mutate of [
    r => { r.webJourneys = []; },
    r => { r.webJourneys.pop(); },
    r => { r.webJourneys[0].steps.at(-1).expected++; },
    r => { r.webJourneys[0].steps[0].target.name = 'Changed'; },
    r => { r.webJourneys[0].steps[0].source = 'idea-1'; },
    r => { r.webJourneys[0].steps[4].action = 'uncheck'; },
    r => { r.webJourneys[0].steps[2].expect.plus = 'prior'; },
    r => { r.webJourneys[0].steps.pop(); },
    r => { r.webJourneys[0].steps.splice(0, 4); },
    r => { r.webJourneys[0].flowIds = ['elsewhere']; },
    r => { r.decisionTables[0].web.directions--; },
    r => { r.decisionTables[0].cases.pop(); },
    r => { r.webCoverage.journeys[0].actions[4] = 'uncheck'; },
    r => { r.webCoverage.journeys[0].observations[2].expected = 0; },
    r => { r.webCoverage.journeys[0].toggles.pop(); },
    r => { r.webCoverage.journeys.pop(); },
    r => { r.decisionTables[0].columns.total.label = 'Different'; },
    r => { r.webJourneys[0].inactive = true; },
    r => { r.webJourneys[1].steps = r.webJourneys[0].steps; },
  ]) {
    const { report, freeze } = build();
    mutate(report);
    assert.throws(freeze, /decision table/);
  }
});

test('setup is a frozen, active journey whose last observation establishes the same page and state', () => {
  const p = bindOptions();
  p.table.web.after = 'reach-order';
  const visit = { id: 'reach-order', locale: 'en',
    steps: [{ action: 'click', feature: 'start' }, { action: 'observe', feature: 'options', control: 'bill' }] };
  p.brief.flows.push({ ...p.brief.flows[0], id: 'shop', features: [{ ...p.feature, id: 'start',
    page: { id: 'shop', states: ['ready'], route: '/shop', entry: { state: 'ready', role: 'button', name: 'Start' },
      journeys: [visit] } }] });
  p.brief.assurance.rules.push({ ...p.rule, feature: 'start', decisionTable: undefined });
  p.acceptance.cases.push({ ...p.acceptance.cases[0], id: 'start-order', flowIds: ['shop'], featureIds: ['start'] });
  const { paths } = build(p);
  assert.equal(paths[0].input.journey.id, 'reach-order');
  for (const path of paths.slice(1)) {
    assert.equal(path.featureId, 'options');
    assert.equal(path.caseId, 'estimate');
    assert.deepEqual(path.flowIds, ['shop', 'delivery']);
    assert.deepEqual(path.input.journey.steps.slice(0, 2), paths[0].input.journey.steps);
  }
  visit.locale = 'zh-CN';
  assert.throws(() => build(p), /setup/);
  visit.locale = 'en';
  visit.steps.push(...Array.from({ length: 36 }, () => visit.steps[1]));
  assert.throws(() => build(p), /journey budget/);
});

test('an unresolved table produces questions without claiming coverage or partial tests', () => {
  const { brief, table } = bindOptions();
  table.rows.pop();
  const report = inspectRequirements(brief, run);
  assert.equal(report.questions.length, 1);
  assert.equal(report.webCoverage.inJourneys, 0);
  assert.equal(report.webJourneys, undefined);
  assert.equal(report.decisionTables[0].web, undefined);
  assert.deepEqual(report.webOutcomes.unvisited, ['options']);
});

test('bindings reject ambiguity, co-located observations, vacuous absence and incompatible roles', () => {
  for (const [edit, message] of [
    [p => { delete p.feature.page; p.feature.operationId = 'create-order'; }, /requires a Web page/],
    [p => { p.table.web.inputs.wrap = 'rush'; }, /independent/],
    [p => { p.table.web.outputs.packing.label = 'Total'; }, /independent/],
    [p => { p.table.web.outputs.total.read = 'text'; }, /currency/],
    [p => { p.table.web.inputs.rush = 'unknown'; }, /local control/],
    [p => { p.feature.page.controls[0].role = 'radio'; }, /reversible/],
    [p => { delete p.table.web.inputs.wrap; }, /bind all/],
    [p => { p.table.web.after = 'missing'; }, /setup/],
    [p => { delete p.table.web.outputs.packing.label; }, /label/],
    [p => { for (const r of p.table.rows) r.then.packing = null; }, /positive witness/],
    [p => { p.feature.page.states.push('other'); p.feature.page.controls[0].state = 'other'; }, /same page state/],
  ]) {
    const p = bindOptions();
    edit(p);
    assert.throws(() => build(p), message);
  }
});

test('a panel inspection retains its exact history, absence guard, source, amounts and positive witness', () => {
  const { report, paths } = build(bindOptionDetails());
  assert.equal(paths.length, 4);
  assert.deepEqual(report.decisionTables[0].web.inspections, ['both-charges', 'after-removal']);
  const last = paths.at(-1).input.journey.steps;
  assert.deepEqual(last.slice(-4).map(s => [s.action, s.target.key]), [
    ['observe','open'], ['click','open'], ['assert','panel'], ['assert','panel'],
  ]);
  assert.equal(last.at(-4).target.absent[0].key, 'panel');
  assert.deepEqual(last.slice(-2).map(s => s.expected), [null,1500]);
  for (const [edit, reason] of [
    [p => p.table.web.inspections.shift(), /positive witness/],
    [p => { p.table.web.inspections[1].changes[0] = 'typo'; }, /unknown input/],
    [p => { p.table.web.inspections[1].changes = Array(10).fill('rush'); }, /40-step/],
    [p => { p.table.web.inspections[0].source = 'missing'; }, /source must be linked/],
    [p => { p.table.web.inspections[0].trigger = 'rush'; }, /button/],
    [p => { p.table.web.inspections[0].panel = 'bill'; }, /distinct panel/],
    [p => { p.table.web.inspections[0].outputs = ['rush']; }, /named amount/],
    [p => { p.table.web.inspections[1].id = 'both-charges'; }, /duplicate inspection/],
  ]) {
    const p = bindOptionDetails();
    edit(p);
    assert.throws(() => build(p), reason);
  }
  for (const mutate of [
    r => r.webJourneys.pop(),
    r => { r.webJourneys.at(-1).steps.at(-4).target.absent = []; },
    r => { r.webJourneys.at(-1).steps.at(-1).source = 'prd-1'; },
    r => { r.webJourneys.at(-1).steps.at(-2).expected = 0; },
    r => { r.webJourneys.at(-1).steps.pop(); },
    r => { r.webJourneys.at(-1).steps = r.webJourneys.at(-2).steps; },
  ]) {
    const { report, freeze } = build(bindOptionDetails());
    mutate(report);
    assert.throws(freeze, /decision table/);
  }
});

test('the browser verifies a discounted bundle, a removed line, selection retention and malformed rows',
  { skip: chromiumUnavailable, timeout: 90000 }, async t => {
    const { paths, plan } = build(bindOptionDetails());
    const browser = await launchChromium();
    t.after(() => browser.close());
    let fault, closed = 0;
    const adapter = {
      async openJourney() {
        const page = await browser.newPage();
        await page.route('http://localhost/order', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
          <label><input type="checkbox" id="r">Rush</label><label><input type="checkbox" id="w">Wrap</label>
          <section aria-label="Fees"></section>
          <button type="button">Details</button>
          <aside aria-label="Summary"><button type="button">Details</button></aside>
          <dialog aria-label="Details"></dialog>
          <script>
            const fault = ` + JSON.stringify(fault ?? '') + `;
            function render(event) {
              if (fault==='lost' && event?.target===r && r.checked) w.checked=false;
              const charge = w.checked ? (r.checked ? 1 : 2) : 0;
              const total = 10 + (r.checked ? 5 : 0) + charge + (fault==='penny' && charge===1 ? .01 : 0);
              const amount = '<div><span>Wrap</span> ¥' + charge + '</div>';
              const detail = charge ? amount : fault==='stale' && event ? amount : fault==='bad' ? '<div>Wrap: ???</div>' : '';
              document.querySelector('section').innerHTML = detail + (fault==='duplicate' ? detail : '') +
                '<p>Total: ¥' + total.toFixed(2) + '</p>';
            }
            render();
            document.addEventListener('change', render);
            const panel = document.querySelector('dialog');
            if (fault==='premature') panel.setAttribute('open','');
            document.querySelector('aside button').onclick = () => {
              const total = 10 + (r.checked ? 5 : 0) + (w.checked ? (r.checked ? 1 : 2) : 0);
              const fee = w.checked || fault==='retained' ? '<p>Wrap: ¥' + (fault==='panel' ? 3 : r.checked ? 1 : 2) + '</p>' : '';
              panel.innerHTML = fee + '<p>Total: ¥' + total + '</p>';
              panel.showModal();
            };
          </script>` }));
        await page.goto('http://localhost/order');
        return { page, close: async () => { closed++; await page.close(); } };
      },
    };
    for (const p of paths) await exercise(adapter, plan, p);
    for (const [key, path, reason, step] of [
      ['stale',0,'mismatch',8], ['bad',0,'unreadable',3], ['penny',0,'mismatch',14],
      ['duplicate',1,'unreadable',8], ['lost',1,'mismatch',12],
      ['premature',2,'unexpected-visible',15], ['panel',2,'mismatch',17], ['retained',3,'mismatch',22],
    ]) {
      fault = key;
      await assert.rejects(() => exercise(adapter, plan, paths[path]), e =>
        e.observation === reason && e.journeyStep === step && !/16\.01|Wrap|¥/.test(e.message));
    }
    assert.equal(closed, 12);
  });
