import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { approvalDigest, sourceLedger } from '../assurance.mjs';
import { CURRENT_PROTOCOL_VERSION } from '../catalog.mjs';
import { createController } from '../engine.mjs';
import { moduleDecisions } from '../product-modules.mjs';
import { addReviewCases } from '../review-probes.mjs';
import { referenceManifest } from '../spec-images.mjs';
import { catalog } from './catalog.mjs';
import { companionId, entrySchema } from '../domain-scope.mjs';
import { journeysSchema } from '../web-journeys.mjs';
import { inspectRequirements } from '../requirements.mjs';
import { prepareWebBrief } from '../web-mapping.mjs';

const flatten = node => [node, ...node.children.flatMap(flatten)];
const leaves = node => flatten(node).filter(n => n.scenarios.length);
const slug = value => value.toLowerCase().replace(/[._]/g, '-');
const targets = node => leaves(node).map(n => slug(n.id));
const unique = items => [...new Set(items)];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Native module questions span multiple nodes. Cite the published clauses,
// including account ownership and cancellation, instead of inventing answers.
const evidence = {
  '12306': { identity: ['2', '2.2.1'], payer: ['8'], entitlement: ['8.5', '8.7'] },
  ctrip: { identity: ['1', '1.3', '1.4'] },
  prestashop: { identity: ['6', '6.1'], payer: ['5.6'], entitlement: ['5.5', '5.6'] },
  stackoverflow: { identity: ['2'] },
  bookstack: { identity: ['2', '2.1'] },
};

function bindModuleFacts(app, flows, byId, linkInput) {
  const subjects = new Map();
  for (const feature of flows.flatMap(flow => flow.features)) {
    const questions = moduleDecisions(feature, { protocolVersion: CURRENT_PROTOCOL_VERSION }, true);
    for (const key of Object.keys(questions)) {
      if (!subjects.has(key)) subjects.set(key, []);
      subjects.get(key).push(feature);
    }
  }
  for (const [key, features] of subjects) {
    const ids = evidence[app]?.[key];
    assert(ids, 'Missing source for module decision ' + key);
    const quotes = ids.flatMap(id => {
      const node = byId.get('REQ-' + id);
      assert(node, 'Missing policy source REQ-' + id);
      return sourceLedger({}, node.description.text).slice(0, 2).map(s => s.text);
    });
    const value = quotes.join(' ');
    for (const feature of features) feature.decisions[key] = { source: 'fact', value, evidence: quotes[0] };
    linkInput(value, features.map(f => f.id + '.' + key));
  }
}

function inventory({ app, doc, images }) {
  const tree = new Set([...images.keys()].map(path => 'arc-bench/' + app + '/requirements/' + path));
  const summary = catalog(app, doc, tree);
  assert.equal(doc.id, 'ROOT');
  assert(doc.children.length);
  const pictures = new Map(), steps = new Set();
  for (const node of flatten(doc)) {
    assert(node.name.trim() && node.description.text.trim(), node.id);
    for (const image of node.description.image ?? []) {
      assert.equal(image.reference, 'reference/' + basename(image.reference), image.id);
      assert(image.page.trim(), image.id);
      if (pictures.has(image.id)) assert.deepEqual(pictures.get(image.id), image, image.id);
      pictures.set(image.id, image);
    }
    for (const scenario of node.scenarios) for (const step of scenario.steps) {
      assert(step.id?.trim() && !steps.has(step.id), 'Missing or duplicate step in ' + scenario.id);
      steps.add(step.id);
    }
  }
  assert.equal(images.size, summary.referencePaths, 'Unexpected reference files');
  const bindings = new Map([...images.keys()].map(path => [path, new Set()]));
  for (const node of flatten(doc)) {
    const declared = node.description.image ?? [];
    const cited = node.scenarios.flatMap(s => s.steps.flatMap(step => stepRefs(step, pictures).images));
    for (const { reference } of [...declared, ...cited.map(id => pictures.get(id))]) {
      for (const feature of targets(node)) bindings.get(reference).add(feature);
    }
  }
  const files = [...images].map(([path, bytes]) => ({ name: basename(path), sha256: digest(bytes),
    features: [...bindings.get(path)] }));
  if (files.length) referenceManifest.parse(files);
  return { pictures, files };
}

