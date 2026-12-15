import { createHash } from 'node:crypto';
import { assert, paths } from './stage-files.mjs';
import { readCommittedFile } from './workspace.mjs';
import { assertVisualMeasurements } from './visual-repair.mjs';

const digest = source => source && createHash('sha256').update(source).digest('hex');

export function trialRecipe({ id, actor, owner, steps, ...trial }) {
  return { ...trial, steps: steps.map(({ route, ...op }) => op) };
}

// Read from the pinned import, even after the new run starts replacing its
// planning files. Historical trials describe regressions, never new grants.
export async function readWebBaseline(cwd, commit) {
  const read = path => readCommittedFile(cwd, commit, path);
  const data = await read(paths.webCompositions);
  if (!data) return;
  const [manifest, report, recipes, index] = await Promise.all([
    paths.freeze, paths.verification, paths.webTrials, paths.prototypeIndex,
  ].map(read));
  const verified = report && JSON.parse(report);
  const history = verified?.webRevision;
  assert(verified?.passed && verified.review?.passed && history?.version === 1 &&
    manifest && digest(manifest) === history.planDigest, 'Missing or unverified Web task baseline.');
  const freeze = JSON.parse(manifest);
  const plan = JSON.parse(data);
  assert(freeze.version === 1 && plan.version === 1 && plan.runId === freeze.runId && plan.inputs === history.inputs &&
    recipes && index && [[paths.webCompositions, data], [paths.webTrials, recipes], [paths.prototypeIndex, index]]
      .every(([name, source]) => digest(source) === freeze.files[name]), 'Imported Web task plan changed after review.');
  const trials = JSON.parse(recipes);
  assert(trials.version === 1 && trials.inputs === plan.inputs &&
    history.trials.length === trials.trials.length && history.trials.every((id, i) => trials.trials[i].id === id),
  'Imported Web task evidence is incomplete.');
  assertVisualMeasurements(history.pages, verified.evidence);
  const revisions = history.pages.filter(page => page.changed);
  for (const page of revisions) {
    assert(page.approved === freeze.files[page.source] && page.shipping !== page.approved &&
      verified.review.revisionReview?.some(item => item.id === page.id && item.blocker === false),
    'Unreviewed imported page ' + page.id);
    const style = page.visualRepair?.style;
    if (style) assert(style.file === page.file.replace(/\.jsx$/, '.repair.css') && digest(await read(style.file)) === style.digest,
      'Reviewed repair stylesheet changed for ' + page.id);
  }
  return { plan, trials: trials.trials, revisions };
}
