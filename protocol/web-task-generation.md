# Web task generation

Protocol 33 uses the [task planner](../lib/web-task-plan.mjs) for new projects that include Web. Native targets keep their own build and acceptance cases. Existing runs keep their protocol. An incremental run continues Web task generation only from a verified React baseline with a frozen task plan. Other imports retain their existing implementation path.

## Follow a task from the brief to the build

Consider an editor who opens a photo queue, inspects B, approves it and returns to the queue. The pending count falls by one even if a positional write accidentally approves A. AppFoundry checks the selected identity and reads the stored collection before and after the operation. It repeats the same actions with B in a different position.

The workbench shows the task, actor, pages, candidate comparisons and live replay results under **Web tasks and designs**. A project can request `reviewGates: ["prototype"]` to inspect the selected prototype before implementation. The worker keeps the following records under the generated project's `.appfoundry/` directory.

| Record | What to inspect |
| --- | --- |
| `web-behavior.json` | Before design, the worker compiles visible flows, actors, decisions, feature contracts, exceptional outcomes, source references, resource access and transfers. A v1 brief supplies flows with less detail. |
| `visual-selection.json` | For a new project, inspect the chosen direction, representative tasks, rendered studies and review. A multi-scene comparison must work across every selected task. |
| `web-compositions.json` | After screen planning, each Web page belongs to one group. Tasks sharing a page, continuous journey or transfer stay together. A shared resource creates review dependencies without granting access. |
| `web-trials.json` | A separate read-only author proposes browser operations from assigned tasks, pages, contracts and signed paths before React implementation. The worker validates and binds each trial. |
| `web-auditions.json` | For new projects with trials, inspect both working candidates, the decision, failed attempts and the selected design after assembly and refinement. |
| `task-dag.json` and `frozen-spec.json` | At contracts, the worker records stage dependencies and hashes the references, plans, drivers and applicable candidate evidence. A project with no backend files can go directly from frontend to integration. |
| `verification.json` | Inspect the tested commit, live tasks, signed scenarios, screenshot comparisons and independent review. |
| `web-repair.json` | During repair, inspect affected tasks, data dependencies, scenario IDs and the results of isolated checks. |

The audience and its `market` determine applicable business rules. A task can combine several design criteria, even on a single page.

| Role | Questions for review |
| --- | --- |
| `narrative` | Can visitors explain the promise, see credible evidence and find the next step? |
| `explore` | Can people compare items, distinguish empty results and return with their selection intact? |
| `operate` | Can the actor identify the object, complete a decision, handle a failure and verify the result? |

## Compare working designs

The [visual review](../lib/visual-board.mjs) compares three directions on up to three representative scenes. Each scene uses the same copy across directions at 1440 × 900 and 390 × 844. If only one scene rejects an otherwise acceptable shared direction, the worker can redo that scene and repeat the joint review. A rejected brand direction invalidates dependent studies. Landing page motion and hierarchy rules apply to the relevant surface.

When a product's page models support [parallel authoring](../lib/parallel-react.mjs), one author owns layout and shared styles while separate authors implement interactions for each group. Other compositions use a single initial author. For each group with trials, the [comparison stage](../lib/web-auditions.mjs) then tests the first implementation and an independently authored alternative. Both must complete the trials and active signed journeys in isolated Chromium sessions at both widths. The judge can reject both designs. The worker scopes candidate CSS to its assigned page roots.

Each `web-auditions/group-<slot>-<first|second|final>-<index>.webp` shows the initial viewport, a middle step and the outcome from top to bottom. The selected implementation enters the prototype directly. The assembled result must pass again after edits. For pages reached through earlier trial steps, the capture follows those steps, stops before the next action and uses the visible language control when needed. Each motion pass gets fresh state for this navigation.

## Implement a task page

The [offline preview](../lib/task-preview.mjs) supplies `Page({ locale, setLocale, runtime })`. Give the page one visible `data-af-page` root. Keep the same component tree when switching between `zh-CN` and `en`. The production wrapper supplies equivalent behavior using the product's router, data and operations.

| Preview member | Behavior |
| --- | --- |
| `actor` | The current task actor. |
| `draft` and `setDraft(value)` | Replace a serializable draft. It survives in-session navigation and reload. Store stable selected IDs and return positions here. |
| `navigate(pageId, path)` | Open a concrete same-origin route for an allowed page and add a history entry. |
| `records` | For record trials, an isolated SQLite collection projected as `{ key, label, state, version }`. Other trials start with an empty array. |
| `commit(key, version, nextState)` | Await a conditional update or use `null` for an authorized removal. The host refreshes the collection. Handle success (200), invalid input (400), denial (403) and stale or missing rows (409). |
| `refresh()` | Reread the isolated collection. |

