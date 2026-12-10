import { isDeepStrictEqual } from 'node:util';
import { assert, isRecord } from './stage-files.mjs';
import { validateBriefData } from './stage-validation.mjs';

const MAX_SPEC_FILE_BYTES = 40 * 1024;

function audienceFields({ id, name, needs }) {
  return { id, name, needs: [...needs] };
}

function flowFields({ id, platform, audienceId, trigger, steps, success, edgeCases }) {
  return { id, platform, audienceId, trigger, steps: [...steps], success, edgeCases: [...edgeCases] };
}

export function normalizeConfirmedSpec(spec, run) {
  assert(isRecord(spec), '请提供已确认的产品规格。');
  const { revision = 1, productMarkdown, brief } = spec;
  assert(Number.isSafeInteger(revision) && revision > 0, '规格修订号必须为正整数。');
  assert(typeof productMarkdown === 'string' && productMarkdown.trim() && !productMarkdown.includes('\0'),
    '已确认的产品规格需要非空的 Markdown 正文。');
  assert(Buffer.byteLength(productMarkdown) <= MAX_SPEC_FILE_BYTES, '产品规格正文不能超过 40 KiB。');
  validateBriefData(brief, run, { partial: run.mode === 'incremental' });
  assert(Buffer.byteLength(JSON.stringify(brief)) <= MAX_SPEC_FILE_BYTES, '结构化产品规格不能超过 40 KiB。');

  return {
    revision,
    productMarkdown,
    brief: {
      version: 1,
      audiences: brief.audiences.map(audienceFields),
      flows: brief.flows.map(flowFields),
      ...(run.mode === 'incremental' && { changedFlowIds: [...brief.changedFlowIds] }),
    },
  };
}

export function materializeBrief(brief, baseBrief, run) {
  if (run.mode !== 'incremental' || baseBrief == null) return validateBriefData(brief, run);

  // A previous new-project brief need not contain an incremental scope.
  validateBriefData({ ...baseBrief, changedFlowIds: [] }, { mode: 'incremental', platforms: [] });
  const flows = new Map(baseBrief.flows.map(flow => [flow.id, flow]));
  const changed = new Set(brief.changedFlowIds);

  for (const flow of brief.flows) {
    const previous = flows.get(flow.id);
    if (!changed.has(flow.id)) {
      assert(previous && isDeepStrictEqual(flowFields(previous), flowFields(flow)),
        `未列入 changedFlowIds 的用户流程不能新增或修改：${flow.id}。`);
      continue;
    }
    assert(!previous || previous.platform === flow.platform,
      `已有用户流程的平台不能变更：${flow.id}。`);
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
    ...baseBrief,
    audiences: [...audiences.values()],
    flows: [...flows.values()],
    changedFlowIds: brief.changedFlowIds,
  }, run);
}
