# Check saved records across pages and reloads

A calendar can display the right number of events and still open the latest one on every click. To distinguish those behaviors, save two events with the same title on different days. Open the first one after saving the second and compare both fields at the destination.

Protocol 32 adds these checks to [Web journeys](web-journeys.md). The compiler checks the references and data flow. The frozen browser worker reads the values, identifies the row, performs the action and checks the outcome. The application adapter supplies only the initial browser session and cleanup.

## Try the preflight

Run these commands after the locked install. The last command needs Chromium.

```sh
node examples/industry/saved-events.mjs
node --test test/record-markdown.test.mjs test/web-record-mapping.test.mjs test/web-records.test.mjs
node --test test/web-record-flow.test.mjs test/web-record-runner.test.mjs
```

The [runnable brief](../examples/industry/saved-events.mjs) calls `assess_requirements` with `deriveWeb: true`. It writes no project and grants no approval.

| Stage | Requirement supplied | Inspect |
| --- | --- | --- |
| `partial` | A saved event reopens with its original fields. | An unanswered question about events with the same title blocks review. |
| `single` | The author specifies that both dates coexist in ordinary prose. | A ten-step path checks one saved event. The coexistence policy still lacks a two-record test. |
| `pair` | A precise coexistence clause and two save examples define the difference. | A 17-step path checks both records and reopens the earlier save. The linked decision points to step 14. |
| `described` | Each link has the event title as its accessible name. Its date is a separate description. | The same 17 steps disambiguate two identically named links and reject a date associated with the wrong link. |

In a discovery workspace, run `node .appfoundry/check-draft.mjs --web-mapping` to inspect the proposed brief. Review `webMapping.derived`, `webMapping.recordReview`, `questions` and `webCoverage.unvisited` together. A source-linked history clause can raise a question about recall, collisions, removal scope or retention. Resolve each open decision and link its actual answer. The ARC importer lists record gaps in its trace and leaves its input unchanged.

## Derive a cross-page check

Use the following supported sentences with the product's actual labels. The first sentence links directly to the source and destination feature IDs. The second links to the saving feature. Include its `feature.web-record-collision` target as well when the coexistence check supplies evidence for that decision.

> Clicking "Save" adds a link "{Title} {Day|long}" to "Saved events" that restores these fields on "Event details".
>
> In "Saved events", records that differ only in "Day" coexist.

Both features must belong to one current Web flow. The destination feature title and the displayed field names must match exactly in the journey locale. The two pages must be distinct. The [parser](../lib/record-markdown.mjs) accepts a link or button and supports English and Chinese wording. See the [localization and rejection tests](../test/record-markdown.test.mjs).

1. Supply a full journey with one `fill` or `selectDate` per key field, a click on the named save button and an observation of the named collection. Leave account setup to the isolated session. A date slot needs its presentation format.
2. For the second sentence, supply two such journeys in save order. Only the specified literal or calendar offset may differ. The time zone, controls, other values and actions stay the same. Both saves must be possible from the same state.
3. The compiler retains the original journeys and appends a separate `restore-prd-…` journey. It captures the inputs before each click, checks the first saved row, checks both rows together and opens the first by identity. Every captured field is compared before the next interaction.
4. Missing inputs, ambiguous names and incompatible examples require clarification. Update the original paths and rederive. Approval reconstructs the generated path from the current clauses, even when a caller submits a prepared brief directly. It rejects stale or missing generated steps.

For the paired example the second list check and the next action are exactly these two steps.

```json
[
  {
    "feature": "reading", "control": "saved", "action": "records", "source": "prd-5",
    "items": ["saved", "second"], "match": "contains",
    "differBy": ["field-2", "other-field-2"]
  },
  {
    "feature": "reading", "control": "saved", "action": "openRecord",
    "source": "prd-1", "record": "saved"
  }
]
```

The test compares the actual captured values for every field. A title changed by a date picker fails step 14. Opening the latest save instead of the earlier one fails the date check at step 17.

## Distinguish the action name from the record key

Some calendars put the title in a link and the day next to it. In that layout, use this first sentence instead, keeping the coexistence clause and both examples.

