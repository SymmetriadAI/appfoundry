import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import postcss from 'postcss';
import { usesWebTasks } from './catalog.mjs';
import { assert, fileExists, isSlug, paths, readJSON, within } from './stage-files.mjs';

export const visualAdapter = 'tests/appfoundry/visual-repair.mjs';
export const visualProbeFiles = [paths.visualRunner, paths.readability, paths.motionAudit, paths.featureProbe];
export const canRepairViews = run => run.protocolVersion >= 34 && usesWebTasks(run);
const stylesheet = page => page.file.replace(/\.jsx$/, '.repair.css');
const scope = id => '([data-af-page="' + id + '"])';

// Authorization comes only from the worker's preceding independent review.
// Project files, model feedback and optional suggestions cannot grant it.
export function visualBlockers(run, images = []) {
  const report = run.verification;
  if (!canRepairViews(run) || report?.passed !== false || !report.webRevision ||
      report.webRevision.planDigest !== run.planDigest) return [];
  const failedProbe = report.evidence.some(check => check.kind === 'visual-repair' && !check.passed);
  if (!failedProbe && (!report.commandsPassed || report.review?.passed !== false)) return [];
  const shots = [...images, ...report.evidence.flatMap(check => check.kind === 'web-e2e' ? check.snapshots ?? [] : [])];
  return report.webRevision.pages.flatMap(page => {
    const criteria = failedProbe ? page.visualRepair?.criteria ?? [] : report.review.findings.filter(finding => {
      if (finding.kind !== 'ui') return false;
      if (finding.screenshotPath) return shots.some(shot => shot.path === finding.screenshotPath && shot.pageId === page.id);
      return [page.file, page.source, stylesheet(page)].includes(finding.evidencePath);
    }).map(finding => finding.criterionId);
    return criteria.length ? [{ id: page.id, file: page.file, previous: page.shipping, criteria: [...new Set(criteria)],
      stylesheet: stylesheet(page), scope: '@scope ' + scope(page.id) }] : [];
  });
}

export const repairGuide = 'For cited UI blockers you may repair the listed shipping JSX and import its optional sibling <id>.repair.css with a literal side-effect import on its own line. In that file put all rules inside the one exact @scope block shown, with only media, supports and container conditions inside. Do not edit theme.css, shared components or frozen references. For repaired pages also supply ' + visualAdapter + ' exporting async openVisual({pageId,route,locale,viewport,reducedMotion}) returning {page,close} and optional shutdown(). Use a fresh isolated Playwright context with the requested viewport, locale (zh-CN or en) and reducedMotion (reduce or no-preference) before visiting the real shipping route and reaching the reviewed state. Share real setup with the existing browser tests. No substitute markup, response overrides or injected styles. The worker checks readability and motion, then an independent reviewer compares both widths and languages.';

async function inspectStyle(cwd, page, file) {
  const css = await readFile(await within(cwd, file, { maxBytes: 32_000 }), 'utf8');
  const rules = postcss.parse(css, { from: undefined });
  const blocks = rules.nodes.filter(node => node.type !== 'comment');
  const [root] = blocks;
  assert(blocks.length === 1 && root.type === 'atrule' && root.name === 'scope' &&
    root.params === scope(page.id) && root.nodes?.length, 'Expected one page scope in ' + file);
  root.walkAtRules(rule => assert(['media', 'supports', 'container'].includes(rule.name), 'Unsupported repair rule in ' + file));
  const source = await readFile(await within(cwd, page.file, { maxBytes: 1_000_000 }), 'utf8');
  const lines = source.split('\n').map(line => line.trim().replace(/;$/, ''));
  assert(['"', "'"].some(q => lines.includes('import ' + q + './' + posix.basename(file) + q)), 'Import the scoped repair in ' + page.file);
  return { file, digest: createHash('sha256').update(css).digest('hex') };
}

