# Web journeys

Protocol 24 extends the existing v2 brief. A product author describes the action and expected result using controls already named on a feature page. The controller compiles these references before approval. This works with a native brief or with an importer such as the [Ctrip experiment](../benchmarks/arc/ctrip/page-checks.mjs). No benchmark runner is needed for native projects.

## Derive a draft from the PRD

Protocol 25 runs the [Web mapping pass](../lib/web-mapping.mjs) during discovery. In chat, call `assess_requirements` with `deriveWeb: true`, a v2 `brief`, `platforms: ["web"]` and `productMarkdown`. Supply the idea, source links and assurance rules for approval. The read-only result contains the proposed `preparedBrief`, source references under `webMapping.derived`, and the normal `questions`. The input remains unchanged.

For example, a feature with a single initial state and the clause `Click "Details" to show the "Order summary" heading.` produces a button, a heading, a second page state and a two-step browser journey. In Chinese, `点击“详情”按钮后显示“订单摘要”标题。` produces the corresponding Chinese journey. Review the roles, exact names, regions and initial state. The parser uses quoted labels with local action or role cues. Existing bindings take precedence. Unchanged incremental flows and non-Web features are left alone.

1. During discovery use `node .appfoundry/check-draft.mjs --web-mapping` to preview the proposal. The worker applies it before the independent review. Ownership comes from links to a single feature, its expected behavior, or a single-feature draft before source linking. Multi-owner clauses cannot establish a control's page.
2. Resolve open questions about the trigger, visible result or scope of repeated actions. The worker asks up to four at a time. Capture answers on the feature, update the relevant controls and paths, and link answered decisions to their sources and checks. Explicit exclusions need a reason. Missing answers block approval.
3. Reassess the updated brief. Inspect the remaining `webCoverage` gaps and review the complete proposal. After approval, send that exact prepared brief and the matching digest to `start_from_spec`. The handoff never silently regenerates approved controls.

Parsing is conservative. A source can explain the behavior while leaving the role, container or page ambiguous. Such a feature may still lack executable coverage. A mapped control can also lack a journey. Both counts are separate from browser results.

Protocol 28 adds [source-linked browser comparisons, repeatable page interactions and optional mutation checks](web-outcomes.md). Inspect `webOutcomes` to distinguish visiting a feature from comparing its result.

From protocol 30 a [bound decision table](decision-tables.md) can generate additional paths under the same approval. The compiler records the initial values, every single change in both directions and all expected readings. Each path has its own browser receipt.

Protocol 32 adds [saved records, controlled differences and real reloads](web-records.md). An explicit recall clause can connect two already declared pages. Review the save examples, record key and destination comparisons before approval.

## Example

Suppose the feature ID is `choose-trip`. Its page can declare that choosing a round trip reveals a return date control.

```json
{
  "id": "search",
  "route": "/",
  "states": ["default", "round-trip"],
  "controls": [
    {
      "key": "round", "state": "default", "critical": true,
      "role": "radio", "name": "Round trip", "names": { "zh-CN": "往返" }
    },
    {
      "key": "return", "state": "round-trip", "critical": true,
      "role": "button", "name": "Return date", "names": { "zh-CN": "返程日期" }
    }
  ],
  "journeys": [
    {
      "id": "choose-return", "locale": "en", "preview": true,
      "steps": [
        { "feature": "choose-trip", "control": "round", "action": "check" },
        { "feature": "choose-trip", "control": "return", "action": "observe" }
      ]
    }
  ]
}
```

Attach the journey to the first feature. Each subsequent step names a feature for the same actor. Omit `control` for the primary `page.entry`. Reference companions by stable key, independent of their order. Keep journey IDs unique across the project. Choose `en` or `zh-CN` per journey. A translated name overrides the base name for that locale. Use `within` for a named ancestor or an array ordered from outermost to innermost. Each level must resolve uniquely.

| Action | Required observation |
| --- | --- |
| `observe` | Find one visible, enabled target by role and exact accessible name. Companions can include headings and, from protocol 26, named regions and dialogs. |
| `fill` | Enter a nonsecret example `value`. The field must remain nonempty. Autocomplete can normalize the text. |
| `value` | Compare the field value exactly with the supplied `value`. |
| `check` | Ensure a radio, checkbox or switch is checked. |
| `click` | Click a button, link or tab. Follow a page change with an observation or action on the destination. |
| `capture` | Record a typed, nonsecret value for a later comparison in the same journey (protocol 28). |
| `assert` | Compare the rendered value with an approved fact, an earlier capture or an amount plus an approved change (protocol 28). |
| `selectDate` | Click a button, choose one enabled date in the visible dialog, verify dismissal and the displayed selection. |
| `records` | Verify specific identities, a complete set, an ordered list or a positive empty state in a named collection. |
| `openRecord` | Recheck a row and open it by identity. Compare the original values on arrival. |
| `removeRecord` | Remove one record using its own button and verify the exact remaining set. |
| `reload` | Reload the actual document and repeat the previous block of comparisons. |

