import { isDeepStrictEqual } from 'node:util';
import { assert, isRecord } from './stage-files.mjs';
import { validateBriefData } from './stage-validation.mjs';
import { approvalDigest, compileAssurance } from './assurance.mjs';
import { reviewProbes } from './review-probes.mjs';
import { referenceManifest } from './spec-images.mjs';
import { inspectRequirements } from './requirements.mjs';

export const MAX_PRODUCT_BYTES = 512 * 1024;

function audienceFields({ id, name, needs, market }) {
  return { id, name, needs: [...needs], ...(market && { market }) };
}

function flowFields({ id, platform, audienceId, trigger, steps, success, edgeCases, features, removedFeatures }) {
  return { id, platform, audienceId, trigger, steps: [...steps], success, edgeCases: [...edgeCases],
    ...(features && { features: structuredClone(features) }),
    ...(removedFeatures && { removedFeatures: structuredClone(removedFeatures) }) };
}

export function assessConfirmedSpec(spec, run) {
  assert(isRecord(spec), '请提供已确认的产品规格。');
  const { revision = 1, productMarkdown, brief } = spec;
  assert(Number.isSafeInteger(revision) && revision > 0, '规格修订号必须为正整数。');
  assert(typeof productMarkdown === 'string' && productMarkdown.trim() && !productMarkdown.includes('\0'),
    '已确认的产品规格需要非空的 Markdown 正文。');
  const extended = brief?.version === 2 && run.protocolVersion >= 16;
  const productLimit = extended ? MAX_PRODUCT_BYTES : 40 * 1024;
  assert(Buffer.byteLength(productMarkdown) <= productLimit, '产品规格正文不能超过 ' + productLimit / 1024 + ' KiB。');
  validateBriefData(brief, run, { partial: run.mode === 'incremental' });
  const limit = extended ? 1024 : brief.version === 2 && run.protocolVersion >= 14 ? 512 : 40;
  assert(Buffer.byteLength(JSON.stringify(brief)) <= limit * 1024, '结构化产品规格不能超过 ' + limit + ' KiB。');

  const accepted = {
    revision,
    productMarkdown,
    brief: {
      version: brief.version,
      ...(brief.scope !== undefined && { scope: structuredClone(brief.scope) }),
      audiences: brief.audiences.map(audienceFields),
      flows: brief.flows.map(flowFields),
      ...(brief.assurance !== undefined && { assurance: structuredClone(brief.assurance) }),
      ...(run.mode === 'incremental' && { changedFlowIds: [...brief.changedFlowIds] }),
    },
  };
  const report = brief.version === 2 && inspectRequirements(accepted.brief, run, { partial: run.mode === 'incremental' });
  const review = brief.assurance && compileAssurance(accepted, run, report);
  if (spec.probes !== undefined || spec.referenceImages !== undefined) {
    assert(extended && review, '验收步骤和参考图需要已预检的版本 2 规格。');
    if (spec.probes !== undefined) {
      accepted.probes = reviewProbes(spec.probes, review.ledger, accepted.brief);
      assert(Buffer.byteLength(JSON.stringify(accepted.probes)) <= 512 * 1024, '验收步骤不能超过 512 KiB。');
      review.probes = accepted.probes;
    }
    if (spec.referenceImages !== undefined) {
      assert(run.mode === 'new', '参考图导入仅支持新建项目。');
      accepted.referenceImages = referenceManifest.parse(spec.referenceImages);
      const features = new Set(accepted.brief.flows.flatMap(f => f.features.map(v => v.id)));
      for (const image of accepted.referenceImages) {
        if (image.features) assert(image.features.every(id => features.has(id)) &&
          new Set(image.features).size === image.features.length, 'Invalid reference image features: ' + image.name);
      }
      review.referenceImages = accepted.referenceImages;
    }
    review.digest = approvalDigest(accepted, run);
  }
  return { accepted, report, review };
}

export function normalizeConfirmedSpec(spec, run) {
  return assessConfirmedSpec(spec, run).accepted;
}

export function materializeBrief(brief, baseBrief, run, options) {
  if (run.mode !== 'incremental' || baseBrief == null) return validateBriefData(brief, run, options);

  // A previous new-project brief need not contain an incremental scope.
  // Assurance describes a single delta. Prior source IDs and roles belong to the previous run.
  const { assurance: previousAssurance, scope: previousScope, ...baseline } = baseBrief;
  validateBriefData({ ...baseline, changedFlowIds: [] }, { mode: 'incremental', platforms: [] });
  const flows = new Map(baseBrief.flows.map(flow => [flow.id, flow]));
  const changed = new Set(brief.changedFlowIds);
  assert(brief.version >= baseBrief.version, '不可降级已有的功能规格，请提交 brief.version=2。');

  for (const flow of brief.flows) {
    const previous = flows.get(flow.id);
    if (!changed.has(flow.id)) {
      assert(previous && isDeepStrictEqual(flowFields(previous), flowFields(flow)),
        `未列入 changedFlowIds 的用户流程不能新增或修改：${flow.id}。`);
      continue;
    }
    assert(!previous || previous.platform === flow.platform,
      `已有用户流程的平台不能变更：${flow.id}。`);
    for (const feature of previous?.features ?? []) {
      assert(flow.features?.some(f => f.id === feature.id) || flow.removedFeatures?.some(f => f.id === feature.id),
        '已确认功能不可静默移除，请在 removedFeatures 记录原因：' + feature.id);
    }
    flows.set(flow.id, { ...previous, ...flow });
  }

  const affectedAudiences = new Set();
  const unaffectedAudiences = new Set();
  for (const flow of flows.values()) {
    const scope = changed.has(flow.id) ? affectedAudiences : unaffectedAudiences;
    scope.add(flow.audienceId);
  }
  const audiences = new Map(baseBrief.audiences.map(audience => [audience.id, audience]));
  for (const audience of brief.audiences) {
    const previous = audiences.get(audience.id);
    if (previous && (!affectedAudiences.has(audience.id) || unaffectedAudiences.has(audience.id))) {
      assert(isDeepStrictEqual(audienceFields(previous), audienceFields(audience)),
        `受众 ${audience.id} 不属于本次变更的专用范围。请保留原定义，或为变更流程使用新的受众 ID。`);
      continue;
    }
    audiences.set(audience.id, { ...previous, ...audience });
  }

  return validateBriefData({
    ...baseline,
    version: brief.version,
    ...(brief.assurance !== undefined && { assurance: brief.assurance }),
    audiences: [...audiences.values()],
    flows: [...flows.values()],
    changedFlowIds: brief.changedFlowIds,
  }, run, options);
}
