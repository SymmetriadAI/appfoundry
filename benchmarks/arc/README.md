# ARC-Bench specifications in AppFoundry

Use this workflow to measure how well AppFoundry implements a supplied specification. The [pinned ARC-Bench tasks](https://github.com/code-philia/arc-bench/tree/09d8bda5687f08afb349664c13133814a6b2e6ae/arc-bench) supply the requirements tree, examples and reference images. The [separate Ctrip discovery experiment](ctrip/auto/run.mjs) starts from a short idea and answers clarification questions. Report the two input conditions separately.

## Import and inspect

From the repository root, run setup once. Run it again for an older sparse checkout that lacks reference images. Conversion and audit require no model calls.

```sh
npm run eval:arc -- setup
npm run eval:arc -- convert ctrip
npm run eval:arc -- convert all
npm run eval:arc -- audit
```

The six full task names are `12306`, `ctrip`, `prestashop`, `stackoverflow`, `bookstack` and `keep`. The historical `rail` study covers two sections of 12306 with hand-authored rules. Always name the full task for a comparable run.

Each conversion writes a fresh `test-results/arc-runs/<task>-<id>/spec/` directory.

| File | How to inspect it |
| --- | --- |
| `PRODUCT.md` | Follow the original hierarchy, text, step identifiers, examples and image references. |
| `brief.json` | Review native v2 flows, features, primary routes, decisions and assurance links. |
| `request.json` | Reproduce the controller input, including approval digest, independent acceptance probes and image hashes. |
| `reference/` | Inspect the exact files referenced by the task. The local worker supplies this directory separately from the request. |
| `traceability.json` | Join upstream requirement, scenario, step and image IDs with native features, PRD clauses and acceptance IDs. |

For example, Ctrip's `REQ-2.12` maps to `req-2-12`. Its first scenario links the flight results and booking pages. The native primary page is `flight-results`. Check both the chosen flight and its fare after navigation. The primary route alone cannot establish that the selection survived the transition.

## Optional Ctrip page checks

Use `npm run eval:arc -- convert ctrip --page-checks` to compare a second request with the full import. Use `npm run eval:arc -- generate ctrip --page-checks` to send this request through the same worker. Keep each run's approval digest and score separately.

The [reviewed bindings](ctrip/page-checks.mjs) apply only to the pinned Ctrip YAML. They add 34 native control checks on 19 of the 97 features. Each control appears in at least one of 13 English [Web journeys](../../protocol/web-journeys.md). Four journeys opt into initial-page preview checks. The other 78 features still lack explicit control mappings. The importer preserves the 152 source probes and records each source requirement, owning page and journey in `traceability.json`. Its coverage counts describe the specification.

Control names come from the public requirements. Roles, grouping, test values, state names, date formats and observable field labels are reviewed choices informed by earlier failures. For instance, the booking journey selects a departure two calendar days ahead in Shanghai using an ISO or long date. These choices can exclude other valid designs. Keep these diagnostic results separate from blind evaluations. The default import leaves them unspecified.

For `REQ-2.12`, pass the selected flight number as `{ flight }` to `recordFeature` on the actual booking button. The worker checks the flight and economy groups in order, clicks once and compares the flight number, origin, destination, departure date, cabin and fare inside the booking summary. The separate Playwright suite still decides the external score.

## Derive additional controls

Run `npm run eval:arc -- convert ctrip --page-checks --derive-web` for the reviewed Ctrip bindings plus automatic inference. Use `generate` in place of `convert` for a fresh worker run. Use `--derive-web` alone to measure inference without reviewed bindings. Each option keeps the original PRD, examples and references.

This pass only infers a control on a feature with a single referenced page. Existing reviewed bindings take precedence. In `traceability.json`, `webMapping.derived` records proposed controls and source clauses. `webMapping.clarifications` links questions to the public scenarios for the same feature. Inspect their ordered actions and final expected result in `request.json` under `spec.probes`. A scenario can explain a trigger without establishing a unique page or role. Unresolved questions stop generation. The importer rechecks the mapping and scenario references against the author inputs. The external test suite is only used for scoring.

## Check independently observable outcomes

With the pinned public inputs installed, run `node --test benchmarks/arc/ctrip/acceptance.test.mjs`. This checks the separate [Ctrip acceptance study](ctrip/acceptance.mjs). It retains the 14 original Web journeys and compiles 13 additional journeys under a distinct requirements digest. It reads the public requirements, without importing the official scripts.

Four paths come from the [single-passenger fee interpretation](ctrip/service-fees.mjs) of REQ-3.6 and REQ-3.7. It extracts the standalone and joint prices from linked public clauses and checks them against the removal example. During preflight the generic checker separately reads all eight non-null prices from the four cited clauses in their declared order. The study changes each price by one cent in turn and requires the citation check to reject it even though all four combinations still have unique outcomes. The study assumes that unselected services have no fee line and that order does not affect pricing. A [decision table](../../protocol/decision-tables.md) starts after `book-economy` and checks both selections, both fee lines and the total after every change. Two paths cover all eight directed option changes in the visible breakdown. Two more follow the published histories. They check that the dialog is absent, click the button in the named fee sidebar and read both service lines inside the newly opened dialog, once with both options selected and once after removing insurance.

For a trusted, built Ctrip candidate with the original reviewed and derived brief, configure its isolated test database and services as for its native Web tests. Run `node benchmarks/arc/ctrip/acceptance.mjs <candidate>` from this repository. Add `--all-journeys` for all 27 paths, `--fees` for the four option paths or `--history` for the four record paths. The default selects the 13 added paths. The command uses the candidate's session adapter and case identifiers. The AppFoundry worker runs the browser steps at desktop and phone viewport sizes. A failed path makes the command exit unsuccessfully. Compare the planned feature coverage in `originalOutcomes` and `webOutcomes` with the actual selected journeys in `rows`.

The study confirms one additional radio role on the trip type selector. The normal discovery pass derives the initial selection, hidden return date, reveal and restore checks from two linked public clauses. This intermediate spec has its own digest. Four other paths use reviewed bindings. They compare the cities and date across navigation, verify the edited cities and departure date after submitting the search, check that stale flights disappear, check the starting total, insurance increment and individual charge in CNY, and check the returned flight heading and repeat two complete search and reset cycles in one session. Direct editing interprets the public instruction to replace the cities as requiring immediate editability. An explicit unlock action is a different product decision. The currency convention, accessible roles, total label and state model are reviewed bindings. Keep these diagnostic results separate from official scores and from tests of application-authored business rules.

Four [history paths](ctrip/history.mjs) bind public examples in REQ-2.6, REQ-7.4, REQ-7.5 and REQ-7.7 to [record checks](../../protocol/web-records.md). The guest path restores a booking search. Signed-in paths reopen a flight number and a route, verify the exact route result count and check the empty message before and after reloading a cleared history. The picker label, visible date, collection roles and control names are reviewed interpretations. The source audit leaves unspecified collision policies open. The study makes no inference about two same-name records or account isolation from single-record replays.

Use fresh local test services and seeded accounts. The [history session helper](ctrip/history-session.mjs) signs in a different fixture member for each of three initial states. The worker verifies the signed-in surface and empty history before writing. Before clicking Clear history the worker checks that the list contains exactly the query it just issued. A prior query from another journey can otherwise invalidate the starting condition. Existing states still use the candidate adapter.

Run `node benchmarks/arc/ctrip/check-suite.mjs <candidate> backend`, then `node benchmarks/arc/ctrip/check-suite.mjs <candidate> web-e2e` with freshly isolated services for each layer. The [suite check](ctrip/check-suite.mjs) requires the installed, built study candidate and its original frozen inputs. It copies the application and tests into a temporary directory under the candidate, uses its installed dependencies, seals the augmented plan and checks each worker receipt. The source candidate and original inputs stay intact. Compare the plan hash across both invocations. For the reviewed candidate, the 396 original cases must keep their inputs, expectations, IDs and relative order. Only the 13 named journeys can be added, giving 409 scenarios. These comprise 382 cases with application-authored checks and 27 independent browser paths. Running both viewports separately gives 54 browser replays of the same paths. Keep these counts separate from the 152 official tests. A failed or incomplete layer fails the command. This diagnostic uses existing application adapters for the original business cases.

## Generate and score

The ARC worker retries a Codex workspace routing failure or timeout at most twice before a thread starts. It records these as `model-retry` events. A started model turn or a failed validation follows the ordinary stage repair policy.

Generation uses the configured Codex CLI and consumes model usage. It compiles a fresh input, checks the pinned sources and treats this benchmark specification as approved. It calls the standard `startFromSpec` entry and runs the ordinary worker through design, screens, prototype, contracts, implementation, integration, verification, repairs and delivery. The worker controls stage transitions and repair budgets. A waiting or failed run exits unsuccessfully. Check `generation.json` for the last checkpoint and `metrics.jsonl` for stage observations.

```sh
npm run eval:arc -- generate ctrip
```

To continue an interrupted run, use the directory name printed under `test-results/arc-runs/`, for example `npm run eval:arc -- resume ctrip-123abc`. Use `retry` in place of `resume` after diagnosing a failed stage. The CLI checks the exported request against the stored approval and resumes from the worker's latest checkpoint. It refuses a live lease, a different specification or a shared store. Both commands retain the original run ID, repair budget and measurements.

After a failed readability check, task replay or visual review, the worker can retain editable React sources for a new Web project in a private `prototype-draft-<digest>.json` under the worker home. The worker removes it after a successful checkpoint. Older ARC runs use `prototype-draft.json`. The next attempt checks the run, approval, checkpoint and expected source paths before restoring JSX and shared CSS. The worker regenerates screenshots, checks readability and requires a fresh review. Report all retries alongside the score.

Omitting the task on `generate` preserves the historical `rail` default. To measure an application, start a clean local instance from the delivered workspace and pass its loopback URL to the external runner. Substitute the actual port.

```sh
npm run eval:arc -- ctrip --url http://127.0.0.1:41784/
```

The authoring loader reads only the task YAML and referenced image bytes. It checks them against the pinned Git tree. The worker receives no upstream test code, selectors or previous failure reports. Keep grading evidence outside the candidate workspace.

## Diagnose Ctrip control names

Run the ordinary URL command first. Restart the same build with fresh seed data before running this optional comparison.

```sh
npm run eval:arc -- ctrip --url http://127.0.0.1:41784/ --compat-names
```

The runner verifies the pinned checkout and copies the suite into a new `ctrip-name-diagnostic-*` directory. It adapts the copied driver's name lookup for the flight sort menu, popular airport links and dated search history buttons. The [reviewed names](ctrip/names.json) specify an exact label, role and enclosing area. The ordinary controls take precedence. Ambiguous or hidden substitutes cannot satisfy the lookup. Each airport code is paired with its own airport. The application DOM, test files, options, assertions, timeouts and retry policy stay unchanged.

A history lookup uses the single departure day chosen on that browser page. Missing or conflicting selections disable the alternative. The driver keeps the original locator and allows an additional exact button name consisting of the original text and the full English date. It requires one Search history region, a list item, matching text and exactly one visible `time` with the selected ISO date. Duplicate qualifying rows remain ambiguous. The same locator is used when the suite expects an old row to be absent after clearing or switching accounts.

Open `diagnostic.json` and join its cases to the ordinary `summary.json` by scenario ID. The `aliases` on each affected case identify confirmed static name selections, including cases that failed later. The separate `nameLookups` field records where a dated lookup was enabled. A zero-count assertion can use that lookup without ever selecting a button. Inspect the first failed assertion in the raw report or trace. A difference on a case with neither kind of annotation needs a separate stability investigation. An alias cannot resolve a missing interaction, the wrong role, an incorrect price or an unexpected state.

Keep the original score for comparisons. This diagnostic runs only against an existing local Ctrip application, never participates in requirements conversion or generation, and cannot produce a flight score. Review the shared driver and the scope of every name again before updating the pinned revision.

## What the audit proves

The audit matches the official Playwright listing with the supplied scenario IDs, starts each serialized request in an isolated local store, checks the native acceptance mapping, and cancels the queued run before any model work. It removes one scenario mapping and its probe from each converted copy, recomputes a valid approval, and requires the comparison against the original task to identify the missing scenario. Inspect `summary.json` in the printed audit directory. The `mapped` and `imported.probes` counts measure coverage. Only the separate URL run produces behavioral scores.

The importer treats top-level sections as flows and leaf requirements as features. It uses one Web audience. Primary routes and view/action categories are inferred. A matching algorithm favors covering every referenced page where possible. The native brief labels fallback error, empty and duplicate handling as defaults. Selected authentication and payment decisions cite public clauses from the pinned revision. Review these assumptions when adapting to another revision. The full examples remain binding as independent probes. Contract authors must still supply measurable facts, and the application must demonstrate them through the native verification workflow.