function stepRefs(step, pictures) {
  const requirements = [], images = [];
  for (const ref of step.references ?? []) {
    const [, kind, id] = /^\\ref\[(image|requirement)\]\(([^)]+)\)$/.exec(ref);
    if (kind === 'image') images.push(id);
    else requirements.push(id);
  }
  return { id: step.id, requirements, images, pages: unique(images.map(id => pictures.get(id).page)) };
}

function pagesFor(node, pictures) {
  const cited = node.scenarios.flatMap(s => s.steps.flatMap(step => stepRefs(step, pictures).pages));
  return unique([...(node.description.image ?? []).map(img => img.page), ...cited]);
}

// One native feature owns one primary route. Find a maximum matching of
// referenced pages to their own leaves, favoring unambiguous associations.
// Keep every other page in the trace, including intermediate forms and dialogs.
function primaryPages(doc, pictures, landing) {
  const choices = new Map(leaves(doc).map(n => [n, pagesFor(n, pictures)]));
  const candidates = new Map();
  for (const [node, pages] of choices) for (const page of pages) {
    if (!candidates.has(page)) candidates.set(page, []);
    candidates.get(page).push(node);
  }
  const primary = new Map();
  function assign(page, seen) {
    for (const node of candidates.get(page)) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (!primary.has(node) || assign(primary.get(node), seen)) {
        primary.set(node, page);
        return true;
      }
    }
    return false;
  }
  const frequency = (a, b) => candidates.get(a).length - candidates.get(b).length;
  for (const owners of candidates.values()) owners.sort((a, b) => choices.get(a).length - choices.get(b).length);
  for (const page of [...candidates.keys()].sort(frequency)) assign(page, new Set());
  for (const [node, pages] of choices) {
    if (!primary.has(node)) primary.set(node, pages.sort(frequency)[0] ?? landing);
  }
  return primary;
}

function makeFeature(node, index, need, primary, landing) {
  const page = { id: slug(primary), route: primary === landing ? '/' : '/' + slug(primary), states: ['default'] };
  const view = /^(Inspect|View|List|Read|Observe|Browse)\b/i.test(node.name);
  const failure = 'If ' + node.name + ' cannot complete due to a service error, explain the failure, preserve prior data and allow retry.';
  const decisions = { failure: { source: 'default', value: failure } };
  if (view) decisions.empty = { source: 'default', value: 'Show an explicit empty state with navigation available when no content exists.' };
  else decisions.duplicates = { source: 'default', value: 'Coalesce duplicate delivery of one pending operation. Keep distinct intentional interactions separate.' };
  const first = node.scenarios[0];
  const expected = node.description.text.length <= 1200 ? node.description.text :
    first.steps.at(-1).Then + ' Also satisfy every scenario under ' + node.id + ' in PRODUCT.md.';
  return { id: slug(node.id), title: node.name, kind: view ? 'view' : 'action', expected,
    needs: [need], steps: [index], edges: [index], decisions, page };
}

function history(scenario) {
  const actions = [];
  for (const [i, step] of scenario.steps.entries()) {
    actions.push(step.Given, step.When);
    if (i < scenario.steps.length - 1) actions.push('Verify: ' + step.Then);
  }
  return { steps: actions, expected: scenario.steps.at(-1).Then };
}

// The optional experiment binds independently reviewed actions to the source
// page, which may differ from the feature that describes the outcome.
function pagePlan(input, checks) {
  const pages = new Map(), links = [];
  if (!checks) return { pages };
  assert(checks.app === input.app && checks.yamlSha256 && input.yamlSha256 === checks.yamlSha256,
    'Page checks require the reviewed task and YAML revision.');
  const nodes = new Map(leaves(input.doc).map(n => [n.id, n]));
  assert(checks.bindings.length, 'Empty page checks');
  for (const { owner, page, entry, controls = [], journeys } of checks.bindings) {
    assert(nodes.has(owner) && !pages.has(owner) && (entry || controls.length), 'Invalid page owner ' + owner);
    const states = new Set(['default']);
    function bind(source, item, index) {
      const control = entrySchema.parse(item);
      const node = nodes.get(source);
      assert(node?.description.text.includes(control.name), 'Missing control name in ' + source + ': ' + control.name);
      const id = index ? companionId(slug(owner), control.key, index) : 'entry-' + slug(owner);
      links.push({ id, owner, source, page, state: control.state });
      states.add(control.state);
      return control;
    }
    const patch = { ...(entry && { entry: bind(owner, entry) }),
      ...(journeys && { journeys: journeysSchema.parse(journeys) }),
      ...(controls.length && { controls: controls.map(([id, control], i) => bind(id, control, i + 1)) }) };
    pages.set(owner, { id: page, states: [...states], ...patch });
  }
  return { pages, links };
}

