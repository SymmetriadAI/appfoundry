import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { within } from '../stage-files.mjs';
import { load } from 'js-yaml';

export const upstream = resolve('test-results/arc-upstream');
export const repository = 'https://github.com/code-philia/arc-bench.git';
export const revision = '09d8bda5687f08afb349664c13133814a6b2e6ae';
export const applications = ['12306', 'ctrip', 'prestashop', 'stackoverflow', 'bookstack', 'keep'];

function git(...args) {
  return execFileSync('git', args, { cwd: upstream, encoding: 'utf8', maxBuffer: 8_000_000 }).trim();
}

// The checkout is a local cache. Verify the working bytes, including ignored or
// modified test helpers, before asking Node to import any benchmark modules.
export function verifyUpstream() {
  assert(existsSync(join(upstream, '.git')), 'Run npm run eval:arc -- setup first.');
  assert.equal(git('rev-parse', 'HEAD'), revision, 'Unexpected ARC-Bench revision');
  const tree = new Set();
  for (const line of git('ls-tree', '-r', revision).split('\n')) {
    const [info, path] = line.split('\t');
    tree.add(path);
    if (!/^(package(-lock)?\.json|playwright\.config\.cjs|arc-bench\/[^/]+\/(requirements\/requirements\.yaml|tests\/.+))$/.test(path)) continue;
    const local = join(upstream, path);
    assert(lstatSync(local).isFile(), path);
    const bytes = readFileSync(local);
    const hash = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(hash, info.split(' ')[2], 'Modified benchmark file: ' + path);
  }
  assert.equal(git('ls-files', '--others', '--', 'arc-bench'), '', 'Untracked benchmark inputs');
  return tree;
}

export function install() {
  if (!existsSync(upstream)) {
    execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', repository, upstream], { stdio: 'inherit' });
    git('sparse-checkout', 'set', '--no-cone', '/*', '!/*/', '/arc-bench/*/requirements/requirements.yaml', '/arc-bench/*/tests/');
    git('checkout', '--detach', revision);
  }
  verifyUpstream();
  if (git('config', '--default', 'false', '--bool', 'core.sparseCheckout') === 'true') {
    git('sparse-checkout', 'add', '/arc-bench/*/requirements/reference/');
  }
  const options = { cwd: upstream, stdio: 'inherit' };
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org', '--replace-registry-host=always'], options);
  execFileSync(process.execPath, ['node_modules/playwright/cli.js', 'install', 'chromium', '--only-shell'], options);
}

export function readTask(app) {
  assert(applications.includes(app), 'Unknown ARC-Bench task');
  return load(readFileSync(join(upstream, 'arc-bench', app, 'requirements/requirements.yaml'), 'utf8'));
}

// The authoring path never opens scoring code. Check the bytes used for
// parsing and copying, including images missing from older sparse checkouts.
export async function readAuthorInputs(app) {
  assert(applications.includes(app), 'Unknown ARC-Bench task');
  assert.equal(git('rev-parse', 'HEAD'), revision, 'Unexpected ARC-Bench revision');
  const prefix = 'arc-bench/' + app + '/requirements/';
  const files = new Map();
  for (const line of git('ls-tree', '-r', revision, '--', prefix).split('\n')) {
    const [info, path] = line.split('\t');
    if (info.startsWith('100644 blob ')) files.set(path, info.split(' ')[2]);
  }
  async function verified(name) {
    const path = prefix + name;
    assert(files.has(path), 'Unknown author input: ' + name);
    assert(existsSync(join(upstream, path)), 'Missing ' + name + '. Run npm run eval:arc -- setup.');
    const bytes = await readFile(await within(upstream, path, { maxBytes: 16 * 1024 * 1024 }));
    const hash = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(hash, files.get(path), 'Modified author input: ' + name);
    return bytes;
  }
  const yaml = await verified('requirements.yaml');
  const doc = load(yaml.toString('utf8'));
  catalog(app, doc, files);
  const images = new Map();
  async function visit(node) {
    for (const { reference } of node.description.image ?? []) {
      assert(/^reference\/[A-Za-z0-9_.-]+\.(?:png|jpe?g|webp)$/.test(reference), reference);
      if (!images.has(reference)) images.set(reference, await verified(reference));
    }
    for (const child of node.children) await visit(child);
  }
  await visit(doc);
  return { app, doc, images, revision, yamlSha256: createHash('sha256').update(yaml).digest('hex') };
}

function unique(items, field) {
  const values = new Set(items.map(item => item[field]));
  assert.equal(values.size, items.length, 'Duplicate ' + field);
  return values;
}

export function catalog(app, doc, tree) {
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const nodes = flatten(doc);
  const ids = unique(nodes, 'id');
  const images = nodes.flatMap(n => n.description.image ?? []);
  const imageIds = new Set(images.map(i => i.id));
  for (const img of images) assert(tree.has('arc-bench/' + app + '/requirements/' + img.reference), img.reference);
  const cases = [];
  for (const node of nodes) {
    assert.equal(node.children.length === 0, node.scenarios.length > 0, node.id);
    for (const scenario of node.scenarios) {
      assert(scenario.id.startsWith('SCN-' + node.id + '-'), scenario.id);
      assert(scenario.steps.length, scenario.id);
      for (const step of scenario.steps) {
        for (const key of ['Given', 'When', 'Then']) assert(step[key]?.trim(), step.id + '/' + key);
        for (const ref of step.references ?? []) {
          const match = /^\\ref\[(image|requirement)\]\(([^)]+)\)$/.exec(ref);
          assert(match && (match[1] === 'image' ? imageIds : ids).has(match[2]), ref);
        }
      }
      cases.push({ id: scenario.id, requirement: node.id, title: node.id + ': ' + scenario.name });
    }
  }
  unique(cases, 'id');
  unique(cases, 'title');
  return { app, nodes: nodes.length, leaves: nodes.filter(n => !n.children.length).length,
    referencePaths: new Set(images.map(i => i.reference)).size, cases };
}
