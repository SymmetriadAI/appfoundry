import { contentDigest } from './assurance.mjs';
import { assert, paths, readJSON, replaceWorkerOutput } from './stage-files.mjs';
import { sceneShot } from './visual-board.mjs';
import { directions, widths } from './visual-render.mjs';

export const choiceFile = [paths.visualChoice, '已确认的视觉方向'];

// These fields are derived only from an already verified ballot. Keep the
// original scores and every rejected image available for inspection.
export function directionOptions(record) {
  const { decision, scenes = [record] } = record;
  return {
    recommended: decision.winner, comparison: decision.comparison,
    candidates: directions.map(id => {
      const { signature, blocker, nextSteps } = decision.reviews[id];
      const images = scenes.flatMap((_, i) => widths.map(width => sceneShot(i, id, width)));
      return { id, ...decision.totals[id], signature, blocker, nextSteps, images };
    }),
  };
}

function receipt(run) {
  const { choice, attempt, recommended, selectionDigest } = run.directionReview;
  assert(run.reviewGates?.includes('direction') && directions.includes(choice) &&
    selectionDigest && selectionDigest === run.webTasks?.selectionDigest, 'Stale visual approval.');
  return { version: 1, runId: run.id, attempt, selectionDigest, recommended, choice };
}

export async function saveDirection(cwd, run) {
  await replaceWorkerOutput(cwd, paths.visualChoice, JSON.stringify(receipt(run), null, 2) + '\n');
}

export async function selectedDirection(cwd, run, ranking) {
  if (!run.directionReview) return ranking;
  const approved = receipt(run);
  const { choice } = approved;
  assert(approved.recommended === ranking.winner && ranking.totals?.[choice]?.eligible &&
    contentDigest(await readJSON(cwd, paths.visualChoice)) === contentDigest(approved),
  'Missing, ineligible or altered visual approval.');
  const { signature, nextSteps } = ranking.reviews[choice];
  return { ...ranking, winner: choice, signature, nextSteps,
    comparison: 'The user chose ' + choice + '. Preserve that choice. Original comparison: ' + ranking.comparison };
}
