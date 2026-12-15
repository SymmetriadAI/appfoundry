import { discardPrototypeDraft, withPrototypeDraft } from './prototype-draft.mjs';
import { usageMessage } from './model-usage.mjs';
import { lstat, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  hasDirectionImages, hasReviewScreens, requiresDirectionReview, requiresPrototypeReview, validateStageResult, waitingForScope,
} from './acceptance-policy.mjs';
import { beginStages, mergeSources, record } from './scheduler.mjs';
import { safeDiagnostic } from './codex.mjs';
import { materializeBrief } from './confirmed-spec.mjs';
import { importSpecImages } from './spec-images.mjs';
import { approvalDigest, contentDigest } from './assurance.mjs';
import { planModules } from './product-modules.mjs';
import { inspectRequirements, requirementSummary } from './requirements.mjs';
import { paths, readJSON, replaceWorkerOutput, specificationArtifacts, within, work } from './stage-files.mjs';
import { checkpointPaths, publishArtifacts, restoreDebugSnapshots, uploadArtifacts } from './worker-artifacts.mjs';
import {
  checkpointStage, createStageTree, deliverWorkspace, deliveryIsCheckedOut,
  mergeParallel, requireCleanDeliveryWorkspace, withWorkspaceSignal,
} from './workspace.mjs';

async function closeWorktree(tree) {
  try {
    await tree.close();
  } catch (error) {
    process.stderr.write(`[appfoundry] 工作树清理失败：${safeDiagnostic(error.message)}\n`);
  }
}

async function saveApproval(cwd, run) {
  const { requirementsDraft: brief, approvedProduct: productMarkdown, specification } = run;
  if (!brief || !productMarkdown || approvalDigest({ brief, productMarkdown, revision: specification.revision, probes: specification.probes }, run) !== specification.digest) {
    throw new Error('保存前规格已变更，无法复用旧确认。');
  }
  await mkdir(resolve(cwd, work), { recursive: true });
  await replaceWorkerOutput(cwd, paths.product, productMarkdown);
  await replaceWorkerOutput(cwd, paths.brief, JSON.stringify(brief, null, 2) + '\n');
  return { summary: '已按确认版本保存产品规格和功能规则。', artifacts: specificationArtifacts,
    materialized: contentDigest({ brief, productMarkdown }) };
}

