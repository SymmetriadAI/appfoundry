// Run from the AppFoundry checkout with a path to the extracted pilot.
// Writes only JSON to stdout. Restrict the demo to the approval profile.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { galleryPilot } from '../../lib/gallery-pilot.mjs';
import { traceRequirements } from '../../lib/requirements.mjs';
import { compileScenarios } from '../../lib/scenario-plan.mjs';

const { brief } = galleryPilot('toc');
const run = { id: 'yingji-approval', mode: 'new', platforms: ['web'], protocolVersion: 16 };
const acceptance = JSON.parse(await readFile(join(process.argv[2], '.appfoundry/acceptance.json')));
const report = traceRequirements(brief, run, acceptance);
const rows = report.rows.filter(r => r.rule.profile === 'follow-approval');
const cases = acceptance.cases.filter(c => rows.some(row => row.caseIds.includes(c.id)));
const plan = compileScenarios(run, brief, { rows }, { cases });
plan.scenarios = plan.scenarios.filter(s => s.input.profile === 'follow-approval');
assert.equal(plan.scenarios.filter(s => s.layer === 'web-e2e').length, 21);
assert.equal(plan.scenarios.filter(s => s.layer === 'backend').length, 72);
console.log(JSON.stringify(plan));
