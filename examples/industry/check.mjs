// node examples/industry/check.mjs tob|toc /path/to/installed/pilot [--compare-generations]
// Read-only input. Run a targeted baseline and one mutation in a temporary copy.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { galleryPilot } from '../../lib/gallery-pilot.mjs';
import { planModules } from '../../lib/product-modules.mjs';
import { traceRequirements } from '../../lib/requirements.mjs';
import { sealScenarios } from '../../lib/scenario-plan.mjs';
import { applicationChecks, compareMutation, compareScenarios, scenarioChecks } from '../../lib/scenario-checks.mjs';
import { paths, readJSON } from '../../lib/stage-files.mjs';

const [market, project, option] = process.argv.slice(2);
assert(!option || (market === 'toc' && option === '--compare-generations'), 'Unsupported pilot selection');
assert(['tob','toc'].includes(market) && project, 'Specify tob|toc and the installed gallery path');
const run = { id: 'pilot-' + market, mode: 'new', platforms: ['web'], market,
  protocolVersion: 17, requirementsPolicy: 2 };
const { brief } = galleryPilot(market);
run.modulePlan = planModules(brief, run);
const acceptance = await readJSON(project, '.appfoundry/acceptance.json');
const requirements = traceRequirements(brief, run, acceptance);
const cwd = await mkdtemp(join(tmpdir(), 'af-gallery-'));
async function invoke(spec) {
  const start = Date.now();
  await promisify(execFile)(process.execPath, spec.args, { cwd, timeout: 60000 });
  return Date.now() - start;
}
try {
  const dirs = ['apps','scripts','appfoundry-kit','supabase/migrations', ...(market === 'tob' ? ['shared'] : [])];
  for (const dir of dirs) await cp(join(project, dir), join(cwd,dir),
    { recursive: true, filter: file => basename(file) !== 'node_modules' });
  await symlink(resolve(project, 'node_modules'), join(cwd, 'node_modules'), 'dir');
  await mkdir(join(cwd, '.appfoundry'));
  await mkdir(join(cwd, 'tests/appfoundry'), { recursive: true });
  await sealScenarios(cwd, run, brief, { requirements, acceptance });
  const plan = await readJSON(cwd, paths.scenarioPlan);
  assert.equal(plan.mutationTargets.length, 1);
  const [{ scenarioId }] = plan.mutationTargets;
  const team = market === 'tob';
  const selection = [team ? 'revoked-member-link' : 'current-follow-approval'];
  if (option) selection.push('stale-follow-approval');
  plan.scenarios = selection.map(id => {
    const matches = plan.scenarios.filter(s => s.rules?.includes('flow:' + id));
    assert.equal(matches.length, 1, 'Expected one frozen scenario for ' + id);
    return matches[0];
  });
  assert.equal(plan.scenarios[0].id, scenarioId);
  await copyFile(new URL(team ? './guangyu.mjs' : '../yingji/follow-approval.mjs', import.meta.url),
    join(cwd, 'tests/appfoundry', team ? 'web-e2e.mjs' : 'follow-approval.mjs'));
  const binding = team ? { scenarioId, fact: 'bytes', action: 'admin-removes-reader', operator: 'negate',
    file: 'apps/api/src/organization.mjs', expression: "row.status === 'active'" } :
    { scenarioId, fact: 'notices', operator: 'negate', file: 'apps/api/src/social.mjs', expression: "row.state === 'pending'" };
  const manifest = { checks: [], applicationMutations: [binding] };
  await writeFile(join(cwd, paths.checks), JSON.stringify(manifest));
  await writeFile(join(cwd, paths.scenarioPlan), JSON.stringify(plan));
  const [baseline] = await scenarioChecks(cwd, run);
  const [probe] = await applicationChecks(cwd, run, manifest);
  const baselineMs = await invoke(baseline);
  const result = compareScenarios(baseline.coverage, await readJSON(cwd, baseline.coverage.path));
  assert.deepEqual(result.passed, plan.scenarios.map(s => s.id));
  const mutationMs = await invoke(probe);
  const mutation = compareMutation(probe, await readJSON(cwd, probe.path));
  assert.equal(mutation.status, 'killed');
  const { layer, input, expect } = plan.scenarios[0];
  const flows = plan.scenarios.map(({ id, input, expect }, i) => ({ flow: selection[i], scenarioId: id, input, expect }));
  console.log(JSON.stringify({ market, industry: requirements.industry, flows, layer, input, expect,
    baseline: result, mutation, baselineMs, mutationMs }, null, 2));
} finally { await rm(cwd, { force: true, recursive: true }); }