For `selectDate`, supply e.g. `"date":{"daysFromToday":2,"timeZone":"Asia/Shanghai","formats":["iso","long"]}`. Supported formats are `iso`, `long` and `short-weekday`. A date button or grid cell may have a price suffix. Keep the trigger's accessible name stable and show the selected date in the trigger or a time element with an ISO date.

For a record-specific action, define a primary entry with `transfer`, use a placeholder such as `Flight ${flight}` in the group name, and supply `"parameters":{"flight":"JD5162"}` on the click. The worker checks the selected record and compares all declared carry fields at the destination feature and state. See the [booking example](../benchmarks/arc/ctrip/page-checks.mjs). Never include credentials or personal data. Examples are stored in the approved plan.

## Check the state before and after an action

From protocol 26, a visible control can anchor a check for other controls that must be absent. For the trip example above, use these steps when a one-way trip must initially hide the return date.

```json
[
  { "feature": "choose-trip", "control": "round", "action": "observe", "absent": ["return"] },
  { "feature": "choose-trip", "control": "round", "action": "check" },
  { "feature": "choose-trip", "control": "return", "action": "observe" }
]
```

- Use up to 16 distinct companion keys on the anchor's feature. Each belongs to a different state from the anchor. Observe each companion with `observe` or `value` on the other side of an action in the same journey. This also supports checking dismissal. A missing page or misspelled target cannot establish success.
- The driver requires each named ancestor to be visible and unique in both states. It checks for zero accessible or visible matches of the localized role and name in that scope. When a whole dialog disappears, reference the dialog itself. This checks the instant at the anchor. It cannot rule out a later flash or detect unrelated text rendered under a different role.
- For automatic mapping, link both statements to the same feature. For example, `The "Order summary" region is initially hidden.` and `Click "Details" to show the "Order summary" region.` supply separate evidence. The derived target records `absenceSource` alongside the source of the action. A reveal alone leaves the initial state unspecified. Explicit bindings take priority.
- Review `webCoverage.journeys[].absences` by one-based step number and control ID. Only positive steps count toward control coverage. The compiled journey and its negative checks are part of the approval digest.

## Web task previews from protocol 33

With [Web task generation](web-task-generation.md), the multi-page preview plays active journeys through their destination pages for each group with trials. The first-segment rule below applies to the earlier single-page preview. Live application checks remain mandatory.

## What the checks establish

1. Review `webCoverage` in `assess_requirements`. It lists features with no control and declared controls outside journeys. A `critical:true` control must occur in at least one journey. Broken references, incompatible actions, actor changes and mismatched transfer destinations block approval. Each path has 2–40 steps, includes an action and ends with `observe` or `value`. The compiler also accepts `assert` from protocol 28 and `records` from protocol 32 as final steps. A final `reload` expands to the repeated comparisons. A feature lacking a declaration remains a review gap. Human review determines whether the chosen paths express the intended behavior.
2. Set `preview:true` for paths that can start on an isolated React prototype. The worker checks the initial segment in desktop and mobile viewports. It locates the first cross-page control and stops before clicking it. This gives early feedback without simulating subsequent screens.
3. The worker freezes the expanded paths and replay driver at contracts. In `tests/appfoundry/web-e2e.mjs`, export `async openJourney({actor, locale, route, state})`. Return `{page, close}` with a fresh Playwright page at the requested initial state and an async cleanup function. Prepare real prerequisites only. The worker performs the actions and observations. Keep the existing adapter and `recordFeature` checks for regular scenarios and individual page states.
4. Inspect execution separately. Each journey creates a Web E2E scenario. Incremental runs select it if any referenced flow changed. The first failed step stops that journey. A later step in that path remains unverified. Approval and static coverage alone cannot establish that a user can complete a flow.

