import { BrowserHostError } from './browser-host.mjs';
import { audienceGuidance } from './audience-design.mjs';
import { auditionTasks, replayAssembly } from './web-auditions.mjs';
import { publishAuditions } from './audition-proof.mjs';
import { usesReactPrototype } from './react-prototype.mjs';
import { reviewPrototypes } from './visual-selection.mjs';
import { BrandLogoError, readGeneratedLogo, readGeneratedVisuals, visualAssetReference } from './stage-brand-logo.mjs';
import { attachPageReferences } from './spec-images.mjs';
import {
  MAX_STAGE_IMAGE_BYTES, assert, artifact, changedPaths, fileExists, fingerprint, head, paths, readJSON,
  replaceWorkerOutput, within,
} from './stage-files.mjs';
import { capturePrototypes } from './stage-prototype.mjs';
import { usesWebDesignContract } from './web-design-contract.mjs';

function assertReadable(capture) {
  const failures = capture.diagnostics.flatMap(({ path, findings, motion }) => {
    const errors = [...findings, ...(motion?.normal.findings ?? []), ...(motion?.reduced.findings ?? [])]
      .filter(item => item.severity === 'error');
    return errors.length ? [`${path}: ${errors.slice(0, 5).map(item => `${item.code} ${item.detail}`).join(' ')}`] : [];
  });
  assert(!failures.length, `Prototype readability checks failed:\n${failures.join('\n')}`);
}

