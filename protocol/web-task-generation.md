# Web task generation

Protocol 34 adds audience-specific design decisions to the [task planner](../lib/web-task-plan.mjs) introduced in protocol 33. Native targets keep their own build and acceptance cases. Existing runs keep their protocol. An incremental run continues Web task generation only from a verified React baseline with a frozen task plan. Other imports retain their existing implementation path.

## Follow a task from the brief to the build

Consider an editor who opens a photo queue, inspects B, approves it and returns to the queue. The pending count falls by one even if a positional write accidentally approves A. AppFoundry checks the selected identity and reads the stored collection before and after the operation. It repeats the same actions with B in a different position.

The workbench shows the task, actor, pages, candidate comparisons and live replay results under **Web tasks and designs**. The worker keeps the following records under the generated project's `.appfoundry/` directory.

| Record | What to inspect |
| --- | --- |
| `web-behavior.json` | Before design, the worker compiles visible flows, actors, decisions, feature contracts, exceptional outcomes, source references, resource access and transfers. A v1 brief supplies flows with less detail. |
| `visual-selection.json` | For a new project, inspect the representative tasks, rendered studies and review. The version 3 record assigns an interaction-only comparison and has no static winner. |
| `visual-choice.json` | A user selection records the attempt, the original recommendation, the chosen direction and a digest of the verified decision. |
| `visual-review.json` | Check blind readings, screenshot hashes, comparison findings, consumer identity and any corrections. |
| `web-compositions.json` | After screen planning, each Web page belongs to one group. Tasks sharing a page, continuous journey or transfer stay together. A shared resource creates review dependencies without granting access. |
| `web-trials.json` | A separate read-only author proposes browser operations from assigned tasks, pages, contracts and signed paths before React implementation. The worker validates and binds each trial. |
| `web-auditions.json` | Inspect working candidates, failed attempts and the selected design after assembly. A `replay` group has final evidence only. |
| `task-dag.json` and `frozen-spec.json` | At contracts, the worker records stage dependencies and hashes the references, plans, drivers and applicable candidate evidence. A project with no backend files can go directly from frontend to integration. |
| `verification.json` | Inspect the tested commit, live tasks, signed scenarios, screenshot comparisons and independent review. |
| `web-repair.json` | During repair, inspect affected tasks, data dependencies, scenario IDs and the results of isolated checks. |

The audience and its `market` determine applicable business rules. A task can combine several design criteria, even on a single page.

| Role | Questions for review |
| --- | --- |
| `narrative` | Can visitors explain the promise, see credible evidence and find the next step? |
| `explore` | Can people compare items, distinguish empty results and return with their selection intact? |
| `operate` | Can the actor identify the object, complete a decision, handle a failure and verify the result? |

## Choose what to explore

The [audience profile](../lib/audience-design.mjs) follows the actor. Prefer an explicit `audiences[].market` for each actor in a mixed product. An unresolved actor keeps a neutral profile. The worker records the choice before screen planning. Adding a control can require another browser trial without triggering a second design competition.

| Task | Exploration | Evidence |
| --- | --- | --- |
| Personal use, a public narrative or a passive task | `visual` | Compare A, B and C on representative scenes. Replay applicable tasks after assembly. |
| Other tasks that require interaction | `interaction` | Compare two working options on the assigned group and replay the assembled selection. |
| An incremental change | `preserve` | Keep the approved direction and replay affected work with retained regressions. |

When trials share a group, one interaction assignment makes the group compete. The [ranking code](../lib/design-ranking.mjs) uses integer marks from 1 to 5 and a weighted mean. It gives every distinct audience profile an equal vote regardless of the number of flows. A blocker, a score of 1 or a failed audience threshold makes a direction ineligible. An explicit tiebreak applies only to equal scores.

| Profile | Weights in percent | Minimum scores |
| --- | --- | --- |
| `toc` | Originality 30, beauty 25, character 20, delight 15, clarity 10 | Originality and beauty each need 4. |
| `tob` | Structure 25, precision 25, modernity 20, innovation 20, consistency 10 | The first three each need 4. Innovation and consistency each need 3. |
| `auto` | Composition, hierarchy, craft, identity and fit each receive 20 | Every dimension needs 3 and the mean must reach 4. |

In a consumer app, open the actual first view at each width and in each language. An empty collection should still have a distinctive invitation to act. The reviewer names what is visible in `signatureEvidence`. A generic view with the entire idea hidden in a form or behind sample data requires correction. In a professional app, check which record, evidence, decision and consequence are visible together. A new visual treatment alone earns no credit for a better interaction.

