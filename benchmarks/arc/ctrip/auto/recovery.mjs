// A retry starts a new independent review. Never re-author a frozen scope,
// increase the Playwright attempt count, or loop on identical feedback.
export function recoveryDecision(run, events, { manual = false } = {}) {
  if (run.status !== 'failed') return;
  if (run.currentStage === 'integration' && run.planDigest && manual) return { type:'retry' };
  if (run.planDigest || !['discovery','prototype'].includes(run.currentStage)) return;
  if (run.currentStage === 'prototype') return manual ? { type:'retry' } : undefined;
  const stage = run.stages.discovery;
  const last = events.findLast(e=>e.at >= stage.startedAt &&
    ['requirements-repair','requirements-unresolved'].includes(e.type));
  const previous = last?.message;
  const feedback = !previous || run.error.startsWith('Codex CLI failed') || previous.startsWith(run.error)
    ? previous : [previous,run.error].join('\n');
  if (manual) return { type:'retry', feedback };
  const retried = events.filter(e=>e.type === 'auto-retry');
  if (retried.length >= 4 || retried.some(e=>e.message === run.error)) return;
  const timeout = /^Codex CLI failed \(\d+\)\. workspace routing discovery timed out/.test(run.error);
  if (!timeout && !(last?.type === 'requirements-unresolved' && previous?.startsWith(run.error))) return;
  return { type:'auto-retry', feedback };
}
