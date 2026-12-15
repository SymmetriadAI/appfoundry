# Check combinations before building the application

Protocol 30 adds a finite decision table to a feature rule. Use it when a result is determined by the current values of independent Boolean options. The checker enumerates the declared domain, shows concrete missing or conflicting assignments and can compile the approved outcomes into [Web journeys](web-journeys.md).

## Try the three discovery stages

From a locked installation, run the [delivery quote example](../examples/industry/delivery-fees.mjs).

```sh
node examples/industry/delivery-fees.mjs
```

The example calls the read-only requirements API three times. It does not enqueue a build.

| Input available | Expected review |
| --- | --- |
| Rush adds CNY 5 and wrapping adds CNY 2 to the same total | Ask whether they can coexist, how prices and lines change on selection or removal, and whether order matters. |
| Both start clear, both can coexist, and three of four combinations have prices | Ask what wrapping and the total cost when both are selected. No table journeys are issued yet. |
| The joint price is CNY 16 including CNY 1 for wrapping | All four combinations have a unique outcome. Two generated journeys cover the eight directed changes. |

This interaction question is intentionally narrow. A [supported single-option clause](web-outcomes.md) produces a capture, a check and a linked amount comparison. Two distinct choices must affect the same labelled reading, control, state, locale, feature and currency without preceding actions. Different subtotals and generic checkbox lists do not establish that relationship. For a directly comparable table, the initial and single-option rows must agree with the quoted deltas. A bundle price must be specified separately.

If a choice replaces another, or if a previous action affects the result, describe that history with explicit events and checks. An ordinary success fact cannot resolve a `web-combination-*` question. For an independent combination, bind the full table to the controls. Keep the original answer and its decision link in either case.

## Author a fee table in the PRD

In `PRODUCT.md`, use a standalone marker followed by a pipe table. The quoted text identifies the visible summary region. Link the marker, headers, separator and every data row to the same changed Web feature in `brief.assurance.links`. Ordinary tables are ignored.

```markdown
Fee table "Fees"
| [ ] Rush | [ ] Wrap | CNY Total | optional CNY Wrap |
| --- | --- | --- | --- |
| no | no | 10.00 | - |
| yes | no | 15 | - |
| no | yes | 12 | 2 |
| yes | yes | 16 | 1 |
```

| Syntax | Meaning |
| --- | --- |
| `[ ] Rush`, `[x] Wrap` | Initially clear or checked. Use the exact control names. |
| `yes`, `no`, `*` | True, false or either. A blank condition is invalid. |
| `CNY Total`, `optional CNY Wrap` | Exact visible line labels and currency. CNY, EUR and USD are supported. |
| `16`, `16.00` | Decimal major units, converted exactly to integer minor units. |
| `-` in an optional amount | The line must be absent. A visible zero is a different outcome. |
| Blank output | Unresolved. Ask for a decision. |

The Chinese marker is `费用决策表「费用明细」`. It selects the `zh-CN` locale. The localized tokens are `可选`, `是`, `否` and `任意`. Keep the Markdown separator and currency codes unchanged. Use simple public labels up to 64 characters without embedded pipes, selectors or clause boundaries.

Pass `deriveWeb: true` to `assess_requirements`. In an authoring workspace, inspect `node .appfoundry/check-draft.mjs --web-mapping`. A single state allows the mapper to propose missing checkboxes and a labelled region. Existing switch, checkbox, group, complementary or region bindings must agree with the roles and labels. Ambiguous controls require explicit scope. Recheck `preparedBrief`, `questions` and `decisionTables` before asking for approval. The worker rereads the marked clauses at acceptance and rejects a stale price or a silent remapping. When changing a marked table, reconcile its typed representation or remove the old derived table and derive it again.

## Author the typed form directly

When the product uses another vocabulary, attach a typed `decisionTable` to the relevant object in `brief.assurance.rules`. This fragment illustrates a separate two-clause fee specification with a named checkbox and result region. Its first clause says “The base total is CNY 10.” Its second says “Wrapping costs CNY 2 and brings the total to CNY 12.” Replace source IDs and control keys with those of the actual feature. Every source must be linked to that feature or one of its decisions.

```json
{
  "source": "prd-1",
  "inputs": { "gift": { "label": "Wrap", "initial": false } },
  "outputs": {
    "total": { "label": "Total", "type": "amount", "currency": "CNY" },
    "fee": { "label": "Wrapping", "type": "amount", "currency": "CNY", "optional": true }
  },
  "rows": [
    { "sources": ["prd-1"], "amountOrder": ["total"], "when": { "gift": false }, "then": { "total": 1000, "fee": null } },
    { "sources": ["prd-2"], "amountOrder": ["fee", "total"], "when": { "gift": true }, "then": { "total": 1200, "fee": 200 } }
  ],
  "web": {
    "locale": "en",
    "inputs": { "gift": "gift-checkbox" },
    "outputs": {
      "total": { "control": "bill", "read": "amount", "label": "Total" },
      "fee": { "control": "bill", "read": "amount", "label": "Wrapping" }
    }
  }
}
```

