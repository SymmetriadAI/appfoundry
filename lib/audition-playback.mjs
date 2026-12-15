import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { contentDigest } from './assurance.mjs';
import { launchChromium } from './browser-host.mjs';
import { matchesRoute } from './feature-probe.mjs';
import { productSlices } from './product-slices.mjs';
import { openPreview, reactComponents, reactPage, reactStyles, readComponents } from './react-prototype.mjs';
import { brandLogoReference, visualAssetReference } from './stage-brand-logo.mjs';
import { assert, fingerprint, MAX_STAGE_IMAGE_BYTES, paths, readJSON, within } from './stage-files.mjs';
import { MAX_ARTIFACT_BYTES } from './store.mjs';
import { prepareJourneyPreview, preparePreview, readViews } from './task-preview.mjs';
import { replayJourney } from './web-journey-runner.mjs';
import { reorderedTrial, replayTrial } from './web-trial-runner.mjs';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

export async function studioInput({ cwd, catalog }) {
  const pages = catalog.pages.filter(page => page.platform === 'web');
  const index = await readJSON(cwd, paths.prototypeIndex);
  const hasComponents = index.supportFiles?.includes(reactComponents);
  const slices = productSlices(pages);
  const media = [...(index.visualAssets ?? []).map(item => [visualAssetReference(item.id), item.path]),
    ...(index.logo ? [[brandLogoReference, index.logo.path]] : [])];
  const sources = [paths.tokens, paths.pages, paths.webTrials, paths.webCompositions,
    ...pages.map(p => reactPage(p.id)), reactStyles, paths.prototype + '/_tokens.css', ...slices.map(s => s.source),
    ...(hasComponents ? [reactComponents] : []), ...media.map(([, path]) => path)];
  const hashes = Object.fromEntries(await fingerprint(cwd, sources));
  const views = await readViews(cwd, pages);
  const assets = new Map();
  for (const [id, path] of media) assets.set(id, await readFile(await within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES })));
  const css = await readFile(await within(cwd, paths.prototype + '/_tokens.css'), 'utf8');
  const styles = await readFile(await within(cwd, reactStyles), 'utf8');
  for (const s of slices) s.jsx = await readFile(await within(cwd, s.source, { maxBytes: 1_000_000 }), 'utf8');
  return { pages, slices, views, assets, css, styles, hashes,
    ...(hasComponents && { components: await readComponents(cwd) }) };
}

export async function withBrowser(signal, perform) {
  signal?.throwIfAborted();
  const browser = await launchChromium();
  const stop = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    signal?.throwIfAborted();
    return await perform(browser);
  } finally {
    signal?.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }
}

async function frame(page, pages) {
  await page.evaluate(async () => {
    await globalThis.document.fonts.ready;
    await new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done)));
  });
  const visible = await page.evaluate(() => {
    const { document, innerWidth } = globalThis;
    const roots = [...document.querySelectorAll('[data-af-page]')].filter(node =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    return { ids: roots.map(root => root.dataset.afPage), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  assert(!visible.overflow, 'Task view overflows the viewport.');
  assert(visible.ids.length === 1 && pages.some(p => p.id === visible.ids[0] && matchesRoute(p.route, page.url())),
    'Each task view needs one visible data-af-page root matching the current route.');
  return page.screenshot({ animations: 'disabled', caret: 'hide', timeout: 6000 });
}

// Each sheet preserves the entire viewport, in chronological order. No text
// supplied by a candidate is included in the filename or judge instructions.
export async function trialSheet(frames, { width, height }) {
  const canvas = { width, height: height * frames.length, channels: 3, background: '#fff' };
  const sheet = sharp({ create: canvas }).composite(frames.map((input, index) =>
    ({ input, left: 0, top: height * index })));
  // Compress from the original frames on each attempt. The judge and the
  // console must see identical, full-size evidence even for dense imagery.
  for (const quality of [90, 85, 80, 70, 60]) {
    const bytes = await sheet.clone().webp({ quality }).toBuffer();
    if (bytes.length <= MAX_ARTIFACT_BYTES) return bytes;
  }
  throw Error('Task comparison exceeds the artifact limit.');
}

export async function playCandidate({ browser, studio, plan, group, trials, source, signal, save }) {
  const { pages, assets, slices } = studio;
  const views = new Map(studio.views);
  for (const { pageId, jsx } of source.pages) views.set(pageId, jsx);
  const catalog = { pages };
  const options = { plan, catalog, views, slices, components: studio.components };
  const observations = [], journeys = [];
  const resources = { css: studio.css + '\n' + source.css, assets };
  async function run(prepared, viewport, locale, play) {
    signal?.throwIfAborted();
    const session = await openPreview(browser, { ...resources, ...prepared, viewport, locale });
    const stop = () => { void session.context.close().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      await session.load();
      const result = await play(session);
      session.check();
      return result;
    } finally {
      signal?.removeEventListener('abort', stop);
      await session.context.close().catch(() => {});
    }
  }
  for (const trial of trials) {
    const prepared = await preparePreview({ ...options, trial });
    const reordered = trial.record && reorderedTrial(trial);
    const repeat = reordered && await preparePreview({ ...options, trial: reordered });
    for (const viewport of sizes) {
      const frames = [];
      const result = await run(prepared, viewport, trial.locale, session =>
        replayTrial(session, trial, async page => { frames.push(await frame(page, pages)); }));
      assert(frames.length === 3, 'Expected initial, intermediate and result views.');
      if (repeat) {
        try {
          await run(repeat, viewport, trial.locale, session => replayTrial(session, reordered));
        } catch (error) {
          signal?.throwIfAborted();
          throw new Error('After reordering the initial records, ' + error.message, { cause: error });
        }
        result.reordered = true;
      }
      const evidence = save && await save(observations.length, await trialSheet(frames, viewport));
      observations.push({ ...result, width: viewport.width, evidence });
    }
  }
  // Signed paths have their own data and contexts. Run through reload,
  // navigation and object observations, including checks beyond the trial.
  for (const path of plan.journeys.filter(p => !p.inactive && group.journeyIds.includes(p.id))) {
    const prepared = await prepareJourneyPreview(options, trials, path);
    for (const viewport of sizes) {
      const steps = await run(prepared, viewport, path.locale, session => replayJourney(session.page, path));
      assert(steps === path.steps.length, 'Partial journey ' + path.id);
      journeys.push({ id: path.id, steps, width: viewport.width });
    }
  }
  return { observations, journeys, digest: contentDigest(source) };
}
