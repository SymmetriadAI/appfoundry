import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { catalog, readTask, revision, upstream, verifyUpstream } from './catalog.mjs';
import { summarize } from './runner.mjs';

const protocolFile = new URL('../../benchmarks/arc/ctrip/protocol.json', import.meta.url);

export async function verifyFlightStudy() {
  const data = await readFile(protocolFile);
  const hash = createHash('sha256').update(data).digest('hex');
  const protocol = JSON.parse(data);
  assert.equal(protocol.task, 'ctrip');
  assert.equal(protocol.revision, revision);
  const tree = verifyUpstream();
  for (const [path, objectId] of Object.entries(protocol.gitObjects)) {
    const oid = execFileSync('git', ['rev-parse', revision + ':' + path], { cwd: upstream, encoding: 'utf8' }).trim();
    assert.equal(oid, objectId, 'Changed benchmark input ' + path);
  }
  const doc = readTask('ctrip');
  const inventory = catalog('ctrip', doc, tree);
  const groups = doc.children.map((node, index) => ({ id: node.id, name: protocol.topics[index] }));
  assert.equal(protocol.topics.length, groups.length);
  assert.deepEqual({ groups: groups.length, leaves: inventory.leaves, scenarios: inventory.cases.length }, protocol.expected);
  return { hash, revision, groups, cases: inventory.cases };
}

// A single stuck prerequisite can affect many cases. Keep scenario-level
// evidence and avoid treating the count of failing cases as a defect count.
export function flightScore(study, result) {
  assert(!result.diagnostic && !result.applications.some(app => app.cases.some(row => row.aliases)),
    'Name diagnostics cannot be included in official scores');
  assert.equal(result.revision, study.revision);
  assert.equal(result.scope, 'ctrip');
  assert.equal(result.applications.length, 1);
  const [app] = result.applications;
  assert.equal(app.app, 'ctrip');
  assert.deepEqual(app.cases.map(({ id, title, requirement }) => ({ id, title, requirement })), study.cases);
  const grouped = new Map(study.groups.map(g => [g.id, []]));
  for (const row of app.cases) {
    assert(['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].includes(row.status), row.id);
    const root = row.requirement.split('.')[0];
    assert(grouped.has(root), row.id);
    grouped.get(root).push(row);
  }
  const groups = study.groups.map(group => {
    const rows = grouped.get(group.id);
    assert(rows.length, group.id);
    return { ...group, ...summarize(rows) };
  });
  const totals = summarize(app.cases);
  const cases = app.cases.map(({ id, requirement, status, ms, file, line }) => ({ id, requirement, status, ms, file, line }));
  return { protocol: study.hash, revision: study.revision, totals, groups, cases };
}

// Mapping is evaluator-authored. A link is a scope observation only. Even
// linked leaves need every external scenario to pass for implementation credit.
export function flightTrace(study, score, productMarkdown, mapping) {
  assert.equal(score.protocol, study.hash);
  assert.equal(score.revision, study.revision);
  assert.deepEqual(score.cases.map(({ id, requirement }) => ({ id, requirement })),
    study.cases.map(({ id, requirement }) => ({ id, requirement })));
  const features = new Set([...productMarkdown.matchAll(/^- ([a-z0-9-]+) — /gm)].map(m => m[1]));
  const ids = new Set(study.cases.map(c => c.requirement));
  for (const [id, entry] of Object.entries(mapping)) {
    assert(ids.has(id), 'Unknown requirement ' + id);
    assert(Array.isArray(entry) && entry.length >= 2 && entry.at(-1).trim(), id);
    for (const key of entry.slice(0, -1)) assert(features.has(key), 'Unknown feature ' + key);
  }
  const rows = [...ids].map(requirement => {
    const entry = mapping[requirement];
    const cases = score.cases.filter(c => c.requirement === requirement);
    const { passed, total, timedOut, failed, unrun } = summarize(cases);
    return { requirement, features: entry?.slice(0, -1) ?? [], note: entry?.at(-1) ?? null,
      total, passed, timedOut, failed, unrun };
  });
  const byLink = linked => summarize(score.cases.filter(c => Object.hasOwn(mapping, c.requirement) === linked));
  return { linked: byLink(true), unlinked: byLink(false), rows };
}
