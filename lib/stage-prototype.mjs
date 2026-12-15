import { createHash } from 'node:crypto';
import { readFile, stat, unlink } from 'node:fs/promises';
import { usesWebTasks } from './catalog.mjs';
import { inspectRegions, runMotionAudit } from './motion-audit.mjs';
import { checkSlice, forPage, productSlices } from './product-slices.mjs';
import { compileJourneys } from './web-journeys.mjs';
import { replayJourney } from './web-journey-runner.mjs';
import { pageTrial, prepareJourneyPreview, preparePagePreview, readViews } from './task-preview.mjs';
import { regionCandidates, usesExperience } from './web-experience.mjs';
import { MAX_ARTIFACT_BYTES } from './store.mjs';
import { measureReadability } from './prototype-readability.mjs';
import { measureHeadline } from './headline.mjs';
import { measureLandingMotion } from './landing-motion.mjs';
import { plansLandingMotion } from './landing-plan.mjs';
import { summarizeTiming } from './interaction-evidence.mjs';
import { parallelJobs } from './prototype-work.mjs';
import {
  bundlePage, compileStyles, componentImport, openPreview, reactComponents, reactPage, reactReferences, reactStyles,
  readComponents, usesReactPrototype,
} from './react-prototype.mjs';
import { usesWebDesignContract } from './web-design-contract.mjs';
import { BrowserHostError, launchChromium } from './browser-host.mjs';
import { appIconExports, appIconFiles, appIconSource, renderAppIcon } from './stage-app-icon.mjs';
import {
  brandLogoFiles, brandLogoReference, logoDataUrl, publishBrandLogo, publishVisualAsset,
  visualAssetFiles, visualAssetReference,
} from './stage-brand-logo.mjs';
import { MAX_STAGE_IMAGE_BYTES, maxCaptureHeight, assert, artifact, fileExists, paths, readJSON, replaceWorkerOutput, within } from './stage-files.mjs';

export const prototypeTokens = paths.prototype + '/_tokens.css';
const readabilityPath = paths.prototype + '/readability.json';

export function prototypeLocales(targets, run) {
  if ((run.protocolVersion ?? 1) < 7) return [];
  const supported = targets.filter(page => page.platform === 'web');
  if (usesWebTasks(run) || run.protocolVersion >= 34) return supported.map(page => page.id);
  if (usesWebDesignContract(run)) return ['product', 'landing'].flatMap(surface => {
    const page = supported.find(target => target.surface === surface);
    return page ? [page.id] : [];
  });
  return supported.map(page => page.id);
}

const viewports = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 768, height: 1024 },
  narrow: { width: 390, height: 844 },
  native: { width: 390, height: 844 },
};

export function prototypeTargets(catalog, mode) {
  return catalog.pages.filter((page) => mode !== 'incremental' || catalog.changedPageIds.includes(page.id));
}

// Use fresh offline contexts so a journey cannot change the approved images
// or the initial state of another check. No preview counts as live evidence.
export async function checkPreviewJourney(browser, resources, path, onEvent) {
  for (const viewport of ['desktop', 'narrow']) {
    const preview = await openPreview(browser, { ...resources, viewport: viewports[viewport], locale: path.locale });
    try {
      await preview.load();
      const count = await replayJourney(preview.page, path, { preview: !resources.app });
      preview.check();
      await onEvent?.({ type: 'prototype', message: path.id + ' / ' + viewport + ' · 已检查' +
        (resources.app ? '完整' : '首屏') + '路径中的 ' + count + ' 个控件' });
    } finally {
      await preview.context.close();
    }
  }
}

async function checkLandingSteps(browser, resources, steps, diagnostic, clips, signal) {
  const { viewport, locale, path } = diagnostic;
  diagnostic.choreography = [];
  for (const step of steps) for (const reduced of [false, true]) {
    signal?.throwIfAborted();
    const preview = await openPreview(browser, { ...resources, viewport: viewports[viewport], locale });
    try {
      const { page } = preview;
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await preview.load();
      const capture = !reduced && locale !== 'en' && step.pattern !== 'instant' && clips.size < 3;
      const { result } = await measureLandingMotion(page, { ...step, region: step.id }, {
        capture, onFrames: frames => clips.set(path + '#' + step.id, frames),
      });
      preview.check();
      const { trace, back, reversalMs } = result;
      diagnostic.choreography.push({ id: step.id, trigger: step.trigger, intent: step.intent, reduced,
        pattern: step.pattern, durationMs: step.durationMs, timing: summarizeTiming(trace), midpoint: trace.midpoint,
        ...(back && { returnTiming: summarizeTiming(back), reversalMs }) });
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof BrowserHostError) throw error;
      diagnostic.errors++;
      diagnostic.findings.unshift({ severity: 'error', code: 'landing-motion',
        detail: step.id + ' (' + (reduced ? 'reduced' : 'normal') + ') ' + error.message.slice(0, 400) });
    } finally {
      await preview.context.close();
    }
  }
}