export async function bindVisualRepairs(cwd, run, pages, catalog) {
  if (!canRepairViews(run)) return;
  const { images } = await readJSON(cwd, paths.prototypeIndex);
  const blockers = visualBlockers(run, images);
  for (const page of pages) {
    const permit = blockers.find(item => item.id === page.id && item.file === page.file);
    const previous = run.verification?.webRevision?.pages.find(item => item.id === page.id) ??
      run.webBaseline?.revisions.find(item => item.id === page.id);
    const prior = previous?.visualRepair;
    const file = stylesheet(page);
    const present = await fileExists(cwd, file);
    if (present || prior?.style) {
      assert(permit || prior?.style, 'No blocking UI finding authorizes ' + file);
      const style = present && await inspectStyle(cwd, page, file);
      assert(permit || (style && style.digest === prior.style.digest && file === prior.style.file),
        'Unreviewed visual repair changed: ' + file);
      if (style) page.visualRepair = { ...(prior ?? {}), style };
    }
    if (permit && (page.shipping !== permit.previous || prior?.style?.digest !== page.visualRepair?.style?.digest)) {
      page.visualRepair = { criteria: permit.criteria, previous: permit.previous,
        ...(catalog.some(p => p.id === page.id && p.surface === 'landing') && { tablet: true }),
        ...(page.visualRepair?.style && { style: page.visualRepair.style }) };
    } else if (prior) page.visualRepair = prior;
  }
}

export function visualCheck(pages = []) {
  const ids = pages.filter(page => page.visualRepair).map(page => page.id);
  if (!ids.length) return;
  assert(ids.every(isSlug) && new Set(ids).size === ids.length, 'Invalid visual repair pages.');
  const token = randomBytes(16).toString('hex');
  const views = repairViews(pages);
  return { id: 'web-visual-repair', kind: 'visual-repair', cwd: '.', requiresBrowser: true,
    args: [paths.visualRunner, token, ...ids], coverage: { token, views } };
}

function repairViews(pages = []) {
  return pages.filter(page => page.visualRepair).flatMap(({ id, visualRepair }) =>
    ['zh', 'en'].flatMap(locale => (visualRepair.tablet ? ['desktop', 'narrow', 'tablet'] : ['desktop', 'narrow'])
      .map(viewport => ({ id, locale, viewport }))));
}

export function assertVisualMeasurements(pages, evidence = []) {
  const expected = repairViews(pages);
  const jobs = evidence.filter(item => item.kind === 'visual-repair');
  assert(jobs.length === Number(expected.length > 0), 'Missing or extra visual repair check.');
  if (!expected.length) return;
  const [{ passed, repairs }] = jobs;
  assert(passed && repairs?.length === expected.length && expected.every(({ id, locale, viewport }, i) =>
    repairs[i].id === id && repairs[i].locale === locale && repairs[i].viewport === viewport &&
    Number.isSafeInteger(repairs[i].samples) && repairs[i].samples > 0), 'Incomplete visual repair coverage.');
}

export async function visualResults(cwd, { token, views }) {
  const report = await readJSON(cwd, 'test-results/appfoundry/visual-' + token + '.json', 2_000_000);
  assert(report.token === token && Array.isArray(report.views) && report.views.length === views.length, 'Missing or stale visual repair evidence.');
  return views.map(({ id, locale, viewport }, index) => {
    const item = report.views[index];
    const counts = [item.readability, item.normal, item.reduced];
    assert(item.id === id && item.locale === locale && item.viewport === viewport &&
      counts.every(c => Number.isSafeInteger(c.errors) && c.errors >= 0 && Number.isSafeInteger(c.warnings) && c.warnings >= 0) &&
      Number.isSafeInteger(item.readability.samples) && item.readability.samples > 0 &&
      item.normal.reducedMotion === false && item.reduced.reducedMotion === true,
    'Invalid visual repair observation for ' + id);
    const failed = counts.find(c => c.errors);
    assert(!failed, [id, locale, viewport, failed?.firstError ?? 'Visual audit failed'].join(' / '));
    return { id, locale, viewport, samples: item.readability.samples, warnings: counts.reduce((sum, c) => sum + c.warnings, 0) };
  });
}
