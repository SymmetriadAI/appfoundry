import { contentDigest } from './assurance.mjs';
import { safeDiagnostic } from './codex.mjs';
import { assert, describes, fingerprint, parseIds, paths, readJSON, trackedPaths } from './stage-files.mjs';
import { assertVisualMeasurements } from './visual-repair.mjs';

async function productDigest(cwd) {
  // Check the whole tracked product, including routers, storage, dependency
  // locks and test adapters. A wrapper can change behavior without editing JSX.
  const names = (await trackedPaths(cwd)).filter(name => !name.startsWith('.appfoundry/')).sort();
  const hashes = [];
  for (let i = 0; i < names.length; i += 32) hashes.push(...await fingerprint(cwd, names.slice(i, i + 32)));
  return contentDigest(hashes);
}

export async function webRevision(cwd, run, pages) {
  const plan = await readJSON(cwd, paths.webCompositions);
  const assignments = await readJSON(cwd, paths.webTrials);
  assert(plan.inputs === run.webTasks?.inputs && contentDigest(assignments) === run.webTasks?.trialDigest,
    'Cannot verify a different Web task plan.');
  assert(pages.length && plan.tasks.every(t => t.pageIds.every(id => pages.some(page => page.id === id))),
    'Missing shipping Web page.');
  return {
    version: 1, planDigest: run.planDigest, inputs: plan.inputs, product: await productDigest(cwd),
    trials: assignments.trials.map(t => t.id),
    pages: pages.map(page => {
      const tasks = plan.tasks.filter(t => t.pageIds.includes(page.id));
      const owners = plan.groups.filter(g => g.pageIds.includes(page.id));
      assert(owners.length === 1, 'Missing or ambiguous page owner.');
      return { ...page, owner: owners[0].id, taskIds: tasks.map(t => t.id),
        roles: [...new Set(tasks.flatMap(t => t.roles))],
        trials: assignments.trials.filter(t => t.owner === owners[0].id).map(t => t.id) };
    }),
  };
}

export async function assertWebRevision(cwd, expected) {
  assert(expected?.version === 1 && expected.product === await productDigest(cwd),
    'The product changed after Web verification started.');
}

export function validateLiveTrials(revision, evidence) {
  assertVisualMeasurements(revision.pages, evidence);
  const jobs = evidence.filter(row => row.kind === 'web-task');
  assert(jobs.length === Number(revision.trials.length > 0), 'Missing or extra task execution.');
  if (!jobs.length) return;
  const expected = new Set(revision.trials.flatMap(id => [id + '/1440', id + '/390']));
  assert(jobs[0].passed && jobs[0].tasks?.every(t =>
    t.passed && (!t.records || t.reordered === true) && expected.delete(t.id + '/' + t.width)) && !expected.size, 'Incomplete live task evidence.');
}

export function changedPages(report) {
  return (report.webRevision?.pages ?? []).filter(page => page.changed || page.visualRepair);
}

export function reviewRevisions(base, pages, screenshots) {
  if (!pages.length) return base;
  for (const page of pages) {
    for (const locale of ['zh', 'en']) for (const viewport of ['desktop', 'narrow']) {
      for (const source of ['frozen-prototype', 'web-e2e']) {
        assert(screenshots.some(shot => shot.source === source && shot.pageId === page.id &&
          shot.locale === locale && shot.viewport === viewport), 'Unpaired revision screenshot for ' + page.id);
      }
    }
  }
  const items = {
    type: 'object', additionalProperties: false, required: ['id', 'desktop', 'narrow', 'behavior', 'blocker'],
    properties: { id: { type: 'string', enum: pages.map(page => page.id) }, desktop: { type: 'string' },
      narrow: { type: 'string' }, behavior: { type: 'string' }, blocker: { type: 'boolean' } },
  };
  return { ...base, required: [...base.required, 'revisionReview'],
    properties: { ...base.properties, revisionReview: { type: 'array', items } } };
}

export function validateRevisionReview(pages, entries, findings, screenshots) {
  const ids = parseIds(entries, 'React revision review');
  assert(ids.size === pages.length && pages.every(page => ids.has(page.id)),
    'Review each revised Web page exactly once.');
  return entries.map(({ id, desktop, narrow, behavior, blocker }) => {
    const page = pages.find(p => p.id === id);
    assert([desktop, narrow, behavior].every(describes) && typeof blocker === 'boolean',
      'Missing live comparison for ' + id);
    assert(!blocker || findings.some(f => f.evidencePath === page.file ||
      screenshots.some(s => s.pageId === id && s.path === f.screenshotPath)), 'Revision blocker needs page evidence.');
    const clean = text => safeDiagnostic(text).trim().slice(0, 1000);
    return { id, desktop: clean(desktop), narrow: clean(narrow), behavior: clean(behavior), blocker };
  });
}

export async function verifyDeliveryRevision(cwd, run, report, current) {
  const accepted = run.verification;
  const revision = report.webRevision;
  assert(accepted?.passed && accepted.review?.passed && accepted.webRevision && revision && revision.planDigest === run.planDigest &&
    contentDigest(revision) === contentDigest(accepted.webRevision) &&
    contentDigest(report.evidence) === contentDigest(accepted.evidence) &&
    contentDigest(current) === contentDigest(revision) && report.testedCommit === accepted.testedCommit,
  'Delivery needs the independently verified Web revision.');
  validateLiveTrials(revision, report.evidence);
  const changed = changedPages(report);
  if (changed.length) {
    const review = report.review.revisionReview;
    assert(review?.length === changed.length && accepted.review.revisionReview &&
      contentDigest(review) === contentDigest(accepted.review.revisionReview) &&
      changed.every(page => review.some(item => item.id === page.id && item.blocker === false)), 'Unreviewed shipping revision.');
  }
  await assertWebRevision(cwd, revision);
}