// Leave page ownership ambiguous for multi-page requirements. Only the
// original Given/When/Then histories are eligible to answer questions.
function derivePages(brief, productMarkdown, probes, doc, pictures) {
  const ambiguousFeatures = new Set(leaves(doc).filter(node => pagesFor(node, pictures).length !== 1).map(node => slug(node.id)));
  return prepareWebBrief(brief, productMarkdown, { platforms: ['web'], mode: 'new', protocolVersion: CURRENT_PROTOCOL_VERSION },
    { probes, ambiguousFeatures, auditRecords: true });
}

export async function convertArc(input, checks, { deriveWeb = false } = {}) {
  const { app, doc, revision, yamlSha256 } = input;
  const { pictures, files } = inventory(input);
  const landing = leaves(doc)[0].description.image?.[0]?.page ?? 'home';
  const primary = primaryPages(doc, pictures, landing);
  const title = doc.name;
  const nodes = flatten(doc);
  const statements = [];
  const links = [], rules = [], probes = [], paragraphs = [];
  const trace = { app, revision, yamlSha256, nodes: [], scenarios: [], images: [...pictures.values()] };
  const plan = pagePlan(input, checks);
  if (plan.links) trace.pageChecks = plan.links;
  const byId = new Map(nodes.map(n => [n.id, n]));
  function linkInput(text, features) {
    statements.push(text);
    sourceLedger({ idea: text }).forEach(() => links.push({ source: 'idea-' + (links.length + 1), targets: features }));
  }
  for (const node of nodes) linkInput(node.id + ' ' + node.name, targets(node));
  let clause = 0;
  function add(text, features) {
    const start = clause + 1;
    paragraphs.push(text);
    const length = sourceLedger({}, text).length;
    for (let i = 0; i < length; i++) links.push({ source: 'prd-' + ++clause, targets: features });
    return 'prd-' + start;
  }

  const audience = { id: 'user', name: title + ' user', needs: doc.children.map(n => n.name) };
  const flows = doc.children.map((group, i) => {
    const features = leaves(group).map((node, j) => {
      const feature = makeFeature(node, j + 1, i + 1, primary.get(node), landing);
      if (plan.pages.has(node.id)) {
        const patch = plan.pages.get(node.id);
        assert.equal(feature.page.id, patch.id, 'Wrong source page for ' + node.id);
        Object.assign(feature.page, patch);
      }
      rules.push({ feature: feature.id, entity: slug(group.id), access: { user: 'allow' }, effects: {},
        exceptions: [{ edge: j + 1, expected: feature.decisions.failure.value }] });
      return feature;
    });
    return { id: 'flow-' + slug(group.id), platform: 'web', audienceId: audience.id,
      trigger: features[0].title, steps: features.map(f => f.title), success: group.description.text,
      edgeCases: features.map(f => f.decisions.failure.value), features };
  });

  bindModuleFacts(app, flows, byId, linkInput);
  function visit(node, depth, flow) {
    const owners = targets(node);
    const source = add('#'.repeat(Math.min(depth, 6)) + ' ' + node.id + ' · ' + node.name + '\n\n' + node.description.text, owners);
    const images = node.description.image ?? [];
    const entry = { id: node.id, source, flow: flow?.id, features: owners, images: images.map(img => img.id) };
    trace.nodes.push(entry);
    for (const img of images) add('- ' + img.id + ' · ' + img.page + ' · .appfoundry/' + img.reference, owners);
    if (!flow) {
      add('Implement the behaviors below in a local Web application. Use local demonstration data and simulated services only. Inspect the referenced images for visual context. Preserve the specified English control names and interaction sequence. The examples are acceptance criteria, never production shortcuts.', owners);
      add('Inferred defaults apply only where unspecified. Feature pages are primary observation points. A scenario can cross multiple pages. Render all necessary intermediate surfaces and preserve selected records and state across navigation. The specific requirement and its examples take precedence over generic fallback behavior.', owners);
    }
    if (node.scenarios.length) {
      const feature = flow.features.find(f => f.id === owners[0]);
      entry.primaryPage = feature.page;
      entry.pages = pagesFor(node, pictures);
      for (const [key, decision] of Object.entries(feature.decisions)) {
        if (decision.source === 'default') add('Default · ' + decision.value, [feature.id + '.' + key]);
      }
      for (const scenario of node.scenarios) {
        const source = add('**' + scenario.id + ' · ' + scenario.name + '**', owners);
        const steps = scenario.steps.map(step => {
          const refs = stepRefs(step, pictures);
          const linked = unique([...owners, ...refs.requirements.flatMap(id => targets(byId.get(id)))]);
          const text = [step.id, '- Given ' + step.Given, '- When ' + step.When, '- Then ' + step.Then];
          if (step.references?.length) text.push('- References ' + step.references.join(' '));
          return { ...refs, source: add(text.join('\n'), linked) };
        });
        probes.push({ source, feature: feature.id, ...history(scenario) });
        trace.scenarios.push({ id: scenario.id, requirement: node.id, source, feature: feature.id, steps });
      }
    }
    node.children.forEach((child, index) => visit(child, depth + 1, flow ?? flows[index]));
  }
  visit(doc, 1);
  const spec = { revision: 1, productMarkdown: paragraphs.join('\n\n') + '\n',
    brief: { version: 2, audiences: [audience], flows, assurance: { version: 1, links, rules } },
    probes, ...(files.length && { referenceImages: files }) };
  if (deriveWeb) {
    const { preparedBrief, webMapping } = derivePages(spec.brief, spec.productMarkdown, probes, doc, pictures);
    spec.brief = preparedBrief;
    trace.webMapping = webMapping;
    const pages = new Map(preparedBrief.flows.flatMap(flow => flow.features.map(f => [f.id, f.page])));
    for (const node of trace.nodes) if (node.primaryPage) node.primaryPage = pages.get(slug(node.id));
  }
  const request = { title, idea: statements.join('\n'), mode: 'new', platforms: ['web'], spec };
  const review = await createController().assess_requirements({ ...request, ...spec });
  assert(review.readyForReview, JSON.stringify(review.questions.slice(0, 4)));
  if (review.webCoverage?.journeys.length) trace.webCoverage = review.webCoverage;
  spec.approvedDigest = review.digest;
  const cases = [];
  addReviewCases(cases, flows, probes);
  trace.scenarios.forEach((item, i) => { item.acceptance = cases[i].id; });
  trace.digest = review.digest;
  const result = { request, trace };
  verifyCoverage(input, result, checks, { deriveWeb });
  return result;
}

