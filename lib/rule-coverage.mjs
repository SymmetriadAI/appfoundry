import { recordFields } from './web-records.mjs';
import { priceCombinations } from './price-combinations.mjs';
import { tableKey } from './decision-tables.mjs';
import { catalog } from './modules/index.mjs';
import { featureModules, planModules } from './product-modules.mjs';
import { assert } from './stage-files.mjs';

// These are questions, never implicit product requirements. Keep the inventory
// independent of the author's tests. A justified non-applicability stays visible.
const challenges = {
  'risk-feedback': 'Observe the final visible feedback and absence of contradictory success, retry or stale messages.',
  ...catalog.challenges,
  'risk-shared-account': 'Switch between consumer and business contexts. Verify the same identity cannot transfer authority.',
};

function risks(row, modules, available, market) {
  const keys = new Set(modules.map(id => 'risk-' + id));
  if (row.page && ['failure','denial','conflict'].some(key => Object.hasOwn(row.decisions, key))) keys.add('risk-feedback');
  for (const { owner, requires, name } of catalog.combinations) {
    if (modules.includes(owner) && requires.every(id => available.has(id))) keys.add(name);
  }
  if (market === 'mixed' && modules.length) keys.add('risk-shared-account');
  return keys;
}

export function factRefs(scenario) {
  const branch = scenario.profile ? 'profile' : scenario.journey ? 'journey:' + scenario.journey :
    scenario.edge ? 'edge:' + scenario.edge : 'success';
  return Object.keys(scenario.facts ?? {}).map(fact => branch + ':' + fact);
}

// A resolved question about a particular selection is checked by every
// generated path that enters it. Count only the output assertions after
// an action, never the setup, the initial observations or the toggle itself.
function tableEvidence(row, journeys) {
  const evidence = new Map();
  const table = row.rule.decisionTable;
  if (!table?.web || !Object.keys(row.decisions).some(k => /^(table|web-combination)-/.test(k))) return evidence;
  const groups = priceCombinations(row, row.rule).filter(g => g.output && Object.hasOwn(row.decisions, g.key));
  for (const path of journeys) {
    if (path.table !== row.id) continue;
    const when = Object.fromEntries(Object.entries(table.inputs).map(([k, v]) => [k, v.initial]));
    let key;
    for (const [i, step] of path.steps.entries()) {
      if (step.toggle) {
        when[step.toggle] = step.action === 'check';
        key = tableKey(when);
      } else if (key && step.action === 'assert' && Object.hasOwn(table.outputs, step.expect.column)) {
        const matching = groups.filter(g => g.output === step.expect.column).map(g => g.key);
        for (const decision of [key, ...matching]) {
          if (!evidence.has(decision)) evidence.set(decision, []);
          evidence.get(decision).push('web:' + path.id + ':' + (i + 1));
        }
      }
    }
  }
  return evidence;
}

// Only a PRD clause explicitly bound to the decision can supply its Web
// evidence. A coexistence test must prove a single controlled difference.
// A successful recall alone proves neither that nor account isolation.
function recordEvidence(row, journeys, links, evidence) {
  const authorized = new Map(links.map(link => [link.source, link.targets]));
  for (const path of journeys) {
    if (path.owner !== row.id || path.table) continue;
    const credit = (key, source, step) => {
      if (!Object.hasOwn(row.decisions, key) || !authorized.get(source)?.includes(row.id + '.' + key)) return;
      if (!evidence.has(key)) evidence.set(key, []);
      evidence.get(key).push('web:' + path.id + ':' + step);
    };
    for (const [i, step] of path.steps.entries()) {
      if (step.target.feature !== row.id) continue;
      if (step.action === 'records' && step.differBy && !step.restoredFrom) {
        credit('web-record-collision', step.source, i + 1);
      }
      if (step.action === 'reload') {
        for (let j = 1; j <= (step.repeat ?? 1); j++) credit('web-record-reload', step.source, i + j + 1);
      }
      if (step.action === 'openRecord') {
        const item = path.steps[i - 1].items.find(r => r.id === step.record);
        for (const part of recordFields(item)) {
          const read = path.steps.findIndex((s, j) => j > i && s.expect?.sameAs === part.capture);
          credit('web-record-recall', step.source, read + 1);
        }
      }
    }
  }
}

export function rulesForWebPath(row, path) {
  const prefix = 'web:' + path.id + ':';
  return Object.entries(row.ruleCoverage?.linked ?? {})
    .filter(([, refs]) => refs.some(ref => ref.startsWith(prefix))).map(([key]) => key).sort();
}