## Review a direction or prototype

Pass either or both entries in `reviewGates: ["direction", "prototype"]` to `start` or `start_from_spec`. With neither entry the worker proceeds automatically after scope approval. Review actions use the workbench's same-origin `POST /api/control` or the corresponding `appfoundry_` MCP tool.

* For `direction`, use a new project that includes Web. When design pauses, compare `directionReview.candidates` for every scene. Submit `review_direction` with `runId`, `expectedAttempt` from `directionReview.attempt` and `choice` set to an eligible A, B or C. All images must still be available. The worker resumes from the original studies. Interaction-only projects proceed without a pause.
* For `prototype`, inspect the current screenshots. Submit `review_prototype` with `runId`, the current `prototypeReview.attempt` as `expectedAttempt` and `decision: "approve"`. To request changes, use `decision: "revise"` and supply 1–6,000 characters of `feedback`. Read `revisionCount` and `revisionLimit` before each request. Protocol 34 allows three feedback rounds. Earlier runs retain one.

After a 409 response, fetch the current run before making another decision. A retry can recover editable Web sources for a matching run, checkpoint and approved spec. It must render and verify them again. The [draft cache](../lib/prototype-draft.mjs) never restores screenshots as proof.

## Compare working designs

The [visual review](../lib/visual-board.mjs) compares three directions on up to three representative scenes. Each scene uses the same copy across directions at 1440 × 900 and 390 × 844. Identical pixels at either width invalidate the set. Similar landmarks prompt a closer look at the actual composition. If only one scene rejects an otherwise acceptable shared direction, the worker can redo that scene and repeat the joint review. A rejected brand direction invalidates dependent studies. Landing page motion and hierarchy rules apply to the relevant surface.

When a product's page models support [parallel authoring](../lib/parallel-react.mjs), one author owns layout and shared styles while separate authors implement interactions for each group. Other compositions use a single initial author. For a competing group, the [comparison stage](../lib/web-auditions.mjs) tests the first implementation and a second interaction design. The second author can [edit the assigned modules](../lib/audition-edits.mjs) by original line range to reuse translations, data and handlers. Large groups use complete module proposals. Both candidates must complete the trials and active signed journeys in isolated Chromium sessions at both widths. The judge receives the rendered tasks and can reject both designs. The worker scopes candidate CSS to its assigned page roots.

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

The [prototype compiler](../lib/react-prototype.mjs) supports named components from `./_components.jsx` and the pinned Radix dialog, popover and select packages. Keep page state in the owning view and pass values and callbacks to shared components. Write CSS in `_styles.css`. The worker produces `_tokens.css` from the approved tokens, including color, type, font, spacing, line height, weight, radius and motion variables.

The worker checks all Web targets in English and Simplified Chinese. A [readability check](../lib/prototype-readability.mjs) samples contrast across the text area. Small touch targets, local contrast outliers and clipped containers prompt visual inspection. Repair the specific obstruction while preserving the composition. For new Web-only projects a clean draft goes directly to independent review. A recheck can reuse a blind reading only when both the full-page capture and the initial viewport match. Live browser checks still run.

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

When an independent blocking UI finding identifies a page, [visual repair](../lib/visual-repair.mjs) permits a local change to its shipping JSX and an optional sibling `<id>.repair.css`. Import that file on its own line from the page. Wrap its rules in one `@scope ([data-af-page="<id>"])` block. The reviewer retains the original prototype, criteria, previous shipping hash and current file hashes.

Export `async openVisual({ pageId, route, locale, viewport, reducedMotion })` from `tests/appfoundry/visual-repair.mjs`. Open the real shipping view in a fresh Playwright context and return `{ page, close }`. The worker measures readability and motion in both languages under normal and reduced motion on desktop and narrow screens, adding tablet for landing pages. A full verification and independent paired review must pass before delivery.

## Reproduce the checks

With locked dependencies and Chromium installed, run the following tests from the repository root on a browser-capable host.

```sh
node --test test/task-preview.test.mjs test/web-auditions.test.mjs test/web-trials.test.mjs
node --test test/web-handoffs.test.mjs test/web-repair.test.mjs test/web-workflow.test.mjs
```

The [workflow test](../test/web-workflow.test.mjs) supplies deterministic responses at the model CLI boundary. It builds and serves a React application, catches a wrong-record write, repairs it and verifies a second incremental delivery. The [handoff test](../test/web-handoffs.test.mjs) uses real browser sessions, a local HTTP server and SQLite. These checks establish behavior for the tested cases. Comparing generated design quality, latency and model cost requires separate live evaluation.