Use 1–3 inputs, 1–6 outputs and at most 16 rows per table. Input and output keys are distinct slugs. Boolean cells contain Booleans, text cells contain slugs, and amounts are safe integers in minor units. Only optional amounts permit `null`. Each row needs 1–16 distinct sources. A missing key in `when` matches both input values. A missing key in `then` leaves a result unresolved. The order of rows carries no precedence.

### Check prices against their source

When the first source of a typed row states each price directly, declare `amountOrder` in the order the prices occur in that clause. It must cover each non-null monetary output once. It follows the prose even if the table displays its columns in another order. In the second row above, `fee` precedes `total`. Changing the total by one cent still gives a complete table, but the approval check rejects the mismatch and identifies the clause and column.

Use complete currency literals with a supported code or symbol before the digits, such as `CNY 12.50`, `¥12.50`, `USD 3`, `$3`, `EUR 4` or `€4`. A minus sign precedes the currency. Bare quantities such as passenger counts are ignored. Use simple clauses with explicit prices. Ranges, formulas and multipliers need a separate interpretation. The author remains responsible for matching each quoted amount to the correct meaning and declaring absent lines.

This is an optional assertion per typed row. Without it, linking to a natural-language source records provenance only. An opt-in Markdown fee table uses a separate check that rereads every cell. In either form, the reviewer must confirm scope, permissions and initial selections.

### Resolve ambiguous combinations

For each of the `2^n` assignments the [analyzer](../lib/decision-tables.mjs) requires exactly one matching row with every output defined. The `issues` array identifies the exact assignment, one-based matching rows and affected fields.

| Issue | Repair |
| --- | --- |
| `gap` | Add the missing combination or clarify the domain. |
| `incomplete` | Specify each missing outcome. |
| `overlap` | Merge redundant rows or narrow their conditions. |
| `conflict` | Resolve differences between the matching rows. |

Question IDs depend on the feature and the assignment. After an answer, preserve the dimensions, supply a unique complete row and link the current answer to both the decision and the row. The Markdown mapper carries an explicit answer link to the resolved row. A bound table links every relevant post-action assertion to that decision. Other success, exception, history and risk requirements remain in force.

## Read the execution evidence

Omit `web` for static analysis only. A Web binding needs a fixed local checkbox or switch for each input and one compatible reading for every output. Use `checked` or `editable` for Boolean outcomes, `value` or `text` for text, and `amount` for prices. Optional prices require a line label and a positive witness somewhere in the table. Missing, ambiguous and unreadable values are distinguished in the [browser reader](../lib/web-observations.mjs).

The input and output bindings share a page state. Set `web.after` to the ID of an active, declared Web journey when setup is required. Its final observation must reach that page and state with the same actor and locale. The [compiler](../lib/decision-journeys.mjs) checks the initial selection and every result, changes one choice, then rechecks every choice and result. It covers each of the `n × 2^n` possible single flips in both directions counted together. Each path starts in a fresh session. A path has at most 40 steps and a table produces at most 16 paths. Shorten the setup or split the feature when the budget is insufficient.

### Recheck charges after opening details

When the product also promises a breakdown in a dialog or a newly revealed region, add a reviewed `web.inspections` array. For the typed example above, define a button keyed `open` in the original state and a dialog keyed `details` in a second state of the same feature. For repeated buttons, `within` can identify the named `complementary` sidebar containing the intended button. Link the extra sources to the feature.

```json
[
  { "id": "check-added", "source": "prd-3", "changes": ["gift"], "trigger": "open", "panel": "details", "outputs": ["fee", "total"] },
  { "id": "check-removed", "source": "prd-4", "changes": ["gift", "gift"], "trigger": "open", "panel": "details", "outputs": ["fee", "total"] }
]
```

Each inspection replays 1–12 ordered flips from the initial state, including ordinary readings at every step. The driver checks that the panel is absent immediately before pressing the button and then rereads the requested named amounts in that panel. The same output column supplies the currency, label and expected value. An absent line needs a positive example for the same column in the same panel in another inspection. Include at most eight inspections per table, within the overall path and step limits.

`web.inspections` in the review lists a subset of `web.journeys`. Each inspection needs its own receipt. These paths do not contribute to the directed-change count. The checker compares the full input history to the declared order, even when a different order leads to the same final price.

### Compare planned and executed coverage

At freeze time a second check reconstructs selections from the operations, matches source predicates directly, validates every target and expected value, and checks directed coverage and the review projection. Compare `decisionTables[].unique`, `combinations` and `web.directions` with actual journey receipts. A complete table can still have unrun or failing journeys.

This is a bounded check over the supplied variables and outcomes. Missing product concepts, arbitrary interaction histories, concurrency and unmodelled side effects still require separate discovery and tests. See the [Ctrip study](../benchmarks/arc/README.md) for an explicit interpretation of existing public prose and [regression tests](../test/decision-journeys.test.mjs) for compiler and browser counterexamples.
