// Contract-only tests supply the prototype outputs as inputs. Browser tests
// exercise actual rendering, task playback, judging, assembly and revisions.
import sharp from 'sharp';
import { contentDigest } from '../lib/assurance.mjs';
import { rankDesigns } from '../lib/design-ranking.mjs';
import { ballot } from './audience-ballot.mjs';
import { sizes, studioInput } from '../lib/audition-playback.mjs';
import { auditionNodes, framePath, publishAuditions, saveBytes, sourceFor, sourcePath } from '../lib/audition-proof.mjs';

export async function prepareComparisons(cwd, run, catalog, plan, assignments) {
  run.webTasks = { inputs: plan.inputs, trialDigest: contentDigest(assignments), trialIds: assignments.trials.map(t => t.id) };
  if (!assignments.trials.length) return;
  const studio = await studioInput({ cwd, catalog });
  const files = new Map();
  const images = await Promise.all(['#002244', '#eeeeff'].map(background =>
    sharp({ create: { width: 16, height: 16, channels: 3, background } }).webp().toBuffer()));
  const grade = { clarity: 4, continuity: 4, craft: 4, desktop: 'Gallery', narrow: 'List', blocker: '' };
  const decision = { distinct: true, winner: 'first', first: grade, second: grade, comparison: 'Clearer upload form.' };
  const groups = auditionNodes(plan, assignments).map(({ id, slot, group, trials, tasks, compete }) => {
    const result = label => {
      const source = sourceFor(group, studio.views);
      if (label === 'second') source.css = 'main { display: grid }';
      const observations = trials.flatMap(trial => sizes.map(({ width }) =>
        ({ id: trial.id, width, steps: trial.steps.length, records: Boolean(trial.record), ...(trial.record && { reordered: true }) })));
      observations.forEach((item, index) => {
        item.evidence = saveBytes(files, framePath(slot, label, index), images[Number(label === 'second')]);
      });
      return { observations, journeys: [], digest: contentDigest(source),
        ...(label !== 'final' && { source: saveBytes(files, sourcePath(slot, label), Buffer.from(JSON.stringify(source))) }) };
    };
    if (!compete) return { id, mode: 'replay', candidates: [], final: result('final') };
    const labels = ['first', 'second'];
    const markets = [...new Set(tasks.map(t => t.market).filter(Boolean))];
    return { id, winner: 'first', decision: markets.length ? rankDesigns(labels, tasks, ballot(labels, markets)) : decision,
      candidates: [result('first'), result('second')], final: result('final') };
  });
  const report = { version: 1, runId: plan.runId, inputs: plan.inputs, trials: contentDigest(assignments),
    baseline: studio.hashes, groups, approved: studio.hashes };
  const capture = { artifacts: [], checkpointPaths: [] };
  const published = await publishAuditions({ cwd, webTasks: plan, webTrials: assignments }, report, files, capture);
  Object.assign(run.webTasks, published);
}