export function inspectRuleCoverage(brief, run, rows, webJourneys = []) {
  const features = new Map(brief.flows.flatMap(flow => (flow.features ?? []).map(f => [f.id, f])));
  const available = new Set([...features.values()].flatMap(featureModules));
  const market = planModules(brief, run).market;
  for (const row of rows) {
    const { rule, scenarios } = row;
    if (!rule) continue; // Unchanged flow in an incremental request.
    const probes = risks(row, featureModules(features.get(row.id)), available, market);
    const checks = rule.checks ?? {};
    const web = tableEvidence(row, webJourneys);
    if (run.protocolVersion >= 32 && Object.keys(row.decisions).some(k => k.startsWith('web-record-'))) {
      recordEvidence(row, webJourneys, brief.assurance.links ?? [], web);
    }
    const index = new Set(scenarios.flatMap(factRefs));
    const linked = {}, missing = [], excluded = {};
    const keys = new Set(Object.keys(row.decisions));
    const label = row.id + '.checks.';
    const auto = (key, facts) => {
      if (facts) linked[key] = Object.keys(facts).map(name => key + ':' + name);
      else missing.push(key);
    };
    auto('success', rule.facts);
    for (const e of rule.exceptions) auto('edge:' + e.edge, e.facts);
    for (const key of keys) {
      if (rule.checks) assert(!key.startsWith('risk-'), label + key + ' 使用了保留前缀 risk-');
      if (['excluded','na'].includes(row.decisions[key].source)) {
        excluded['decision:' + key] = row.decisions[key].value;
        keys.delete(key);
      }
    }
    for (const key of Object.keys(checks)) assert(keys.has(key) || probes.has(key), label + key + ' 未声明或已排除');
    for (const key of [...keys, ...probes]) {
      const target = probes.has(key) ? key : 'decision:' + key;
      const refs = Object.hasOwn(checks, key) && checks[key];
      const composition = run.protocolVersion >= 30 && /^web-combination-[a-f0-9]{16}$/.test(key) && !web.has(key);
      if (!refs) {
        assert(!composition, label + key + ' needs a bound decision table or an explicit option history');
        if (web.has(key)) linked[target] = web.get(key);
        else missing.push(target);
        continue;
      }
      if (!Array.isArray(refs)) {
        assert(probes.has(key), label + key + ' 已纳入的决策必须关联具体事实');
        excluded[target] = refs.outside;
        continue;
      }
      assert(new Set(refs).size === refs.length, label + key + ' 有重复引用');
      for (const ref of refs) assert(index.has(ref), label + key + ' 未找到可执行事实 ' + ref);
      const history = refs.some(ref => ref.startsWith('journey:') || ref.startsWith('profile:'));
      if (['duplicates','retry','conflict'].includes(key) || composition ||
          (probes.has(key) && key !== 'risk-feedback')) {
        assert(history, label + key + ' 需要显式的操作历史 journey 或适用的 profile');
      }
      if (key === 'risk-feedback') assert(refs.some(ref =>
        ref === 'profile:feedback' || /^(edge|journey):[^:]+:feedback$/.test(ref)), label + key + ' 需要例外或历史的 feedback 事实');
      linked[target] = web.has(key) ? [...refs, ...web.get(key)] : refs;
    }
    row.ruleCoverage = { linked, missing, excluded };
  }
}

export function requireRuleCoverage(rows) {
  const gaps = rows.flatMap(({ id, ruleCoverage: c }) => (c?.missing ?? []).map(key =>
    id + '/' + key + (Object.hasOwn(challenges, key) ? ' ' + challenges[key] : '')));
  assert(!gaps.length, '缺少业务规则与断言的关联 ' + gaps.slice(0, 48).join('\n'));
}

export function ruleSummary(rows) {
  const current = rows.filter(row => row.ruleCoverage);
  if (!current.length) return;
  const summary = { linked: 0, missing: 0, excluded: 0 };
  for (const { ruleCoverage: c } of current) {
    summary.linked += Object.keys(c.linked).length;
    summary.missing += c.missing.length;
    summary.excluded += Object.keys(c.excluded).length;
  }
  return summary;
}

// Resolve references to every matching execution, including all applicable
// personas, generations and platforms. A single passing example is insufficient.
export function ruleIndex(row) {
  const index = new Map();
  for (const [key, refs] of Object.entries(row.ruleCoverage?.linked ?? {})) {
    for (const ref of refs) {
      if (!index.has(ref)) index.set(ref, new Set());
      index.get(ref).add(key);
    }
  }
  return scenario => [...new Set(factRefs(scenario).flatMap(ref => [...(index.get(ref) ?? [])]))].sort();
}

export const ruleGuide = 'Every current rule needs success facts and facts for each exception. Include rule.checks mapping EVERY decision key except excluded/na to a nonempty list of real fact references: "success:fact", "edge:1:fact", "journey:id:fact" or "profile:fact". Use ordered journeys for duplicates, retry and conflict. Add checks keys risk-<module> per selected module. Add risk-feedback on pages with failure, denial or conflict, measured via edge:N:feedback or journey:id:feedback including absence of contradictory messages (profile:feedback for Web follow approval). Add risk-shared-account for modules in mixed products. Add the named risk on the owner feature when all required modules occur in the brief: ' + JSON.stringify(catalog.combinations) + '. Every risk except feedback needs a journey or applicable profile fact. A risk alone may instead have {"outside":"specific scope or policy reason"} when inapplicable. Never invent policies. Challenges: ' + JSON.stringify(challenges);