export async function capturePrototypes({
  cwd, catalog, run, designIcon, generatedLogo, generatedVisuals = [], preserveBrand = false, refreshPageIds = [], evalQuickstart, signal, onEvent,
  plannedVisuals = [], webTasks, webTrials,
}) {
  const targets = prototypeTargets(catalog, run.mode);
  const webPages = catalog.pages.filter(page => page.platform === 'web');
  const views = webTrials?.trials.length && await readViews(cwd, webPages);
  const react = usesReactPrototype(run) && webPages.length > 0;
  const components = react && run.protocolVersion >= 34 ? await readComponents(cwd) : undefined;
  const slices = react && run.protocolVersion >= 29 ? productSlices(catalog.pages, run.mode === 'new') : [];
  for (const s of slices) s.jsx = await readFile(await within(cwd, s.source, { maxBytes: 1_000_000 }), 'utf8');
  const withSlices = (id, jsx) => [jsx, ...(components && jsx.includes(componentImport) ? [components] : []),
    ...forPage(slices, id).map(s => s.jsx)].join('\n');
  const requirements = run.requirements;
  const pathsToCheck = react && requirements?.webCoverage?.journeys.filter(path => !path.inactive);
  const brief = pathsToCheck?.length && ((run.mode === 'incremental' && run.protocolVersion >= 28) || pathsToCheck.some(path => path.observations || path.transitions))
    ? await readJSON(cwd, paths.brief) : undefined;
  const previewPaths = pathsToCheck?.length
    ? compileJourneys(requirements.rows, requirements.entryCases, run, brief).webJourneys.filter(path => path.preview) : [];
  const previous = await fileExists(cwd, paths.prototypeIndex)
    ? await readJSON(cwd, paths.prototypeIndex) : {};
  const authoredTargets = new Set(targets.map(target => target.id));
  const locales = new Set(prototypeLocales(targets, run));
  const audit = usesWebDesignContract(run) && (react || locales.size > 0 ||
    previous.supportFiles?.includes(run.protocolVersion >= 34 ? prototypeTokens : readabilityPath));
  const auditNative = run.protocolVersion >= 34 && run.platforms.includes('mobile');
  const tokenLink = /<link\b(?=[^>]*\brel=["']stylesheet["'])(?=[^>]*\bhref=["'](?:\.\/)?_tokens\.css["'])[^>]*>/gi;
  const needsTokens = targets.length || generatedLogo || generatedVisuals.length || previous.visualAssets?.length || audit;
  const sharedCss = react ? await compileStyles(cwd, [...webPages.map(p => p.id), ...slices.map(s => s.name),
    ...(components ? ['_components'] : [])])
    : needsTokens && (audit || await fileExists(cwd, prototypeTokens))
    ? await readFile(await within(cwd, prototypeTokens, { maxBytes: previous.supportFiles?.includes(reactStyles) ? 500_000 : 100_000 }), 'utf8') : null;
  const tokenStyle = sharedCss === null ? null : '<style>' + sharedCss.replace(/<\/style/gi, '<\\/style') + '</style>';
  const inlineTokens = (html) => tokenStyle === null ? html : html.replace(tokenLink, () => tokenStyle);
  const stylesheetHash = sharedCss == null ? undefined : createHash('sha256').update(sharedCss).digest('hex');
  const cssChanged = stylesheetHash && previous.stylesheetHash !== stylesheetHash;
  const diagnostics = [];
  const firstViews = new Map();
  const entrances = new Map();
  const clips = new Map();
  const oldImages = previous.images ?? [];
  let { appIcon, logo } = previous;
  const existingVisuals = previous.visualAssets ?? [];
  if (!designIcon) appIconFiles(appIcon);
  brandLogoFiles(logo);
  visualAssetFiles(existingVisuals);

  // Resolve references with the same rules used by the offline renderer, including retained locales.
  const referenced = new Map();
  const candidates = new Map([...existingVisuals, ...generatedVisuals].map(({id}) => [visualAssetReference(id), id]));
  if (candidates.size) {
    for (const page of catalog.pages) {
      const record = reference => {
        if (!referenced.has(reference)) referenced.set(reference, new Set());
        referenced.get(reference).add(page.id);
      };
      if (react && page.platform === 'web') {
        const jsx = await readFile(await within(cwd, reactPage(page.id), { maxBytes: 1_000_000 }), 'utf8');
        reactReferences(withSlices(page.id, jsx) + '\n' + sharedCss, candidates, record);
        continue;
      }
      const english = authoredTargets.has(page.id) ? locales.has(page.id) :
        oldImages.some(image => image.pageId === page.id && image.locale === 'en');
      for (const suffix of english ? ['.html', '.en.html'] : ['.html']) {
        const source = `${paths.prototype}/${page.id}${suffix}`;
        if (!await fileExists(cwd, source)) continue;
        const html = inlineTokens(await readFile(await within(cwd, source, { maxBytes: 1_000_000 }), 'utf8'));
        embedPrototypeAssets(html, candidates, record);
      }
    }
  }
  // The page author cannot inspect the concurrently generated files. Catch a
  // mistyped or missing path before discarding the only copy of the new art.
  const missing = plannedVisuals.filter(reference => !referenced.has(reference));
  assert(!missing.length, 'Use the planned visual paths in ' + (react ? 'JSX' : 'HTML') + ' or CSS: ' + missing.join(', '));
  const publishedVisuals = [];
  const mergedVisuals = new Map(existingVisuals.map((asset) => [asset.id, asset]));
  const updatedVisualRefs = new Set();
  for (const item of generatedVisuals.filter(asset => referenced.has(visualAssetReference(asset.id)))) {
    const asset = await publishVisualAsset(cwd, item.bytes, item, run.id, signal);
    mergedVisuals.set(asset.id, asset);
    publishedVisuals.push({ ...asset, bytes: item.bytes });
    updatedVisualRefs.add(visualAssetReference(asset.id));
    await onEvent?.({ type: 'prototype', message: `已生成视觉图 · ${asset.label}` });
  }
  const visualAssets = [...mergedVisuals.values()].filter(asset => referenced.has(visualAssetReference(asset.id)))
    .map(asset => ({ ...asset, pageIds: [...referenced.get(visualAssetReference(asset.id))] }));

  const currentPages = new Set(catalog.pages.map((page) => page.id));
  const replaced = new Set(targets.map((page) => page.id));
  const retained = oldImages.filter((image) => currentPages.has(image.pageId) && !replaced.has(image.pageId));
  if ((cssChanged || generatedLogo || updatedVisualRefs.size || refreshPageIds.length) && retained.length) {
    const probeMap = new Map([
      ...(generatedLogo ? [[brandLogoReference, '']] : []),
      ...[...updatedVisualRefs].map((ref) => [ref, '']),
    ]);
    const retainedPages = new Set(retained.map(image => image.pageId));
    for (const page of catalog.pages.filter(page => retainedPages.has(page.id))) {
      if (react && page.platform === 'web') {
        const jsx = await readFile(await within(cwd, reactPage(page.id), { maxBytes: 1_000_000 }), 'utf8');
        let affected = cssChanged || refreshPageIds.includes(page.id);
        reactReferences(withSlices(page.id, jsx) + '\n' + sharedCss, probeMap, () => { affected = true; });
        if (affected) {
          targets.push(page);
          replaced.add(page.id);
        }
        continue;
      }
      const names = [`${paths.prototype}/${page.id}.html`];
      if (retained.some(image => image.pageId === page.id && image.locale === 'en')) {
        names.push(`${paths.prototype}/${page.id}.en.html`);
      }
      for (const name of names) {
        const source = await within(cwd, name, { maxBytes: 1_000_000 });
        const raw = await readFile(source, 'utf8');
        const html = inlineTokens(raw);
        if (!refreshPageIds.includes(page.id) && !(cssChanged && raw.search(tokenLink) !== -1)
          && embedPrototypeAssets(html, probeMap) === html) continue;
        targets.push(page);
        replaced.add(page.id);
        break;
      }
    }
  }
  const images = retained.filter(image => !replaced.has(image.pageId));
  let retainedDiagnostics = [];
  if ((audit || auditNative) && images.length && await fileExists(cwd, readabilityPath)) {
    const previousAudit = await readJSON(cwd, readabilityPath);
    const retainedPaths = new Set(images.map(image => image.path));
    retainedDiagnostics = previousAudit.diagnostics.filter(entry => retainedPaths.has(entry.path));
  }
  const newImages = [];
  const previews = new Map();
  if (targets.length || designIcon || generatedLogo) {
    const browser = await launchChromium().catch((error) => {
      if (error instanceof BrowserHostError) throw error;
      throw new Error(`Could not start Chromium for prototype capture. Run npx playwright install chromium on the worker. ${error.message}`);
    });
    const stop = () => { void browser.close().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      if (designIcon) {
        const context = await prototypeContext(browser, { width: 32, height: 32 });
        try {
          appIcon = await renderAppIcon(cwd, await context.newPage(), run.id, signal);
          await onEvent?.({ type: 'prototype', message: '已导出应用图标（1024、180、32 px）。' });
        } finally {
          await context.close();
        }
      }
      if (generatedLogo) {
        const context = await prototypeContext(browser, { width: 32, height: 32 });
        try {
          logo = await publishBrandLogo(cwd, await context.newPage(), generatedLogo, run.id, signal);
          await onEvent?.({ type: 'prototype', message: '已生成透明品牌 Logo。' });
        } finally {
          await context.close();
        }
      }
      const assetUrls = new Map();
      const binaries = new Map();
      function addAsset(key, bytes) {
        if (react) binaries.set(key, bytes);
        if (!react || targets.some(p => p.platform === 'mobile')) assetUrls.set(key, logoDataUrl(bytes));
      }
      if (logo && targets.length) {
        const bytes = generatedLogo ?? await readFile(await within(cwd, logo.path, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
        addAsset(brandLogoReference, bytes);
      }
      if (visualAssets.length && targets.length) {
        const freshBytes = new Map(publishedVisuals.map(({ id, bytes }) => [id, bytes]));
        for (const asset of visualAssets) {
          const bytes = freshBytes.get(asset.id) ?? await readFile(await within(cwd, asset.path, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
          addAsset(visualAssetReference(asset.id), bytes);
        }
      }
      for (const target of targets) {
        const component = react && target.platform === 'web';
        const source = component ? reactPage(target.id) : `${paths.prototype}/${target.id}.html`;
        const shared = forPage(slices, target.id);
        const trial = component && views && pageTrial(webTasks, webTrials.trials, target.id);
        const options = { plan: webTasks, catalog, views, slices, components };
        const resources = component && (trial
          ? await preparePagePreview({ ...options, trial }, target)
          : { bundle: await bundlePage(await readFile(await within(cwd, source, { maxBytes: 1_000_000 }), 'utf8'), source, shared, components) });
        if (component) {
          for (const path of previewPaths.filter(p => p.steps[0].target.pageId === target.id)) {
            const journey = views ? await prepareJourneyPreview(options, webTrials.trials, path) : resources;
            await checkPreviewJourney(browser, { ...journey, css: sharedCss, assets: binaries }, path, onEvent);
          }
        }
        const variants = [{ source }];
        const enSource = `${paths.prototype}/${target.id}.en.html`;
        if (locales.has(target.id) && (audit || await fileExists(cwd, enSource))) {
          variants[0].locale = 'zh';
          variants.push({ source: component ? source : enSource, locale: 'en' });
        } else if (!authoredTargets.has(target.id)) {
          const retainedLocales = oldImages.filter(image => image.pageId === target.id && image.locale === 'en');
          if (retainedLocales.length) {
            variants[0].locale = 'zh';
            variants.push({ source: component ? source : enSource, locale: 'en' });
          }
        }
        for (const { source, locale } of variants) {
          const authored = await readFile(await within(cwd, source, { maxBytes: 1_000_000 }), 'utf8');
          const usesSharedTokens = audit && target.platform === 'web' &&
            (component || authoredTargets.has(target.id) || authored.search(tokenLink) !== -1);
          if (usesSharedTokens && !component) assert(authored.search(tokenLink) !== -1, `Prototype ${source} must reference _tokens.css.`);
          const styled = inlineTokens(authored);
          let logoEmbedded = false;
          if (component) reactReferences(withSlices(target.id, authored) + '\n' + sharedCss, binaries, path => { if (path === brandLogoReference) logoEmbedded = true; });
          else logoEmbedded = logo && embedBrandLogo(styled, '') !== styled;
          const html = component ? null : embedPrototypeAssets(styled, assetUrls);
          if (!component) assert(/<!doctype html>/i.test(html) && /viewport/i.test(html) && /<body[\s>]/i.test(html),
            `Prototype ${source} must be a complete responsive HTML document.`);
          const sizes = target.platform === 'web' ? ['desktop', 'narrow'] : ['native'];
          if (target.platform === 'web' && target.surface === 'landing') sizes.push('tablet');
          // Bounded per document: share its embedded assets, never a page or
          // context. Commit in catalogue order regardless of render latency.
          const shots = await parallelJobs(sizes, 2, signal, async viewport => {
            const open = () => openPreview(browser, { ...resources, viewport: viewports[viewport], css: sharedCss, locale, assets: binaries });
            let preview = component && await open();
            let context = preview ? preview.context : await prototypeContext(browser, viewports[viewport], usesSharedTokens);
            try {
              let page = preview ? preview.page : await context.newPage();
              const path = `${paths.prototype}/${target.id}-${viewport}${locale === 'en' ? '-en' : ''}.png`;
              const reviewView = run.protocolVersion >= 29 && run.mode === 'new' && target.platform === 'web' && viewport !== 'tablet';
              const load = () => preview ? preview.load() : page.setContent(html, { waitUntil: 'load', timeout: 7_000 });
              let normal;
              if (usesSharedTokens) {
                await page.emulateMedia({ reducedMotion: 'no-preference' });
                await load();
                normal = await runMotionAudit(page, { stage: 'prototype',
                  onEntrance: reviewView && target.surface === 'landing' ? bytes => entrances.set(path, bytes) : undefined });
                if (resources?.app?.enter) {
                  // Repeating the route can repeat writes. Never carry the
                  // normal-motion pass's session into the approved capture.
                  preview.check();
                  await context.close();
                  preview = await open();
                  ({ context, page } = preview);
                } else await page.emulateMedia({ reducedMotion: 'reduce' });
              }
              await load();
              await page.evaluate(async () => {
                await Promise.all([...document.images].map(img => {
                  img.loading = 'eager';
                  return img.decode().catch(() => {});
                }));
              });
              for (const slice of shared) await checkSlice(page, slice, target.id);
              const layout = await page.locator('body').evaluate((body) => ({
                visible: body.innerText.trim().length,
                height: document.documentElement.scrollHeight,
                width: document.documentElement.scrollWidth,
              }));
              const maxHeight = maxCaptureHeight(viewports[viewport].width);
              const overflow = layout.height > maxHeight || layout.width > viewports[viewport].width + 2;
              const captureOptions = { ...(overflow ? { clip: { x: 0, y: 0, width: viewports[viewport].width, height: Math.min(maxHeight, layout.height) } } : { fullPage: true }), animations: 'disabled', timeout: 8_000 };
              let diagnostic;
              if (usesSharedTokens) {
                const reading = await measureReadability(page, captureOptions, {
                  maxHeight, protocolVersion: run.protocolVersion,
                  primaryAction: target.primaryAction, surface: target.surface, pageId: target.id, viewport, locale, evalQuickstart,
                });
                const reduced = await runMotionAudit(page, { reducedMotion: true, stage: 'prototype' });
                diagnostic = { pageId: target.id, source, path, viewport, locale, ...reading, motion: { normal, reduced } };
                if (run.protocolVersion >= 31 && target.surface === 'landing') {
                  diagnostic.headline = await page.evaluate(measureHeadline, 'h1');
                }
                if (usesExperience(run) && target.surface === 'product' && authoredTargets.has(target.id)) {
                  diagnostic.regionReview = {
                    sharedFacts: regionCandidates(target.regions),
                    ...await page.evaluate(inspectRegions, target.regions.map(r => r.id)),
                  };
                }
              } else {
                assert(layout.visible > 5, `Prototype ${source} has no readable content.`);
                assert(!overflow, `Prototype ${source} overflows at ${viewport}.`);
                if (auditNative && viewport === 'native') {
                  const reading = await measureReadability(page, captureOptions, {
                    maxHeight, viewport, pageId: target.id, protocolVersion: run.protocolVersion,
                  });
                  diagnostic = { pageId: target.id, source, path, viewport, ...reading };
                }
              }
              if (reviewView) {
                // Only the visible screen goes to the blind reader. Never put these buffers in the public index.
                firstViews.set(path, await page.screenshot({ animations: 'disabled', timeout: 8000 }));
              }
              const bytes = await page.screenshot(captureOptions);
              if (preview) preview.check();
              await replaceWorkerOutput(cwd, path, bytes);
              if (bytes.length > MAX_ARTIFACT_BYTES) {
                const preview = path.replace(/\.png$/, '.preview.jpg');
                const jpeg = await page.evaluate(encodeReviewPreview, { png: bytes.toString('base64'), limit: MAX_ARTIFACT_BYTES });
                await replaceWorkerOutput(cwd, preview, Buffer.from(jpeg, 'base64'));
                previews.set(path, preview);
              }
              const image = {
                pageId: target.id, platform: target.platform, viewport, source, path, renderRunId: run.id,
                ...(locale && { locale }),
                ...((generatedLogo || preserveBrand && logo?.runId === run.id) && logoEmbedded && { logoRunId: run.id }),
                width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20),
              };
              return { image, diagnostic };
            } finally {
              await context.close();
            }
          });
          if (component && plansLandingMotion(run) && target.surface === 'landing' && target.motionPlan?.steps.length) {
            const moving = shots.filter(s => s.image.viewport !== 'tablet');
            await parallelJobs(moving, 2, signal, ({ diagnostic }, group) => checkLandingSteps(browser,
              { ...resources, css: sharedCss, assets: binaries }, target.motionPlan.steps, diagnostic, clips, group));
          }
          for (const { image, diagnostic } of shots) {
            if (diagnostic) diagnostics.push(diagnostic);
            images.push(image);
            newImages.push({ ...image, title: target.title });
            await onEvent?.({ type: 'prototype', message: `${target.title} / ${image.viewport}${locale ? ' / ' + locale : ''}` });
          }
        }
      }
      for (const asset of [logo, ...visualAssets].filter(value => value?.runId === run.id)) {
        const file = await within(cwd, asset.path, { maxBytes: MAX_STAGE_IMAGE_BYTES });
        const preview = asset.path.replace(/\.png$/, '.preview.webp');
        if ((await stat(file)).size <= MAX_ARTIFACT_BYTES) {
          if (await fileExists(cwd, preview)) await unlink(await within(cwd, preview));
          continue;
        }
        const context = await prototypeContext(browser, viewports.narrow);
        try {
          const page = await context.newPage();
          const data = await page.evaluate(encodeReviewPreview, { png: (await readFile(file)).toString('base64'),
            limit: MAX_ARTIFACT_BYTES, transparent: true });
          await replaceWorkerOutput(cwd, preview, Buffer.from(data, 'base64'));
          previews.set(asset.path, preview);
        } finally { await context.close(); }
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      await browser.close().catch(() => {});
    }
  }
  signal?.throwIfAborted();
  const supportFiles = audit ? [prototypeTokens, readabilityPath] : auditNative
    ? [...new Set([...(previous.supportFiles ?? []), readabilityPath])] : previous.supportFiles;
  if (react) supportFiles.push(reactStyles, ...slices.map(s => s.source));
  if (components) supportFiles.push(reactComponents);
  if (audit || auditNative) await replaceWorkerOutput(cwd, readabilityPath,
    JSON.stringify({ version: 1, diagnostics: [...retainedDiagnostics, ...diagnostics] }, null, 2) + '\n');
  const indexPayload = {
    version: 1, images, appIcon, logo,
    ...(visualAssets.length && { visualAssets }),
    supportFiles, stylesheetHash: stylesheetHash ?? previous.stylesheetHash,
  };
  await replaceWorkerOutput(cwd, paths.prototypeIndex, JSON.stringify(indexPayload, null, 2) + '\n');
  for (const asset of existingVisuals) {
    if (referenced.has(visualAssetReference(asset.id))) continue;
    for (const path of [asset.path, asset.path.replace(/\.png$/, '.preview.webp')]) {
      if (await fileExists(cwd, path)) await unlink(await within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
    }
  }
  const published = [
    await artifact(cwd, paths.prototypeIndex, '原型产物索引'),
    ...await Promise.all(newImages.map((image) => artifact(cwd, previews.get(image.path) ?? image.path, `${image.title} · ${image.viewport}${image.locale ? ' · ' + image.locale : ''}`, 'image'))),
  ];
  if (designIcon) {
    published.push(...await Promise.all(appIconExports.map(({ path, label }) => artifact(cwd, path, label, 'image'))));
  }
  if (audit || auditNative) published.push(await artifact(cwd, readabilityPath, '原型可读性审计'));
  if (generatedLogo || (preserveBrand && logo?.runId === run.id)) published.push(await artifact(cwd, previews.get(logo.path) ?? logo.path, '品牌 Logo · 透明 PNG', 'image'));
  const visualsToPublish = preserveBrand
    ? visualAssets.filter((asset) => asset.runId === run.id)
    : publishedVisuals;
  for (const asset of visualsToPublish) {
    published.push(await artifact(cwd, previews.get(asset.path) ?? asset.path, `视觉图 · ${asset.label}`, 'image'));
  }
  const sources = new Set(newImages.map(image => image.source));
  for (const original of previews.keys()) sources.add(original);
  if (designIcon) sources.add(appIconSource);
  if (audit) sources.add(prototypeTokens);
  if (react) sources.add(reactStyles);
  if (components) sources.add(reactComponents);
  for (const s of slices) if (authoredTargets.has(s.landing) && authoredTargets.has(s.product)) sources.add(s.source);
  return { artifacts: published, checkpointPaths: [...sources], newImages, diagnostics, firstViews, entrances, clips };
}

function normalizePrototypeAssetRef(value) {
  return value.trim().replace(/^\.?\//, '');
}

export function embedPrototypeAssets(html, assetMap, onReference) {
  if (!assetMap?.size) return html;
  const resolve = (path) => {
    const ref = normalizePrototypeAssetRef(path);
    if (assetMap.has(ref)) onReference?.(ref);
    return assetMap.get(ref);
  };
  return html
    .replace(/(<img\b[^>]*?\s+src\s*=\s*)(["'])([^"']*)\2/gi, (match, attr, quote, path) => {
      const replacement = resolve(path);
      return replacement !== undefined ? `${attr}${quote}${replacement}${quote}` : match;
    })
    .replace(/(<(?:img|source)\b[^>]*?\s+srcset\s*=\s*)(["'])([^"']*)\2/gi, (match, attr, quote, value) => {
      let changed = false;
      // A data URL contains its own comma. Preserve it as one candidate.
      const rewritten = value.replace(/data:[^\s]+?(?=,\s|\s|$)|(^|,)(\s*)((?!data:)[^,\s]+)/gi, (candidate, separator, space, path) => {
        if (path === undefined) return candidate;
        const replacement = resolve(path);
        if (replacement === undefined) return candidate;
        changed = true;
        return separator + space + replacement;
      });
      return changed ? `${attr}${quote}${rewritten}${quote}` : match;
    })
    .replace(/(<image\b[^>]*?\s+(?:xlink:)?href\s*=\s*)(["'])([^"']*)\2/gi, (match, attr, quote, path) => {
      const replacement = resolve(path);
      return replacement !== undefined ? `${attr}${quote}${replacement}${quote}` : match;
    })
    .replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (match, quote, path) => {
      const replacement = resolve(path);
      return replacement !== undefined ? `url(${quote || '"'}${replacement}${quote || '"'})` : match;
    });
}

export function embedBrandLogo(html, dataUrl) {
  return embedPrototypeAssets(html, new Map([[brandLogoReference, dataUrl]]));
}

// Executed by Chromium against the captured pixels, keeping the Git original lossless.
export async function encodeReviewPreview({ png, limit, transparent = false }) {
  const img = new Image();
  img.src = 'data:image/png;base64,' + png;
  await img.decode();
  const canvas = document.createElement('canvas');
  let scale = 1;
  for (;;) {
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!transparent) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL(transparent ? 'image/webp' : 'image/jpeg', 0.85).split(',')[1];
    if (data && data.length <= 4 * Math.floor(limit / 3)) return data;
    if (canvas.width === 1 && canvas.height === 1) throw new Error('Could not encode prototype preview.');
    scale *= 0.75;
  }
}

async function prototypeContext(browser, viewport, staticMotion = false) {
  const context = await browser.newContext({
    viewport, javaScriptEnabled: false, serviceWorkers: 'block',
    ...(staticMotion && { reducedMotion: 'reduce' }),
  });
  await context.route('**/*', (route) => route.abort());
  return context;
}
