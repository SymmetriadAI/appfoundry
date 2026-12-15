import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentDigest } from '../lib/assurance.mjs';
import { CURRENT_PROTOCOL_VERSION } from '../lib/catalog.mjs';
import { createController } from '../lib/engine.mjs';
import { moduleManifest } from '../lib/module-handoff.mjs';
import { paths, readJSON } from '../lib/stage-files.mjs';
import { verifyFreeze } from '../lib/stage-plan.mjs';
import { galleryPilot } from '../lib/gallery-pilot.mjs';
import { preparePlan } from './plan-fixture.mjs';

export async function freezePackages(t, market, select) {
  const root = await mkdtemp(join(tmpdir(), 'af-packages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.appfoundry'));
  const input = galleryPilot(market, undefined, { shareLinks: true });
  const { brief, productMarkdown, platforms } = input;
  const { modulePlan, readyForReview, ruleCoverage } = await createController().assess_requirements(input);
  if (!readyForReview || ruleCoverage.missing !== 0) throw new Error('Invalid gallery specification');
  const run = { id: 'packages', market, platforms, mode: 'new', modulePlan, protocolVersion: CURRENT_PROTOCOL_VERSION,
    requirementsPolicy: 2, requirements: { version: 2 },
    specification: { materialized: contentDigest({ brief, productMarkdown }) } };
  await writeFile(join(root, paths.product), productMarkdown);
  await writeFile(join(root, paths.brief), JSON.stringify(brief));
  const moduleBindings = modulePlan.modules.map(mod => ({ id: mod.id, entry: 'service.mjs', source: 'existing',
    reason: mod.provider, ...select(mod) })).reverse();
  run.planDigest = await preparePlan(root, run, { moduleBindings });
  await verifyFreeze(root, run);
  return { root, run, manifest: await readJSON(root, moduleManifest), plan: await readJSON(root, paths.scenarioPlan) };
}