> Clicking "Save" adds a link "{Title}" described by "{Day|long}" to "Saved events" that restores these fields on "Event details".

The first record now uses `"name":[{"capture":"field-1"}]` and a separate `"dateDescription":{"capture":"field-2","format":"long"}`. Give the action a single `aria-describedby` reference to a visible `time` element outside it in the same list item. The ID must be unique in the document. The worker checks the date, caption and reference before selecting by the combined identity. Keep the date in the destination comparisons. Inline dates still require the full action name.

## Write other journeys explicitly

Use `page.journeys[].records` for cases such as picker labels, same-page results, deletion and ordered history. The [library fixture](../test-support/record-project.mjs) has a complete example including individual deletion and clearing. Give each step a source linked to the feature that owns its target. Keep each journey within 40 steps after expansion. These operations require a full application.

| Element | Contract |
| --- | --- |
| `records` declaration | Declare 1–12 unique IDs. Each item has a `link` or `button` role and a `name` array composed of literals and captures. Use 1–8 nonsecret fields from distinct controls captured together on one page. The next active step must be a click. |
| Date | Use `read: "date"` and one of `iso`, `long`, `short` or `short-weekday` on the name part. Show at most one date per key. A visible `time` element must have a valid ISO calendar date and a matching full caption. Declare a separate description only when it is part of the approved layout. |
| Picker | A part such as `{"capture":"city","label":"Shanghai"}` may display the label alone if the captured value contains that label followed by a code in parentheses. Compare the full original value on arrival. |
| `records` action | Target a uniquely named region, group, complementary landmark or dialog. Each requested row must be a distinct semantic list item with one matching, enabled action. Its visible and accessible names must both match. Use `contains` to allow other rows, `exact` for the full set or `ordered` for the full sequence. |
| `differBy` | Supply two capture names in item order. The two records must use the same field layout from separate saves. Only this pair may differ, and its values must differ. A count alone gives no such evidence. |
| `openRecord` | Immediately follow the list check in the same collection. The worker resolves the row again. Check all key fields with `assert` and `expect.sameAs` on distinct destination controls. Across pages the URL must change to the declared same-origin route. On one page, first observe a result that was absent before the click. |
| `removeRecord` | Name the record and its separate removal `button` within that row. Check complete membership before and after. Every other record must remain. |
| Empty result | Use `match: "exact"`, `items: []` and a literal `empty` message. Show the populated collection elsewhere in the journey across a click or removal. The empty collection must show the message and no rows, links or buttons. Place unrelated actions outside this scope. |
| Result count | Use `assert` with `read: "itemCount"` on a named collection and a source-linked positive integer fact. Zero requires the explicit empty contract. |

## Verify a real reload

Attach `reload` to the final control of a continuous block of comparisons. Use `repeat` from 1 to 12, defaulting to 1. Each comparison must be on the same feature and state. Eligible checks are `value`, `assert`, `records` and an `observe` with a paired absence. The compiler copies these checks after the reload with one-based `restoredFrom` references. It retains the original captures.

Two precise forms can append a reload to one unambiguous, complete path.

> After reload, the "Title" field keeps its saved value.
>
> After reload, "Saved events" still shows "No saved events".

The field form needs an earlier local write, a click on the saving feature and a matching final value check. A comparison to a capture requires the capture before that click. The empty form needs the exact prior empty check. Approval rechecks the referenced block against the clause. The browser requires a successful document reload at the same URL without a redirect, then repeats the checks there.

## Interpret the evidence

Read `webCoverage.journeys[].collections`, `recordActions` and `reloads` for the planned steps. [Browser outcomes](web-outcomes.md) identify which features have comparisons. The workbench shows one-based step numbers and the first failure separately from planned coverage. Receipts contain reason codes such as `ambiguous`, `record-difference`, `record-set`, `record-order`, `empty-message` and `reload-failed`. Captured values and visited URLs stay out of these records.

A passing replay covers the selected examples and session. Cross-account isolation, survival after a restart, retention deadlines and other key combinations each need their own evidence. The absence of generated questions alone cannot establish that a PRD is complete.