// The worker owns the lease. Every intermediate write goes through its
// guarded transaction, including previews and the delivery reservation.
export function createStageExecutor(scope) {
  const { home, executeStage, referenceRoot, store, update, signal } = scope;

  async function prepareConfirmedSpecification(run) {
    const tree = await createStageTree(home, run, 'confirmed-spec', run.checkpoint);
    try {
      signal.throwIfAborted();
      const spec = run.pendingSpec;
      if (run.requirementsPolicy >= 2 && approvalDigest(spec, run) !== run.specification.digest) {
        throw new Error('聊天规格已变更，无法保存过期确认。');
      }
      await mkdir(resolve(tree.path, work), { recursive: true });
      await within(tree.path, work, { directory: true });
      const existing = await lstat(resolve(tree.path, paths.brief)).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const baseBrief = run.mode === 'incremental' && existing ? await readJSON(tree.path, paths.brief) : null;
      const brief = materializeBrief(spec.brief, baseBrief, run);
      const requirements = brief.version === 2 && requirementSummary(inspectRequirements(brief, run));
      await replaceWorkerOutput(tree.path, paths.product, spec.productMarkdown);
      await replaceWorkerOutput(tree.path, paths.brief, JSON.stringify(brief, null, 2) + '\n');
      if (spec.referenceImages) await importSpecImages(referenceRoot, tree.path, spec.referenceImages);
      signal.throwIfAborted();
      const commit = await checkpointStage(tree.path, 'confirmed-spec', specificationArtifacts.map(({ path }) => path));
      const artifacts = await uploadArtifacts(scope, tree.path, run, 'discovery', specificationArtifacts);
      signal.throwIfAborted();
      return await update((fresh, state) => {
        fresh.checkpoint = commit;
        fresh.specification.commit = commit;
        if (fresh.requirementsPolicy >= 2) fresh.specification.materialized = contentDigest({ brief, productMarkdown: spec.productMarkdown });
        if (requirements) fresh.requirements = requirements;
        if (run.protocolVersion >= 12) fresh.modulePlan = planModules(brief, fresh);
        publishArtifacts(state, fresh, artifacts);
        delete fresh.pendingSpec;
        record(fresh, 'spec-saved', `已保存确认规格的 Git 检查点 ${commit.slice(0, 10)}。`, 'discovery');
        beginStages(fresh);
        return fresh;
      });
    } finally {
      await closeWorktree(tree);
    }
  }

  async function executeUnit(run, stage) {
    const tree = await createStageTree(home, run, stage, run.checkpoint);
    let eventQueue = Promise.resolve();
    let eventCount = 0;
    function report(event) {
      if (++eventCount > 40 || signal.aborted || !event?.message) return eventQueue;
      eventQueue = eventQueue.then(() => update(fresh => {
        record(fresh, String(event.type ?? 'stage-log').slice(0, 80), safeDiagnostic(event.message), stage);
      })).catch(error => {
        if (!signal.aborted) console.error('[appfoundry] 阶段日志写入失败', safeDiagnostic(error.message));
      });
      return eventQueue;
    }
    try {
      signal.throwIfAborted();
      const sources = stage === 'integration' ? mergeSources(run) : [];
      const conflicts = sources.length
        ? await mergeParallel(tree.path, sources.map(id => run.parallelCommits[id]))
        : [];
      if (stage === 'debug') await restoreDebugSnapshots(store, tree.path, run);
      if (conflicts.length) {
        await report({ type: 'merge', message: `联调需要解决冲突文件：${conflicts.join('、')}` });
      }
      const execute = stage === 'prototype' && run.protocolVersion >= 34
        ? ctx => withPrototypeDraft(home, ctx, executeStage) : executeStage;
      // An approved proposal is immutable. Never invoke the author again on this path.
      const result = stage === 'discovery' && run.specification?.source === 'workbench'
        ? await saveApproval(tree.path, run) : await execute({
        stage, cwd: tree.path, run, model: run.stages[stage].model, conflicts,
        signal, onEvent: report,
        onModelUsage(usage) {
          if (!usage.images) void report({ type: 'model-usage', message: usageMessage(usage) });
        },
        async onPrototypeDraft(screens) {
          if (stage !== 'prototype' || !screens.length) return;
          try {
            const shots = await uploadArtifacts(scope, tree.path, run, stage, screens, report);
            if (!shots.length) return;
            await update((fresh, state) => {
              publishArtifacts(state, fresh, shots, { draft: true });
              record(fresh, 'prototype-preview', '已发布首稿截图，正在精修。', stage);
            });
          } catch (error) {
            signal.throwIfAborted();
            await report({ type: 'prototype-preview', message: '首稿预览暂不可用，继续精修。' + safeDiagnostic(error.message) });
          }
        },
      });
      await eventQueue;
      signal.throwIfAborted();
      validateStageResult(stage, result);
      const waiting = waitingForScope(stage, result);
      if (stage === 'discovery' && result.requirementsDraft && run.protocolVersion >= 12) {
        result.modulePlan = planModules(result.requirementsDraft, run);
      }
      const commit = waiting ? run.checkpoint :
        await checkpointStage(tree.path, stage, await checkpointPaths(tree.path, run, stage, result));
      const artifacts = waiting ? [] : await uploadArtifacts(scope, tree.path, run, stage, result.artifacts, report);
      if (requiresDirectionReview(run, stage, result) && !result.directionOptions.candidates.every(candidate =>
        hasDirectionImages(artifacts, run.stages.design.attempt, candidate))) {
        throw new Error('视觉方案截图不完整，请重试设计阶段。');
      }
      if (requiresPrototypeReview(run, stage, result) &&
          !hasReviewScreens(artifacts, run.stages.prototype.attempt)) {
        throw new Error('当前版本未发布可预览的页面截图，请重试原型阶段。');
      }
      signal.throwIfAborted();
      if (stage === 'prototype' && !waiting) await discardPrototypeDraft(home, run);
      return { stage, result, commit, artifacts };
    } finally {
      await eventQueue;
      await closeWorktree(tree);
    }
  }

  async function executeDelivery(run) {
    let delivery = run.pendingDelivery;
    if (!delivery) {
      const { commit, artifacts, result } = await executeUnit(run, 'delivery');
      await requireCleanDeliveryWorkspace(run.workspace);
      delivery = { commit, artifacts, summary: result.summary.slice(0, 2400) };
      await update(current => {
        current.pendingDelivery = delivery;
        record(current, 'delivery-start', '正在写入交付分支。', 'delivery');
      });
    }
    try {
      await withWorkspaceSignal(undefined, () => deliverWorkspace(run, delivery.commit));
    } catch (error) {
      // On the first attempt we own the only publisher. A confirmed checkout failure
      // can release the reservation. After takeover another worker may still be unwinding.
      if (!run.pendingDelivery && !await deliveryIsCheckedOut(run, delivery.commit)) {
        await update(current => {
          delete current.pendingDelivery;
        });
      }
      throw error;
    }
    return { stage: 'delivery', result: { summary: delivery.summary }, commit: delivery.commit, artifacts: delivery.artifacts };
  }

  return {
    prepareConfirmedSpecification,
    execute: (run, stage) => stage === 'delivery' ? executeDelivery(run) : executeUnit(run, stage),
  };
}