For an approved action spanning multiple actors, declare [a cross-role handoff](web-task-generation.md#cross-role-handoffs) over separate journeys in the v2 brief. Each actor opens a fresh browser session against one shared store. See the [complete example](photo-handoff.example.mjs), [compiler](../lib/web-journeys.mjs), [runtime](../lib/web-journey-runner.mjs) and [browser tests](../test/web-journeys.test.mjs).

## Bind interaction evidence to the source page

Protocol 27 checks the relation between page transitions in `pages.json` and Web UI cases in `acceptance.json`. A journey can visit several pages. Each recorded transition belongs to the page where the action starts.

- Declare `pageIds` on a UI case. Each page must be in one of the case's flows. A case without page IDs can supply evidence only when its flows identify a single Web product page.
- On a shared page, link each transition to the source page's relevant `flowIds`. For example, a dashboard used by both ordering and returns can give the "Request refund" transition `"flowIds":["returns"]`. A genuinely shared action can name more than one flow. The case and its browser check must cover the entire set. When omitted, the page and case must share exactly one flow. The compiler never uses array order to decide ownership.
- For several cases on one page, name the relevant `transitionIds` on each specialized case. An explicit transition takes precedence over a general page case. An explicit page takes precedence over a flow-only case. Equal candidates and missing links block the freeze.
- For example, opening a receipt on an orders page can use `"pageIds":["orders"], "transitionIds":["open-receipt"]`. Give the receipt's own UI case `"pageIds":["receipt"]`. Reordering the cases preserves both links.

Earlier protocols retain their original flow matching. Brand and localization checks remain separate from these cases.

For a page that loads in stages, await the actual control inside the changing region before calling `recordInteraction`. A persistent header can appear while session or route data is still loading. The probe waits up to five seconds for one visible region before collecting its initial state and rechecks the source route. Duplicate regions and sidebars invalidate the measurement. The probe never retries an action to obtain a passing result.

## Describe workspace selection

Protocol 27 distinguishes a visible sidebar from a selected record. The default workspace page has a selected record. Set `workspaceSelection: "none"` on a workspace page such as a list or a settings view where no sidebar record is selected. The worker derives the start and end conditions from the source and destination pages.

| From | To | Required evidence |
| --- | --- | --- |
| None | None | No current object link in the sidebar and no object marker on the changing region at either endpoint. |
| None | Selected | The record identified by the actual click or keypress matches the destination region and its unique visible current sidebar link. |
| Selected | None | The initial region and current sidebar link agree. The destination clears both selections. |
| Selected | Selected | A normal view change retains the selected object. An object switch must prove the requested change, return to the original record and survive rapid reversal. |

Put `data-af-object` on a selectable row or its action when opening a record from a list. A current navigation section can use `aria-current` without an object marker. A hidden current object link, duplicate current links or an empty object ID cannot prove the unselected state. All workspace transitions still require the desktop sidebar, preserved regions, a visible change and real input. Use the actual drawer panel for the narrow navigation measurement.

## Read a value inside a repeated row

In application tests, use `rowWithText` from `.appfoundry/web-journey-runner.mjs` when a list or table has an exact, visible text label inside each row. First identify the surrounding list or region. A Playwright `has` filter starts from each candidate row. Reusing the surrounding region inside that filter requires a second copy of the region inside the row.

```js
const receipt = page.getByRole('region', { name: 'Receipt', exact: true });
const rows = receipt.getByRole('row');
const total = rowWithText(rows, 'Total');
await expect(receipt).toBeVisible();
await expect(total).toHaveCount(1);
await expect(total).toBeVisible();
await expect(total.getByRole('cell')).toHaveText(expectedTotal);
```

This example uses a row header and a single data cell. The helper keeps all matches and re-evaluates after updates. Check visibility, uniqueness and the actual value independently. For a removal, observe the row before the action and confirm the containing list still exists afterward.

## Check readiness and focus after dismissal

Wait for the observable prerequisite of each measurement. A document can finish loading before the application has restored the session, title or list. A viewport resize can finish before the navigation drawer has rendered. Use the original session response or a user-visible ready state. A second initialization can replace the first session while a form is active.

For dialogs that defer focus restoration, check two paths in fresh browser contexts. Dismissing the dialog should focus the agreed return target. Moving focus immediately after dismissal should preserve the user's new choice. The following application-test fragment exercises the interval before the next paint with a Playwright page clock. Open the real dialog first. Run once with `move` false and once with it true.

```js
const now = Date.now();
await page.clock.install({ time: now });
await page.clock.pauseAt(now + 1000);
await page.keyboard.press('Escape');
await expect(dialog).toBeHidden();
if (move) await nextField.focus();
await page.clock.runFor(50);
await expect(move ? nextField : returnTarget).toBeFocused();
```

Use this check for synchronous dismissal with deferred focus. If the dialog animates its exit, advance the clock through the documented transition. Keep the normal keyboard journey as well.

## Test a pending request or an outage

For a form that stays editable during a request, identify the fields that determine the result. Exercise both an independent edit and an edit that invalidates an earlier result. Check the final UI and stored state after the real response arrives. Keep the ordinary success path connected to the service.

In application-authored browser tests, import `withWebRequest` from `.appfoundry/web-journey-runner.mjs` when available. It handles the first same-origin request matching the method, exact pathname and optional query fields. Concurrent retries can still reach the service. A missing request fails the test. The frozen journey driver performs no network interception.

```js
const request = { method: 'POST', path: '/api/estimate' };
const submit = () => page.getByRole('button', { name: 'Estimate' }).click();
const note = page.getByRole('textbox', { name: 'Note' });
await withWebRequest(page, {
  ...request,
  whilePending: () => note.fill('Leave at reception'),
}, submit);
await expect(page.getByRole('status')).toHaveText('Estimate ready');
await expect(note).toHaveValue('Leave at reception');
```

For a specified failure, replace `whilePending` with `failure: { status: 503, json: { retryable: true } }` using the application's error contract. Check that the first attempt produced no write, retry through the UI, then check the actual persisted result. Use a separate test for a lost response after a successful write.
