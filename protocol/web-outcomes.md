# Verify browser outcomes

Starting with protocol 28 an approved [Web journey](web-journeys.md) can compare visible results with a PRD clause, a previous observation, or both. The worker opens an isolated session through the application's adapter. The worker owns the actions, reads the rendered page, and evaluates the comparisons. Application-authored business checks still run separately.

Protocol 30 adds [decision tables](decision-tables.md) for independent options. Two comparable single-option price changes now prompt a question about the combined result. Inspect `decisionTables` for missing assignments, conflicts and the generated reverse paths.

Protocol 32 adds [saved record comparisons](web-records.md). A record key can include a date as well as text, and a two-record comparison can require exactly one field to differ. Inspect the post-reload comparisons for persistence evidence.

## Read the review before approving

Look at the following fields in `assess_requirements` or the draft preflight.

| Field | What to look for |
| --- | --- |
| `questions` | Resolve the missing decision. Link the answer to the spec and update the path before approval. |
| `webCoverage` | Check exact names and roles, repeated controls, missing bindings and journey membership. |
| `webOutcomes.unmapped` | No control was bound for this feature. |
| `webOutcomes.unvisited` | The feature has controls but no step on an active path. |
| `webOutcomes.noComparison` | A path visits the feature without comparing an outcome after an action. Decide what the user must see change. |
| `webOutcomes.compared` | Each entry gives a feature ID and the journey, one-based step and kind of each planned comparison. |

These four outcome groups partition Web features with pages in the current scope. For incremental work the denominator includes only changed flows. Journeys crossing into a changed flow still run from the beginning. Unrelated paths stay inactive and keep their original source references.

A comparison can be an exact field value, a typed assertion, a checked transfer, a visible transition or a paired presence and absence across an action. A transfer belongs to its source feature. List checks after an action, record opens, removals and the comparisons repeated after a reload are also tracked. A single click, a visible heading, an initial precondition or a capture alone earns no comparison credit. Several checks on one step still count as one feature.

After execution, inspect the scenario receipts. The workbench counts a feature as having all comparison paths pass only if every journey referenced by its comparisons passed. A failure ends that path. Other branches, missing requirements and the quality of the chosen expectations still need review.

## Compile one price change

Use `deriveWeb: true` with a v2 brief, a Web platform, source links and an assurance rule. The [measurement parser](../lib/web-measurements.mjs) recognizes a narrow set of explicit English and Chinese clauses. For example, on a page with one state, link the following sentence to one feature.

> Checking the "Lounge" checkbox increases "Order total" in the "Charges" region by CNY 40.25 and shows "Lounge fee" for the same amount.

The parser can derive a capture, a check, a comparison of the new total with the previous total plus 4,025 minor units, and a separate check of the line item. Without the final phrase it derives only the change in total. A second supported form is `The "Origin" textbox is initially editable.` This needs a uniquely identified textbox and a path that starts in its state. An unspecified edit mode, missing initial action, ambiguous scope or unclear currency can prompt a clarification. An unmatched sentence can remain unmeasured. Review the outcome groups even when there are no questions.

Here is an equivalent manual binding for feature `choose-service`. The page fragment assumes an initial `default` state. The rule's `webFacts` member records the explicitly approved price. Link `prd-2` to this feature in `assurance.links`.

```json
{
  "webFacts": {
    "fee": { "source": "prd-2", "currency": "CNY", "value": 4025 }
  }
}
```

```json
{
  "controls": [
    { "key": "lounge", "role": "checkbox", "name": "Lounge", "state": "default" },
    { "key": "bill", "role": "region", "name": "Charges", "state": "default" }
  ],
  "journeys": [{
    "id": "add-lounge",
    "locale": "en",
    "steps": [
      { "feature": "choose-service", "control": "bill", "action": "capture",
        "read": "amount", "label": "Order total", "currency": "CNY", "as": "before" },
      { "feature": "choose-service", "control": "lounge", "action": "check" },
      { "feature": "choose-service", "control": "bill", "action": "assert", "source": "prd-2",
        "read": "amount", "label": "Order total", "currency": "CNY", "expect": { "fact": "fee", "plus": "before" } },
      { "feature": "choose-service", "control": "bill", "action": "assert", "source": "prd-2",
        "read": "amount", "label": "Lounge fee", "currency": "CNY", "expect": { "fact": "fee" } }
    ]
  }]
}
```

Each `assert` needs a linked `source`. Use `expect.fact` for a rule fact or a dedicated `webFacts` entry. Dedicated entries must be used, have a matching source and currency, and have a distinct name from regular rule facts. They do not add expected values to the application's ordinary success responses. An optional `history` selects a named rule journey for this actor. An optional `edge` selects an exception by its positive index. Choose just one.

