import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

// A killed CLI may leave no generation.json. Append completed observations
// immediately, without storing model text, shell output or raw prompts.
export function generationLog(home, started, resumed = false) {
  const path = join(home, 'metrics.jsonl');
  const origin = Date.parse(started.createdAt);
  function append(type, fields) {
    const elapsedMs = Date.now() - origin;
    appendFileSync(path, JSON.stringify({ type, elapsedMs, ...fields }) + '\n', { mode: 0o600 });
  }
  append(resumed ? 'resume' : 'start', { runId: started.id, protocol: started.protocolVersion, digest: started.specification.digest,
    model: started.models.prototype, createdAt: started.createdAt });
  return {
    checkpoint({ currentStage, status, previewPending, checkpoint }) {
      append('checkpoint', { currentStage, status, previewPending, checkpoint });
    },
    observe(ctx) {
      const scope = { stage: ctx.stage, phase: ctx.run.previewPending ?? 'draft' };
      append('stage', scope);
      return {
        ...ctx,
        onModelUsage(usage) {
          const { input_tokens, cached_input_tokens, output_tokens, images } = usage;
          append('usage', { ...scope, input_tokens, cached_input_tokens, output_tokens, images,
            pass: usage.pass, session: usage.session, promptBytes: usage.promptBytes, fullPromptBytes: usage.fullPromptBytes });
          ctx.onModelUsage?.(usage);
        },
        onModelTiming(timing) {
          const { pass, seconds, failed } = timing;
          append('timing', { ...scope, pass, seconds, failed });
          ctx.onModelTiming?.(timing);
        },
      };
    },
  };
}
