---
name: flow-verification
description: Verify an accepted end-to-end user flow and choose visual or structured evidence that demonstrates its result.
---

# End-to-end flow and evidence

## Plan evidence

For each accepted flow, name the real entry, the action and state change, and a measurable result. Include the service response or persistence only where the flow depends on it. Choose evidence that answers the question. A screenshot demonstrates an observed layout or visible state. An event trace, request, or before-and-after assertion demonstrates sequencing or state transfer. A compact diagram or table helps compare flows or states where a visual representation clarifies the relationship.

## Exercise the flow

Use the built or running application and the registered runner. Perform the real UI action and observe the corresponding response and visible result. For a state-changing action, confirm the resulting data or reload behavior in the isolated test environment. Record the case ID, platform, starting state, and observed assertion. Capture a screenshot or trace through the existing harness when it explains the verified outcome. Keep evidence scoped to the selected flow and avoid capturing secrets or personal data.

## Diagnose evidence

Reproduce the reported failure using the registered test and identify the earliest point where the expected state diverges. Use the report, browser evidence, and service or storage state already available to distinguish a UI failure from an environment or dependency failure. Fix the responsible code and re-run the protected checks for the accepted scope.

## Review evidence

Inspect what the executed check actually asserts at the UI, service or state boundary. Read screenshots and traces only as supporting evidence for the specific conditions they show. Keep findings within the frozen cases and cite the source or test line that establishes the gap. Continue to use the workflow's pass/fail requirement and response schema.

## External references

- [Vercel verification](https://github.com/openai/plugins/blob/main/plugins/vercel/skills/verification/SKILL.md)
- [OpenAI Visualize](https://learn.chatgpt.com/docs/visualizations)