// A draft and its revision share one rendering repair. Independent review
// can request one targeted change and must then pass on fresh evidence.
export async function reviewPrototype(input, {
  onPrototypeDraft, evalFirstDraft,
  pagesToPrototype, feedback, generate, callModel, extra, reviseDesign,
  concepts, direction, previousHead, split, allowVisualRegen,
}) {
  const { cwd, run, signal, onEvent } = input;
  const react = usesReactPrototype(run);
  const shouldReview = !evalFirstDraft && usesWebDesignContract(run) && pagesToPrototype.some(page => page.platform === 'web');
  const nativeChecks = !evalFirstDraft && run.protocolVersion >= 34 && pagesToPrototype.some(page => page.platform === 'mobile');
  const targeted = run.protocolVersion >= 34 && run.mode === 'new' && direction && input.webTasks &&
    run.platforms.every(platform => platform === 'web');
  const guidance = audienceGuidance(input.webTasks?.tasks ?? []);
  const readingCache = targeted ? new Map() : undefined;
  let capture, summary, comparison;
  let interactionChoices;
  let repaired = false;
  async function refine(validationFailure) {
    if (capture) {
      // After the first render, the reviewer may deliberately replace or
      // remove an unsuitable visual. Keep the usual refinement contract.
      input.plannedVisuals = [];
      input.generatedLogo = undefined;
      input.generatedVisuals = [];
      input.preserveBrand = true;
    }
    for (const { pageId } of capture?.newImages ?? []) {
      if (!input.refreshPageIds.includes(pageId)) input.refreshPageIds.push(pageId);
    }
    const allowedWorkerFiles = new Set([paths.prototypeIndex, ...reviseDesign, ...(capture?.artifacts.map(({ path }) => path) ?? [])]);
    const workerFiles = (await changedPaths(cwd, [...allowedWorkerFiles])).filter(path => !extra.includes(path) || reviseDesign.includes(path));
    assert(workerFiles.every(path => allowedWorkerFiles.has(path) || path.startsWith(paths.prototype + '/')),
      'Unexpected files before prototype refinement.');
    const retainedWorkerFiles = [];
    const removed = new Set();
    for (const file of workerFiles) {
      if (await fileExists(cwd, file)) retainedWorkerFiles.push(file); else removed.add(file);
    }
    const attached = capture?.newImages ?? [];
    const diagnostics = capture?.diagnostics.map(({ findings, motion, ...entry }) => ({
      ...entry, findings: findings.slice(0, 12),
      ...(motion && { motion: { normal: motion.normal.findings.slice(0, 12), reduced: motion.reduced.findings.slice(0, 12) } }),
    }));
    const currentVisuals = new Map();
    const currentIndex = await readJSON(cwd, paths.prototypeIndex).catch(() => null);
    for (const asset of [...(currentIndex?.visualAssets ?? []), ...input.generatedVisuals]) {
      currentVisuals.set(asset.id, { id: asset.id, label: asset.label, reference: visualAssetReference(asset.id) });
    }
    let refineThreadId;
    await onEvent?.({ type: 'prototype-review', message: validationFailure ? '正在修正原型渲染问题。' : '正在检查各视口截图并精修原型。' });
    const references = attachPageReferences(input.userReferences, attached.length + concepts.length);
    const revision = await generate(validationFailure, {
      pageReferences: references.guidance,
      images: [
        ...await Promise.all(attached.map(({ path }) => within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES }))),
        ...concepts.map(ref => ref.source),
        ...references.images,
        ...(direction?.images ?? []),
      ],
      protected: await fingerprint(cwd, retainedWorkerFiles), removed,
      enableVisualRegen: allowVisualRegen,
      onThreadStarted: (threadId) => { refineThreadId = threadId; },
      review: {
        ...guidance, interactionChoices,
        instructions: `Inspect every attached render and the DOM diagnostics. Address first-view focus, 3-second product subject relevance (flag or replace generic off-theme decorative props with product-authentic layered UI stages or domain-literal framing), visual hierarchy, art direction, focal impact, bespoke visual integration, whitespace, clipping and both languages. Treat complex-backgrounds warnings as a prompt to visually verify text contrast over intentional gradients, lighting, textures or artwork—do not flatten expressive surfaces into plain boxes when legibility is already strong. Change only ${react ? 'the supplied Web JSX, _styles.css or native prototype HTML. Never edit the worker-generated _tokens.css' : 'the supplied Web and mobile prototype HTML or shared CSS'} as needed. Preserve the generated logo and working generated visual assets, and never edit worker PNG/JSON files directly.${allowVisualRegen ? ' If any generated visual asset fails 3-second subject relevance, has garbled text, clashes with design tokens, shows harsh background seams, or crops poorly, either remove it from the composition OR selectively regenerate only the flawed visual(s) using built-in image_gen (matching the chosen design) and return only those newly generated replacements in regeneratedVisuals as [{id, label, sourceFile}] (reuse an existing id to replace it, or use a new lower-kebab-case id). Return regeneratedVisuals: [] when no visual asset needs regeneration.' : ' Never invoke image generation or edit worker PNG/JSON outputs.'} If the current draft needs no edit, report what you checked.`,
        imageOrder: attached.map(({ path }) => path),
        ...(allowVisualRegen && { existingVisualAssets: [...currentVisuals.values()] }),
        diagnostics,
      },
    });
    assert(!revision.response.questions.length, 'Unexpected questions from prototype refinement.');
    summary = revision.response.summary;
    const regenerated = revision.response.regeneratedVisuals ?? [];
    if (allowVisualRegen && regenerated.length) {
      const read = await readGeneratedVisuals(refineThreadId, { logoRequested: false, visualAssets: regenerated });
      const merged = new Map(input.generatedVisuals.map((item) => [item.id, item]));
      for (const item of read.visuals) merged.set(item.id, item);
      input.generatedVisuals = [...merged.values()];
      await onEvent?.({ type: 'prototype-review', message: `已定向重生成 ${read.visuals.length} 张视觉图。` });
    }
  }
  try {
    capture = await capturePrototypes(input);
  } catch (error) {
    signal?.throwIfAborted();
    if ((!shouldReview && !nativeChecks) || error instanceof BrowserHostError) throw error;
    repaired = true;
    if (error instanceof BrandLogoError) {
      let threadId;
      await callModel('logo-repair', { sandbox: 'read-only', imageGeneration: true,
        prompt: `Regenerate only the transparent brand logo using built-in image_gen with transparent_background=true. Write no repository files. Refer to ${paths.design} and ${paths.tokens}. Output a single PNG in the generation thread. Previous issue: ${error.message}`,
        onThreadStarted: id => { threadId = id; },
      });
      input.generatedLogo = await readGeneratedLogo(threadId);
    } else {
      await refine(error.message);
    }
    capture = await capturePrototypes(input);
  }
  const play = input.webTrials?.trials.length && !evalFirstDraft;
  if (play && run.mode === 'new') {
    comparison = await auditionTasks(input, { callModel, direction, feedback });
    if (targeted) {
      interactionChoices = comparison.report.groups.filter(group => group.decision?.signature).map(({ id, decision }) => ({
        owner: id, taskIds: input.webTasks.groups.find(group => group.id === id).taskIds,
        signature: decision.signature, nextSteps: decision.nextSteps, comparison: decision.comparison,
      }));
    }
    assert(previousHead === await head(cwd), 'Task auditions changed Git history.');
    if (comparison.changed) {
      input.plannedVisuals = [];
      input.generatedLogo = undefined;
      input.generatedVisuals = [];
      input.preserveBrand = true;
      input.refreshPageIds = [...new Set(capture.newImages.map(image => image.pageId))];
      capture = await capturePrototypes(input);
    }
  }
  if (run.protocolVersion >= 11 && react && capture.newImages.length) {
    if (split && shouldReview) {
      await onPrototypeDraft?.(capture.artifacts.filter(file => file.kind === 'image' &&
        /^\.appfoundry\/prototype\/[^/]+$/.test(file.path)));
    }
    await onEvent?.({ type: 'prototype-draft', message: 'React 首稿已完成各视口截图。' });
  }
  if (!shouldReview && !nativeChecks) {
    assert(!comparison, 'Interactive task selection requires prototype review.');
    if (play) await replayAssembly(input);
    return { capture, summary };
  }
  async function verifyDraft(recapture) {
    if (recapture) capture = await capturePrototypes(input);
    assertReadable(capture);
    if (play) await replayAssembly(input, comparison);
  }

  // Clean Web drafts go directly to an independent review. A failed check
  // still requires a repair followed by a new render and complete replay.
  const selfReview = shouldReview && !targeted;
  if (selfReview) await refine();
  try {
    await verifyDraft(selfReview);
  } catch (error) {
    signal?.throwIfAborted();
    if (repaired || error instanceof BrowserHostError) throw error;
    await refine(error.message);
    await verifyDraft(true);
  }

  if (direction) {
    const assess = async recheck => {
      await onEvent?.({ type: 'visual-consistency', message: '正在独立检查各页、各视口与入选视觉方向的一致性。' });
      const review = await reviewPrototypes({ cwd, run, webTasks: input.webTasks, callModel, signal, handoff: direction,
        captures: capture.newImages, firstViews: capture.firstViews, entrances: capture.entrances, diagnostics: capture.diagnostics,
        clips: capture.clips, userReferences: input.userReferences,
        feedback, pages: pagesToPrototype, recheck, readingCache, interactionChoices });
      assert(previousHead === await head(cwd), 'Visual review changed Git history.');
      return review;
    };
    let review = await assess();
    if (review.issues.length) {
      const original = review.issues;
      const hashes = () => fingerprint(cwd, capture.newImages.filter(c => c.platform === 'web').map(c => c.path));
      const before = await hashes();
      await refine('Fix the following visible defects from independent screenshot review. Preserve unaffected views. Check related states and translations for regressions. ' + JSON.stringify(original));
      await verifyDraft(true);
      const after = await hashes();
      const changed = [...after.keys()].filter(path => before.get(path) !== after.get(path));
      review = await assess({ findings: original, changed });
      assert(!review.issues.length, '原型视觉复审未通过。' + JSON.stringify(review.issues));
      review.addressed = original;
      review.changed = changed;
    }
    await replaceWorkerOutput(cwd, paths.visualReview, JSON.stringify(review, null, 2) + '\n');
    capture.artifacts.push(await artifact(cwd, paths.visualReview, '原型视觉复审'));
  }
  const auditions = comparison && await publishAuditions(input, comparison.report, comparison.files, capture);
  return { capture, summary, auditions };
}
