import assert from 'node:assert/strict';
import { createController } from '../engine.mjs';
import { traceRequirements } from '../requirements.mjs';
import { addReviewCases } from '../review-probes.mjs';
import { createStore } from '../store.mjs';
import { convertArc, verifyCoverage } from './convert.mjs';

// Exercise the ordinary controller and acceptance mapping without running a
// model. The grader's case list is compared by the caller, outside conversion.
export async function auditImport(input, home) {
  const { request, trace } = JSON.parse(JSON.stringify(await convertArc(input)));
  const controller = createController(createStore({ home, url: '', key: '' }));
  const run = await controller.startFromSpec(request);
  try {
    assert.equal(run.currentStage, 'design');
    assert.equal(run.status, 'queued');
    assert.equal(run.specification.digest, trace.digest);
    const cases = [];
    const { brief } = request.spec;
    addReviewCases(cases, brief.flows, run.specification.probes);
    const rows = traceRequirements(brief, run, { cases }).rows;
    const pages = new Set(rows.map(row => row.page.id));
    for (const image of trace.images) assert(pages.has(image.page.replaceAll('_', '-')), image.page);
    assert.deepEqual(cases.map(c => c.id), trace.scenarios.map(s => s.acceptance));

    // Drop both sides of a mapping. The smaller specification must still
    // pass native preflight, so a stale digest alone cannot explain detection.
    const reduced = structuredClone({ request, trace });
    const index = Math.floor(cases.length / 2);
    const [missing] = reduced.trace.scenarios.splice(index, 1);
    reduced.request.spec.probes.splice(index, 1);
    const review = await controller.assess_requirements({ ...reduced.request, ...reduced.request.spec });
    assert(review.readyForReview);
    reduced.request.spec.approvedDigest = reduced.trace.digest = review.digest;
    assert.throws(() => verifyCoverage(input, reduced), error => error.message.includes(missing.id));

    const steps = trace.scenarios.flatMap(item => item.steps);
    return { trace, summary: { digest: trace.digest, workflow: run.workflow, entryStage: run.currentStage,
      features: rows.length, pages: pages.size, probes: cases.length, steps: steps.length,
      requirementRefs: steps.flatMap(s => s.requirements).length, imageRefs: steps.flatMap(s => s.images).length,
      detectedOmission: missing.id } };
  } finally {
    await controller.cancel({ runId: run.id });
  }
}
