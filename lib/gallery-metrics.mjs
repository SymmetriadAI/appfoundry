import { tokenTotals } from './model-usage.mjs';
import { moduleManifest } from './module-handoff.mjs';
import { assert, readJSON } from './stage-files.mjs';
import { deliveryIsCheckedOut, requireCleanDeliveryWorkspace } from './workspace.mjs';
import { verifyFreeze } from './stage-plan.mjs';

// Report measured counters even if some calls failed before returning usage.
// Cached prompt tokens are a subset of input tokens.
export function galleryMetrics({ calls, usage, attempts }) {
  const turns = usage.filter(row => !row.images);
  const totals = tokenTotals(turns);
  const { cache_hit_rate, uncached_input_tokens, ...tokens } = totals;
  const verifies = attempts.filter(a => a.stage === 'verify' && typeof a.passed === 'boolean');
  const evaluated = verifies.filter(a => !a.infrastructure);
  return {
    usageComplete: turns.length > 0 && turns.length === calls.length && totals.uncached_input_tokens !== null && totals.output_tokens !== null &&
      attempts.every(a => !a.start || a.end),
    tokens, cache: { cache_hit_rate, uncached_input_tokens },
    usageByStage: Object.fromEntries([...new Set(turns.map(row => row.stage).filter(Boolean))].map(stage =>
      [stage, tokenTotals(turns.filter(row => row.stage === stage))])),
    resumedCalls: turns.filter(row => row.session === 'resumed').length,
    images: usage.filter(row => row.images).length,
    callCount: calls.length, reportedTurns: turns.length,
    correctionCalls: calls.filter(c => c.pass === 'repair' || c.pass === 'logo-repair').length,
    infrastructureFailures: verifies.length - evaluated.length,
    firstAttemptPassed: verifies[0]?.passed ?? null,
    firstPass: evaluated[0]?.passed ?? null,
    firstCommandsPassed: evaluated[0]?.commandsPassed ?? null,
    verificationAttempts: evaluated.length,
    assistedRepairs: attempts.filter(a => a.stage === 'debug' && a.repairNote).length,
  };
}

// Count the bundled portion of the chosen scope only on the actual delivered
// checkout. Import reachability, helper checks and application cases are separate.
export async function deliveryCoverage(run) {
  if (run.status !== 'completed' || !run.deliveryCommit) return null;
  assert(await deliveryIsCheckedOut(run, run.deliveryCommit), 'Inspect the original delivery checkout to measure module reuse.');
  await requireCleanDeliveryWorkspace(run.workspace);
  await verifyFreeze(run.workspace, run, { checks: true });
  const manifest = await readJSON(run.workspace, moduleManifest);
  const { modules, bindings } = manifest;
  const { evidence, review } = run.verification;
  const passed = evidence.filter(check => check.passed);
  const items = modules.map(mod => {
    const binding = bindings.find(b => b.id === mod.id);
    const cases = mod.cases.map(c => c.id);
    const bundled = binding.source === 'bundled';
    const helper = bundled ? passed.some(e => e.kind === 'module' && e.id === 'kit-' + mod.id) : null;
    const application = cases.length > 0 && cases.every(id => passed.some(e =>
      ['web-e2e', 'backend'].includes(e.kind) && e.caseIds?.includes(id)));
    const reviewed = review?.passed === true && cases.every(id => review.reviewedCaseIds.includes(id));
    return { ...binding, cases, helper, application, reviewed,
      verifiedReuse: bundled && helper && application && reviewed };
  });
  return { selected: items.length, bundled: items.filter(m => m.source === 'bundled').length,
    verified: items.filter(m => m.verifiedReuse).length, items };
}