Keep synthetic data and browser instructions outside production views. A [shared product slice](../lib/product-slices.mjs) on a public landing page uses public examples and isolated local actions. Sharing a component never authorizes reading private workspace data.

## Connect the live application

The worker selects interactive tasks using the [trial rules](../lib/web-trials.mjs). A trial identifies the task, initial route, locale and setup. Each step names the current page, an action and any exact accessible target. `within` lists named ancestors from outermost to innermost. An empty role requests exact visible text. Browser operations include `click`, `fill`, `select`, `check`, `back` and `reload`. The result must end in a positive `visible`, `location`, `text`, `value` or `checked` observation. An absence check needs an earlier positive observation on that page. The runner also checks that the result was missing before the first action.

For an authorized edit, approval or removal of an existing item, the worker can require a record challenge. The action identifies a non-first record by label. The [frozen runner](../lib/web-trial-runner.mjs) checks all keys, labels and states, including untouched rows. It then exchanges the selected row and the first row in the input and repeats in a new session. The original and reordered inputs must both pass at each width.

Export `async openTrial({ id, actor, locale, route, setup, viewport, feature, records })` in `tests/appfoundry/web-e2e.mjs` when trials exist. The last two inputs appear only for record challenges.

1. Create a fresh Playwright context at the requested size. Set up only the given prerequisites and initial records in the supplied order, using disposable product storage.
2. Open the real application at the requested route. Return `{ page, close }`. For record challenges also return `readRecords()`, which reads the full current collection from persistence and projects `{ key, label, state }`. Make cleanup asynchronous and release all resources.
3. Leave clicks, assertions and result collection to the worker. Do not manufacture responses, inject UI or access production accounts. Keep the registered application tests and [Web journeys](web-journeys.md) in place.

When a signed scenario supplies `view`, return a live result locator inside the corresponding `data-af-feature`. For a visible state, match `data-af-state` on the feature and `data-af-page` on its ancestor. For feedback, mark the visible, nonempty result itself with `data-af-feedback` and the agreed slug.

## Cross-role handoffs

The [photo example](photo-handoff.example.mjs) supplies a complete v2 brief. It follows client → editor → returning client. In `brief.assurance.webHandoffs`, each entry names an `id`, `entity`, shared `source` and ordered `legs`. Each leg names a separate active journey and its `identity` capture. The linked feature must authorize its actor for that entity. Consecutive legs change actors. The first actor performs a write. Each journey captures a stable, visible, nonsecret identifier, acts on the feature and checks both `sameAs` and a source-linked result fact.

The application adapter exports `async openHandoff({ id, entity, viewport })`. Seed one disposable store for the whole handoff and return `{ openActor, close }`. Each `openActor({ actor, locale, route, state, viewport })` returns `{ page, close }` in a new isolated context, including for the returning client. Keep the store through all legs. The [driver](../lib/web-journey-runner.mjs) compares actual identities before proceeding and reports the failing leg and reason without publishing the captured value. Each individual journey also runs through `openJourney`. Model denied access in separate scenarios.

## Approve changes and verify delivery

The frozen reference remains available under `.appfoundry/prototype/`. The shipping JSX under `src/approved/` can evolve for integration and accessibility. The theme, locale root, shared slices and artwork stay byte-identical. Each revised page needs paired frozen and live screenshots in Chinese and English on desktop and narrow screens, plus an independent `review.revisionReview` entry. The [revision check](../lib/web-revisions.mjs) binds delivery to the verified product files, including routing, storage, test adapters and lockfiles.

[Incremental runs](../lib/web-baseline.mjs) read the pinned base commit, preserve reviewed production edits and retain previously approved trials for unchanged tasks. The worker integrates the delta without reopening the initial design competition. It replays the assembled tasks and requires a new verification.

[Repair](../lib/web-repair.mjs) follows shared pages and affected data producers and consumers. Unknown dependencies widen the scope. A temporary source copy gets a locked build and focused replays of affected trials, journeys, handoffs, visible outcomes and failed browser scenarios. Only the subsequent full verification and independent review can authorize delivery.

## Reproduce the checks

With locked dependencies and Chromium installed, run the following tests from the repository root on a browser-capable host.

```sh
node --test test/task-preview.test.mjs test/web-auditions.test.mjs test/web-trials.test.mjs
node --test test/web-handoffs.test.mjs test/web-repair.test.mjs test/web-workflow.test.mjs
```

The [workflow test](../test/web-workflow.test.mjs) supplies deterministic responses at the model CLI boundary. It builds and serves a React application, catches a wrong-record write, repairs it and verifies a second incremental delivery. The [handoff test](../test/web-handoffs.test.mjs) uses real browser sessions, a local HTTP server and SQLite. These checks establish behavior for the tested cases. Comparing generated design quality, latency and model cost requires separate live evaluation.