| Reading | Required evidence |
| --- | --- |
| `value` | A nonempty field value. Passwords are excluded. |
| `text` | Normalized visible text on a non-field control. |
| `checked` | Actual selected state of a radio, checkbox or switch. |
| `editable` | Editability of an enabled text, search, combo or spin field. |
| `amount` | One exact price in CNY, USD or EUR. A label selects one visible row inside the target. Facts use integer minor units. |
| `date` | One visible `time` element with a valid ISO calendar day and a matching full caption in ISO or the journey locale. Compare using `sameAs`. |

The companion roles `status`, `cell`, `rowheader`, `complementary` and `group` can identify output. Use named ancestors to make every match unique. The [reader](../lib/web-observations.mjs) fails on ambiguous prices, wrong currency and invalid dates. A second comparison of a line item can detect an incorrect charge even when the total is correct.

## Retain values across navigation

Capture a nonsecret city with `{"action":"capture","feature":"search","control":"origin","read":"value","as":"city"}` before submitting the search. After the navigation, use `{"action":"assert","feature":"results","control":"origin","read":"value","source":"prd-7","expect":{"sameAs":"city"}}`. The result can also be visible text. For dates, capture the selected day on the calendar button and compare it with the named status after submission. Changing the caption from a long to a short month is allowed if both captions represent the same day.

The [compiler](../lib/web-assertions.mjs) requires a distinct capture key, an intervening action and a compatible type. Only same-currency amounts support `plus`. Captures live in one replay. Receipts omit the observed values and use bounded failure reasons with step numbers. Keep secrets out of authored examples too.

## Distinguish a repeatable interaction from a lifecycle

Keep accepted and rejected business events, terminal states and effects in `feature.machine`. To witness an accepted business edge, attach `transition: {from, event, source}` to the triggering browser action. `rule.observable` maps the machine states to page states.

For repeatable modes such as switching tabs or opening and closing a panel, declare `page.interaction` using existing page state IDs. This graph adds no terminal business state, effects or synthetic rejection cases.

```json
{
  "initial": "summary",
  "transitions": [
    { "from": "summary", "event": "expand", "to": "details" },
    { "from": "details", "event": "collapse", "to": "summary" }
  ]
}
```

Use `transition: {model:"page", from:"summary", event:"expand", source:"prd-3"}` on the click. Start at the initial state and witness every declared edge in an active journey. A trigger can be `click`, `fill`, `check` or `selectDate`. Immediately follow it with `observe`, `value` or `assert` on the same feature in the destination state. Prove that something appeared or disappeared across the action, or compare different approved facts on the same visible property immediately before and after it. The [validator](../lib/web-transitions.mjs) rejects conflicting edges, skipped states, missing witnesses and borrowed evidence across intervening actions. Exercise a second cycle to find stale state.

### Derive a return path

When the two radio choices are already bound in the initial state and the output is bound in another state, the measurement pass can derive a reversible path from two linked clauses. For example, bind the two radio controls `Basic` and `Advanced` and the field `Budget`. Give all three controls stable keys.

> "Basic" is initially selected, with "Budget" absent.
>
> Selecting "Advanced" reveals "Budget", while returning to "Basic" hides it.

With a single feature owner, a matching assurance rule and unique controls, the proposal checks the initial selection, absence, reveal, return, absence and final selection. It binds both transitions to the change clause and keeps any previously declared paths. A missing or ambiguous output for known choices raises a scope question. A bare reveal cannot establish that the output used to be hidden. An existing hand-written interaction graph takes precedence. Review all inferred controls, including the return action in the second state, before approval.

## Challenge a check

For reloadable pages served by a trusted local build, optionally declare up to eight `webMutations` in `checks.json`. Select a real frozen scenario ID, a one-based `assert` step, a same-origin script pathname and a unique expression in the served JavaScript. For an absence challenge use an `observe` step and the exact `absent` companion key. A path such as `/assets/cart-*.js` accepts a build suffix. Short exact `before` and `after` fragments can disambiguate a simple expression. Recheck these bindings when the build changes.

The [mutation runner](../lib/web-mutation.mjs) instruments the response in an isolated browser session. It records source hashes and execution counts. A control replay preserves the original value. The next session applies `increment` to a number, `negate` to a boolean or `alter-text` to a nonempty string. The mutation leaves the files on disk unchanged.

| Status | Interpretation |
| --- | --- |
| `killed` | The healthy control passed. The same asset was exercised and the intended comparison failed at the designated step. |
| `survived` | The change ran and the path still passed. Inspect the assertion or the chosen property. |
| `unreached` | The replay did not execute the target. Check prerequisites and scope. |
| `invalid` | The control failed, the asset or expression was unsuitable, or a different failure occurred. |

Only `killed` satisfies a configured challenge. The host checks the issued token, plan and binding digests and trial evidence. This experiment measures sensitivity to specific faults. It cannot prove that the underlying PRD covers every product behavior.

The [Ctrip study](../benchmarks/arc/README.md#check-independently-observable-outcomes) demonstrates separate reporting for independent browser paths, an augmented internal suite and the external evaluator.