// Always compare against the original author input, even if an edited brief
// and its reduced tests would still pass the native protocol checks.
export function verifyCoverage(input, { request, trace }, checks, { deriveWeb = false } = {}) {
  const { spec } = request;
  const { pictures, files } = inventory(input);
  const { productMarkdown, brief, probes } = spec;
  assert.equal(trace.app, input.app);
  assert.equal(trace.revision, input.revision);
  assert.equal(trace.yamlSha256, input.yamlSha256);
  assert.deepEqual(spec.referenceImages ?? [], files);
  assert.deepEqual(trace.images, [...pictures.values()]);
  const plan = pagePlan(input, checks);
  assert.deepEqual(trace.pageChecks, plan.links);
  const landing = leaves(input.doc)[0].description.image?.[0]?.page ?? 'home';
  const primary = primaryPages(input.doc, pictures, landing);
  const expectedPages = new Map(leaves(input.doc).map(node => {
    const feature = makeFeature(node, 1, 1, primary.get(node), landing);
    Object.assign(feature.page, plan.pages.get(node.id));
    return [feature.id, feature];
  }));
  if (deriveWeb) {
    const base = { version: 2, assurance: brief.assurance,
      flows: [{ platform: 'web', features: [...expectedPages.values()] }] };
    const replay = derivePages(base, productMarkdown, probes, input.doc, pictures);
    assert.deepEqual(trace.webMapping, replay.webMapping, 'Web mapping or source answers changed');
    for (const feature of replay.preparedBrief.flows[0].features) expectedPages.set(feature.id, feature);
  } else assert.equal(trace.webMapping, undefined);
  const sources = new Map(sourceLedger({}, productMarkdown).map(s => [s.id, s.text]));
  const links = new Map(brief.assurance.links.map(link => [link.source, link.targets]));
  const features = new Map(brief.flows.flatMap(f => f.features.map(v => [v.id, v])));
  const byId = new Map(flatten(input.doc).map(n => [n.id, n]));
  const cases = [];
  addReviewCases(cases, brief.flows, probes);
  let nodeIndex = 0, caseIndex = 0;
  for (const node of flatten(input.doc)) {
    const row = trace.nodes[nodeIndex++];
    assert.equal(row?.id, node.id, node.id);
    assert.deepEqual(row.features, targets(node), node.id);
    assert.deepEqual(links.get(row.source), row.features, node.id);
    assert.deepEqual(row.images, (node.description.image ?? []).map(i => i.id), node.id);
    assert(sources.get(row.source)?.includes(node.id) && productMarkdown.includes(node.description.text), node.id);
    if (node.scenarios.length) {
      const page = features.get(slug(node.id))?.page;
      assert(page, node.id);
      assert.deepEqual(page, expectedPages.get(slug(node.id)).page, node.id);
      assert.deepEqual(row.primaryPage, page, node.id);
      assert.deepEqual(row.pages, pagesFor(node, pictures), node.id);
      assert(!row.pages.length || row.pages.some(p => slug(p) === page.id), node.id);
    }
    for (const scenario of node.scenarios) {
      const record = trace.scenarios[caseIndex], entry = cases[caseIndex++];
      const feature = slug(node.id);
      assert(features.has(feature) && record?.id === scenario.id && entry?.id === record.acceptance, scenario.id);
      assert.equal(record.requirement, node.id, scenario.id);
      assert.equal(record.feature, feature, scenario.id);
      assert.equal(entry.source, record.source, scenario.id);
      assert(sources.get(entry.source)?.startsWith('**' + scenario.id + ' · '), scenario.id);
      assert.deepEqual(entry.featureIds, [feature], scenario.id);
      assert.deepEqual(entry.flowIds, [row.flow], scenario.id);
      let action = 0;
      for (const step of scenario.steps) {
        assert.equal(entry.steps[action++], step.Given, step.id);
        assert.equal(entry.steps[action++], step.When, step.id);
        if (step !== scenario.steps.at(-1)) assert.equal(entry.steps[action++], 'Verify: ' + step.Then, step.id);
      }
      assert.equal(action, entry.steps.length, scenario.id);
      assert.equal(entry.expected, scenario.steps.at(-1).Then, scenario.id);
      assert.equal(record.steps.length, scenario.steps.length, scenario.id);
      scenario.steps.forEach((step, i) => {
        const { source, ...refs } = record.steps[i];
        assert.equal(sources.get(source), step.id, step.id);
        assert.deepEqual(refs, stepRefs(step, pictures), step.id);
        const expected = [feature, ...refs.requirements.flatMap(id => targets(byId.get(id)))];
        assert.deepEqual(links.get(source), unique(expected), step.id);
        const block = productMarkdown.split('\n\n' + step.id + '\n')[1]?.split('\n\n')[0];
        for (const field of [step.Given, step.When, step.Then, ...(step.references ?? [])]) assert(block?.includes(field), step.id);
      });
    }
  }
  assert.equal(trace.nodes.length, nodeIndex);
  assert.equal(trace.scenarios.length, caseIndex);
  assert.equal(cases.length, caseIndex);
  assert.equal(features.size, leaves(input.doc).length);
  const { webCoverage } = inspectRequirements(brief, { ...request, protocolVersion: CURRENT_PROTOCOL_VERSION });
  assert.deepEqual(trace.webCoverage, webCoverage?.journeys.length ? webCoverage : undefined);
  assert.equal(trace.digest, spec.approvedDigest);
  assert.equal(approvalDigest(spec, request), spec.approvedDigest);
  return { nodes: nodeIndex, features: features.size, cases: caseIndex, images: files.length };
}
