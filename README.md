# AppFoundry

[![AppFoundry turns an approved brief into a travel site, a journal and a running app.](docs/brand/appfoundry-pipeline.webp)](#quick-start)

AppFoundry is an open-source project by [Symmetriad AI](https://github.com/SymmetriadAI). It turns an idea or an approved specification into a Web app, a native mobile app, or both. A Codex worker builds a prototype, freezes acceptance criteria, implements the app in Git worktrees, and runs the checks. The workbench shows the decisions, screenshots, test evidence, and delivery commit for each run.

[Quick start](#quick-start) · [Gallery](#gallery) · [Project site](https://symmetriadai.github.io/appfoundry/en/) · [Workbench demo](https://symmetriadai.github.io/appfoundry/workbench/) · [Source](https://github.com/SymmetriadAI/appfoundry)

## Gallery

Explore three samples from the [visual style library](docs/design-guidelines/style-library/images/). Open a sample to see its typography and layout at full size.

<p align="center">
  <a href="docs/design-guidelines/style-library/images/paper-e-ink.webp"><img src="docs/design-guidelines/style-library/images/paper-e-ink.webp" width="264" alt="Paper journal sample with large serif type on warm paper"></a>
  <a href="docs/design-guidelines/style-library/images/data-dense.webp"><img src="docs/design-guidelines/style-library/images/data-dense.webp" width="264" alt="Operations dashboard sample with live metrics and alerts"></a>
  <a href="docs/design-guidelines/style-library/images/playful-memphis-whimsical.webp"><img src="docs/design-guidelines/style-library/images/playful-memphis-whimsical.webp" width="264" alt="After-school studio sample with playful shapes and bold lettering"></a>
</p>

### Try a finished app

Open [Xiange](https://symmetriadai.github.io/appfoundry/workbench/xiange.html) or download the [offline ZIP](https://symmetriadai.github.io/appfoundry/workbench/xiange.zip). The sample tracks food in a household fridge. Load the example inventory, reduce the strawberries from two portions to one, refresh, and undo the deduction. The same batch should return to two portions. Data stays in that browser.

Follow the same example through [requirements](https://symmetriadai.github.io/appfoundry/workbench/?page=/zh-CN/runs/xiange/requirements), [mobile previews](https://symmetriadai.github.io/appfoundry/workbench/?page=/zh-CN/runs/xiange/prototype) and [delivery](https://symmetriadai.github.io/appfoundry/workbench/?page=/zh-CN/runs/xiange/delivery), or explore the [task board](https://symmetriadai.github.io/appfoundry/workbench/?page=/zh-CN/runs/board#tasks).

## Our philosophy

Describe what someone should be able to do after the app closes and opens again. That detail guides the screen design, the data model and the test. In Xiange, two batches can have the same name. The user needs to recover the exact batch they changed.

```mermaid
flowchart LR
    spec["Approve the brief"] --> ui["Choose a batch"]
    spec --> data["Save its ID and quantity"]
    ui --> check["Deduct, reload, undo"]
    data --> check
    check --> verify["Verify both batches"]
    verify --> deliver["Deliver the tested Git commit"]
```

## Quick start

Use Node.js 22.13 or newer, Git, and an authenticated Codex CLI. The worker defaults to `gpt-6.2-sol`. Set `APPFOUNDRY_DEFAULT_MODEL` to an available model if needed. Copy only the settings you need from [the environment example](.env.example) into a local `.env`.

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
npm start
```

Open [the local workbench](http://127.0.0.1:3847/). The server binds to loopback and starts a worker. The default data directory is `~/.appfoundry`. Use `APPFOUNDRY_HOME` to isolate projects and local state.

For generated Web projects, the [check runner](lib/check-runner.mjs) expects a local Docker context and a preinstalled image. Prepare the default image before running acceptance checks.

```sh
docker pull mcr.microsoft.com/playwright:v1.65.2-noble
```

Use `APPFOUNDRY_CHECK_DOCKER_IMAGE` to select another prepared image. Package installation uses the bridge network by default. Set `APPFOUNDRY_CHECK_DOCKER_NETWORK=none` for an offline install with cached packages. Native device testing requires `APPFOUNDRY_CHECK_RUNNER=host` on a dedicated worker with its SDK and emulator or device ready. On macOS, run Chromium from a terminal with desktop access.

For trusted host runs that require disposable local services, pass an async `openHostServices({ cwd, id, kind, signal })` function to `runChecks` or ARC's `startGeneration`. Each backend, E2E, performance, scenario or application mutation command gets its own `{ env, close }` from the worker. Use string values and synthetic credentials scoped to the test. The runner calls `close()` after each command, including failures. Keep service setup in the worker and clean up partial startup failures there. The provider is a local function and must be supplied again on resume. It cannot be specified in a PRD, generated manifest or control request.

### Build Field Notes in Codex

In another terminal, run these commands from the cloned repository. Keep the folder in place so Codex can start the local server.

```sh
codex mcp add appfoundry -- "$(command -v node)" "$PWD/bin/mcp.mjs"
codex mcp get appfoundry
```

Start a fresh Codex chat with a small, testable request.

> Help me plan Field Notes, a web app for garden volunteers. Give each day's observations the feel of a pressed botanical specimen. Let me log a plant, a date and a short note. Show the newest entries first. Keep them in this browser after a refresh. Leave out accounts and uploads. Ask about open decisions and show me the spec and test plan before building.

After you approve the scope, ask Codex to start the build with AppFoundry and report the tested commit. Try entering two notes for the same plant and reloading the page. Both notes should still be there, newest first.

## Start a project

Both entry points use the same [stage graph](lib/catalog.mjs). Choose platforms and scope. Requests that include the retired `workflow` or `directBuild` fields are rejected.

**From an idea.** Create a run in the workbench, or call `appfoundry_start`. Answer the worker's questions and review the feature list, decisions, exclusions, and supporting evidence. In a chat, use `appfoundry_status` and `appfoundry_answer` for the current round, then `appfoundry_review_requirements` for the pending revision.

**From a confirmed spec.** [Register the MCP server](#build-field-notes-in-codex) once, then use the [project tools](bin/mcp.mjs) in a fresh chat.

1. Clarify the audience, product scope, user journeys, and success and failure conditions in chat. Use `appfoundry_assess_requirements` with an idea and platforms to find relevant questions and risks before drafting.
2. Assess the full draft. Review the [sample brief](protocol/brief-v2.example.json) and its [source records](protocol/brief-v2.sources.json). Select a reusable flow only if its policy applies. Each `flowSelections` entry identifies a feature and a flow. Review the returned `preparedBrief` and any remaining gaps.
3. Show the resulting revision to the user. After explicit approval, submit `appfoundry_start_from_spec` with the same inputs and `spec.approvedDigest` from the assessment for a v2 brief. Reassess changes before submitting. The worker saves `.appfoundry/PRODUCT.md` and `.appfoundry/brief.json`, checkpoints the approved revision, and starts design.

When retrying the same submission, reuse its UUID in `requestId`. The MCP server shares local state with the workbench and starts a worker by default. Set `APPFOUNDRY_MCP_WORKER=0` for a control-only process. See [Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp) and [non-interactive execution](https://learn.chatgpt.com/docs/non-interactive-mode).

**Incremental changes.** Provide the absolute path of a clean Git repository and describe the change. Configure `APPFOUNDRY_IMPORT_ROOTS` for trusted external projects. For a confirmed spec, pass the full reviewed SHA as `expectedBaseCommit` to guard against a changed baseline. The worker copies the committed baseline to a separate output repository under `APPFOUNDRY_HOME/projects/<run-id>`. Use its delivery commit as the next baseline.

## Reuse modules and user flows

Set `market` to `auto`, `tob`, `toc`, or `mixed`. In mixed products, label each business or consumer audience separately. The [module planner](lib/product-modules.mjs) and [handoff](lib/module-handoff.mjs) take account of existing code, [bundled kits](lib/kits/v1/), and external packages. Check the proposed modules against the approved resource owner, tenant boundary, actor permissions, and payer.

Explore the [flow catalog](lib/user-flows.mjs) and compare the [gallery specifications](protocol/gallery.example.mjs) without calling a model.

```sh
npm run --silent flows -- --help
npm run --silent flows -- --market tob --module invite-share
npm run --silent flows -- --market toc --module file-upload
npm run eval:gallery -- --case tob --dry-run
npm run eval:gallery -- --case toc --dry-run
npm run eval:gallery -- --case mixed --share-links --dry-run
```

For example, an invitation test can check that a replaced invitation no longer grants access. A file upload test can check that a retry creates one object and a conflicting retry leaves it intact. The [shared journeys](lib/module-flows.json) also cover posts, file management and previews, collaboration, messaging, review, shopping, search, favorites, bookings, maps, and data exchange.

| Question | Where to look |
| --- | --- |
| Which product decisions are still open? | [Domain scope](lib/domain-scope.mjs), [requirements](lib/requirements.mjs), and [industry rules](lib/industry-rules.mjs) |
| Do all option combinations have one complete outcome? | [Decision tables](protocol/decision-tables.md) and the [runnable delivery quote](examples/industry/delivery-fees.mjs) |
| Which paths and assertions does the approved model require? | [Scenario plan](lib/scenario-plan.mjs) and [rule coverage](lib/rule-coverage.mjs) |
| Can users reach the declared controls and carry a selection across pages? | [Web journeys](protocol/web-journeys.md) and the [browser replay driver](lib/web-journey-runner.mjs) |
| Can a user reopen a specific saved item and see a removal survive reload? | [Saved record checks](protocol/web-records.md) and the [runnable calendar](examples/industry/saved-events.mjs) |
| Did the app enforce the rule? | [Media retry example](examples/industry/media.mjs), [collaboration tests](examples/industry/collaboration/collaboration.test.mjs), and [search checks](examples/industry/search-browser.mjs) |

A matched journey records a modeling decision. An executed check needs observable results. Read failures, unresolved risks, exclusions, and mutation results alongside pass counts. Coverage is bounded by the approved model and the scenarios actually exercised.

### Choose implementation packages

Protocol 23 exposes `modulePlan.modules[].reuse` during requirements preflight. Approval fixes the business scope. During contracts the author records one binding per approved module in `.appfoundry/architecture.json`. The [package compiler](lib/module-packages.mjs) resolves only registered files. The [handoff](lib/module-handoff.mjs) writes the selection to `.appfoundry/modules.json` and freezes its files alongside the scenarios. Earlier protocols keep their original kit file lists.

| Module | Server integration | Optional PostgreSQL data and read policy | React component |
| --- | --- | --- | --- |
| `auth` | Supabase Auth OTP and bearer validation | Managed by the identity provider | `EmailCodeForm` |
| `organization` | Membership and invitation checks | Memberships and invitations | `InviteForm` |
| `billing` | Stripe Checkout and webhook reconciliation | Payers, subscriptions and event receipts | `CheckoutForm` |
| `storage` | Supabase private object upload and download | File metadata only | `UploadForm` |
| `social` | Visibility and relationship checks | Directional relations and blocks | `FollowForm` |
| `share-link` | Expiring grants for named recipients | Token digests, resource ownership and revocation | `RecipientLinkForm` |

Prefer an existing integration, then compatible maintained SDKs and registered implementations. Resolve SDK and React imports through the project's own lockfile. The worker never downloads templates or installs dependencies during contract assembly.

For example, a product can retain its session service and use a bundled recipient grant service. These are two entries in `moduleBindings` for an app with the approved Web surface `src/main.jsx`.

```json
[
  {
    "id": "auth", "source": "existing", "entry": "server/session.mjs",
    "reason": "Retain the existing email challenge and verification endpoints.",
    "parts": ["ui"], "uiEntry": "src/main.jsx"
  },
  {
    "id": "share-link", "source": "bundled", "entry": "server/links.mjs",
    "reason": "Use the PostgreSQL grant store and verify each request against current access.",
    "parts": ["policy", "ui", "adapter"], "uiEntry": "src/main.jsx",
    "migrationEntry": "scripts/migrate.mjs"
  }
]
```

* **Server.** `source` selects `existing`, `package`, `custom` or `bundled`. Import bundled functions from `appfoundry-kit/v1/<id>.mjs` in the production dependency graph. For recipient links the server supplies trusted identities, a fresh transaction and a live resource authorization callback. Keep tokens out of logs.
* **Database.** Select `migration` for the schema. Selecting `policy` also includes its migration. The bundled recipient server requires its grant schema. Import `applyMigrations(transaction)` from [postgres.mjs](lib/kits/v1/postgres.mjs) in `migrationEntry` or the production entry. The callback must run its argument in one transaction with rollback on failure. Run the migration explicitly as the deployment owner. The ledger records checksums in dependency order. Retain earlier migrations for fresh deployments after incremental changes.
* **Access.** Issue minimal grants to a separate restricted reader. Use `withScope(transaction, principal, authorize, work)` on the trusted server. Recheck current membership and resource access before setting transaction-local scope. Never let clients supply database settings. Enforce private object access in the bucket separately. See [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) and the [restricted-role regression](test/module-postgres.test.mjs).
* **Web.** Select `ui` and mount the export from `<id>.ui.mjs` through the approved `uiEntry`. Supply localized labels, including `busy`, `success` and `error`, and async callbacks that reject on failure. [Browser tests](test/module-ui.test.mjs) exercise all six forms without a bundled server.
* **HTTP checks.** Select `adapter` for compatible backend scenarios. Export `openModule(context)` from `tests/appfoundry/backend.mjs`. Return fresh same-method loopback `control` and `request` objects, an async `snapshot()` of persisted counters or a reference SHA-256, and `close()`. The [frozen adapter](lib/kits/v1/http.adapter.mjs) requires a successful independent control, measures changes around the target request and checks for leaked bytes and metadata. It accepts 2xx success, empty 401/403/404/410 denials and empty 400/409/422 rejections. Use the regular project adapter for other response contracts. Keep real project E2E and business assertions.

The [mixed pilot](lib/gallery-pilot.mjs) combines two audiences and checks stale actions after switching contexts. Use `--share-links` to include the recipient module. Dry runs report the available parts and rule bindings. They do not run the app or apply migrations.

### Register a business module

Add a trusted definition to [lib/modules](lib/modules/) and include it in [the registry](lib/modules/index.mjs). The [composition checks](lib/modules/registry.mjs) reject unknown dependencies, cycles, conflicting decisions, duplicate risks and ambiguous scenario events before a run starts. Projects select IDs in `feature.modules`. They cannot register code.

* Give each decision a question and bilingual label. Omit `terms` and `kinds` to require explicit selection. An empty `feature.modules` also disables inference.
* Use `after` to order modules that the user already selected. A `combinations` entry adds a named risk on its owner when all the listed capabilities occur in the brief. Bind the risk to observed journey facts in `rule.checks`. One journey can cover several risks.
* Define `scenarios.shared` and any `tob` or `toc` variants as event, outcome and facts. The compiler adds account and mixed-context probes. The app adapter must reproduce events and measure the facts against the running application.
* Prefer an existing integration or package. For a bundled implementation, provide `lib/kits/v1/<id>.mjs`, its `.check.mjs` test, and a `kit` declaration with a targeted mutation and any companion assets. The frozen runner receives mutations only for selected bundled bindings.
* Register optional parts in the same definition. Add the corresponding `<id>.sql`, `<id>.policy.sql` and `<id>.ui.mjs` files under [the kit directory](lib/kits/v1/). Map each HTTP fact to a measurement in `parts.adapter`. The registry checks these mappings against all market scenarios.

See [recipient links](lib/modules/share-link.mjs) for a complete definition and [the HTTP integration test](test/module-http.test.mjs) for live grant checks. Run `node --test test/module-*.test.mjs test/product-modules.test.mjs test/rule-coverage.test.mjs test/scenario-coverage.test.mjs` after registering a module.

## From design to delivery

Protocol 34 chooses [how to compare designs](protocol/web-task-generation.md#choose-what-to-explore) for each Web task. A photo app can give clients a memorable way to choose a photograph and give editors a precise way to compare revisions. The [photo handoff example](protocol/photo-handoff.example.mjs) follows the same record across three browser sessions.

| Audience | What the worker looks for | What it compares |
| --- | --- | --- |
| Consumer (`toc`) | Originality and beauty first. The design should feel specific to the product even on the first visit with no saved items. | Three visual directions at desktop and phone widths. |
| Professional (`tob`) | A precise view of the selected object, evidence and consequences. Modern typography and a useful new way to inspect or act. | Two working designs for interactive tasks. Public introductions and passive views use visual studies. |
| Mixed (`mixed`) | Each actor's priorities on their own screens. A shared design must work for every audience involved. | The relevant comparison for each task, with one owner for shared pages. |

Every interactive task still has to work in the browser. A strong visual score cannot excuse a wrong record, an inaccessible action or unreadable essential content.

The [worker](lib/worker.mjs) claims jobs and commits state changes. The [scheduler](lib/scheduler.mjs) advances dependency waves and retries failed branches. The [executor](lib/stage-executor.mjs) runs each stage in its workspace. [Artifact publication](lib/worker-artifacts.mjs) reserves uploads and publishes them with the stage checkpoint under the current lease. The [acceptance policy](lib/acceptance-policy.mjs) decides whether to request review, repair, stop or permit delivery.

1. **Design and screens.** The worker uses the approved scope to plan pages, states, and reusable components. Explore [product examples](http://127.0.0.1:3847/design-library.html?view=cases&surface=product), [landing pages](http://127.0.0.1:3847/design-library.html?view=cases&surface=landing), [styles](http://127.0.0.1:3847/design-library.html?view=ui), and [motion](http://127.0.0.1:3847/design-library.html?view=motion). The [reference index](docs/design-guidelines/INDEX.md) describes optional guidance. For public pages the [editorial guide](skills/landing-page-design/references/content.md) covers the audience, supporting evidence, and next action.
2. **Prototype.** New Web projects use React. Product and landing pages support English and Simplified Chinese. The worker captures multiple viewports, checks readability and motion, and reviews the rendered result. The frontend reuses the approved views, theme, locale controls, and artwork.
3. **Contracts and implementation.** The [stage plan](lib/stage-plan.mjs) freezes architecture, interfaces, acceptance cases, and relevant evidence requirements. Frontend and backend work can proceed in parallel. Integration joins the changes and validates the handoff.
4. **Verification.** The worker installs locked dependencies and runs the declared checks, including lint, build, type checks, E2E tests, and applicable performance budgets. An [independent reviewer](lib/stage-verifier.mjs) checks evidence against the approved scope. Failed verification goes through repair and another verification pass. The [handoff validator](lib/stage-handoff.mjs) limits draft corrections before those checks.
5. **Delivery.** Inspect the branch and commit, test results, prototype, and deployment instructions in the run. A failed run retains checkpoints for diagnosis and retry.

If a scenario runner exits early, inspect the check's `scenarios` in `.appfoundry/verification.json`. A `partial` result preserves the completed prefix from the current run's journal. The worker verifies the batch, layer, plan, order and trace digests. Missing results can include the case that was running when execution stopped. Even a complete set of passing journal entries requires a valid final report and successful process exit for delivery.

### Web design review

Use the workbench's advanced settings or pass `reviewGates: ["direction", "prototype"]` at launch. Both choices are optional. On a new Web project, the first pause lets you switch between scenes, compare phone and desktop views, zoom in and choose an eligible direction. Projects with only interactive alternatives skip that pause. The second pause lets you approve the prototype or request up to three rounds of revisions before the contract freezes. [Review requests](protocol/web-task-generation.md#review-a-direction-or-prototype) carry an attempt number so an old tab cannot approve a newer version.

Inspect **Web tasks and designs** in the workbench. Interactive comparisons show two working options and a replay of the selected design. Tasks already compared visually show the final replay. For record challenges the worker repeats the task with a different input order at both widths. Revised shipping pages require an independent comparison against the approved bilingual screenshots. See [live adapter setup and evidence](protocol/web-task-generation.md#connect-the-live-application).

For new Web projects starting with protocol 29, the [visual selection](lib/visual-selection.mjs) records one recognizable detail from the chosen design. An example might be a distinctive way of pairing a transaction amount with its status. The landing page can feature that pairing at large scale while a transaction list uses a compact version.

* **First impressions.** Each isolated call sees one initial viewport without the brief or other pages. The worker checks desktop and narrow screens in both languages, up to two at a time. The reviewer compares what caught the eye, the perceived purpose, the next action and the recognizable detail with the actual task. A correction needs visible evidence on a specific page. On supported Web drafts, a recheck reuses a reading only when the full page and the first viewport have identical hashes. The reviewer still checks the complete set and records the findings in `.appfoundry/visual-review.json`.
* **Shared product views.** When the project includes both surfaces, each landing page names a product page, region and result to demonstrate in `productSlice`, or gives a reason to omit the view. The [shared React component](lib/product-slices.mjs) mounts in both prototypes. The public example uses local state and public data. The worker copies the approved `ProductSlice-<landing-id>.jsx` unchanged into `src/approved/`.
* **Motion evidence.** Chromium samples visible landing page entrances during prototype review. The [interaction checks](lib/interaction-evidence.mjs) report frame intervals, long tasks and layout shifts during each measured product transition. They also measure rapid changes of selection where applicable. Up to three animated transitions include a live intermediate frame when available. Timing data is diagnostic. The checks separately verify progress, retained context, focus and reduced motion.

#### Landing pages from protocol 31

When the representative task is a public page with a content plan, the designer can request one private ImageGen study before composing the page. This adds one image call when selected. The designer can also use supplied artwork or focus on the interface. All three alternatives are HTML and CSS rendered by Chromium at 1440 × 900 and 390 × 844. The study stays out of the shipped page.

The [headline check](lib/headline.mjs) measures rendered type size, weight, line height and characters per line. For Chinese headlines, start around 44–48 px on desktop and 26–28 px on phones. Adjust to the actual words, weight and layout in each language. The independent comparison can reject all three directions and request revised copy. A confirmed conflict between the product promise, the example and the primary action also requires correction during prototype review.

Each landing page in `.appfoundry/pages.json` has a [motion plan](lib/landing-plan.mjs) with up to three representative module switches or scroll reveals. A static page needs a reason. The worker tests the React prototype at desktop and phone widths in both languages under normal and reduced motion. It checks visible progression on the intended content, a settled result and, for switches, the return path and rapid reversal.

The author receives any failures. The independent reviewer receives timings and up to three image sequences. Each sequence shows the page before input, during the transition and after it settles. If the browser misses the intermediate frame, the reviewer treats the visual result as uncertain. After a correction the worker renders and checks the page again.

At the contracts stage the worker freezes `.appfoundry/motion-plan.json` and links each planned step to a landing UI case in `.appfoundry/acceptance.json`. For each interaction with `kind: "landing"`, the corresponding Web E2E test calls `recordLandingMotion(page, step.id)` from the frozen [browser probe](lib/landing-motion.mjs) on a fresh signed-out page in each motion mode. The worker clears old samples before the check and validates the new evidence. Diagnostic files stay in the review and test outputs.

### Worker settings

| Setting | Effect |
| --- | --- |
| `APPFOUNDRY_VISUAL_CONCEPT=0` | Disable optional composition studies. Production artwork and screenshot checks still run. |
| `APPFOUNDRY_IMAGE_CONCURRENCY` | Set 1–4 image jobs per run. The default is 4. Each independent image uses a separate call. |
| `APPFOUNDRY_CODEX_SERVICE_TIER=priority` | Request Fast on supported accounts and models. This can increase quota use. Unset it or use `default` for standard service. |
| `APPFOUNDRY_CODEX_CONTEXT=full` | Keep the CLI's usual automatic skills and connector catalog. By default the worker supplies local stage guides, skips global catalogs and enables image generation only on image jobs. |
| `APPFOUNDRY_CODEX_SESSION=off` | Keep every call ephemeral. By default an author can resume its own thread during a bounded correction. Codex saves resumable transcripts locally under the worker's `CODEX_HOME`. |
| `APPFOUNDRY_CODEX_NETWORK=1` | Enable worker network access for tasks such as dependency resolution. Configure `APPFOUNDRY_TOKEN` before starting a network-enabled server. |

An author can reuse the previous turn only within a single stage attempt. The worker checks the project, working directory, stage, attempt, model settings, output schema, attachments and permissions. A matching repair sends the correction and keeps the original assignment in context. Independent reviews, parallel authors and image generation never inherit this thread. An expired thread reported before work starts gets one fresh request with the full prompt. Interruptions after a thread starts propagate to the worker.

A worker restart discards its in-memory handles. Native Codex session files may still contain project data. Use a private worker home with an appropriate retention policy or set `APPFOUNDRY_CODEX_SESSION=off` for a non-persistent workflow. The worker continues to ignore the user's CLI configuration in both modes.

Stage events show input, cached input, uncached input, output and the cache hit rate. The [gallery metrics](lib/gallery-metrics.mjs) aggregate cached input divided by all reported input by stage. A tool-using turn may include several model requests. Compare uncached input and output alongside the ratio. A resumed turn can contain more history even when the new prompt is shorter.

## Check this repository

Run the following after the locked install and browser setup. Browser tests use fixtures or isolated state. Use a separate `APPFOUNDRY_HOME` when experimenting with a live worker.

```sh
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run test:performance
```

The [Xiange replay scripts](examples/xiange/) expect an exported project with its built `dist/` and frozen `.appfoundry/requirements.json`. Pass that directory to `model-check.mjs` and `consumer.mjs`. Both exercise the same build. The browser run writes the offline package and evidence to `test-results/xiange/consumer/`.

## Evaluate generation

The [paired implementation benchmark](benchmarks/reuse/README.md) compares bundled and custom share links for team and consumer apps. Use `npm run eval:reuse -- --run` for real model calls or `npm run eval:reuse -- --replay "$results"` to recheck saved code in Docker.

Inspect a plan and check the execution environment before spending model calls.

```sh
npm run eval:web -- --case pilot --dry-run
npm run eval:web -- --case pilot --preflight
npm run eval:landing -- --dry-run
npm run eval:landing -- --cases habit-journal-app --protocol 33 --dry-run
npm run eval:landing -- --cases habit-journal-app --protocol 34 --dry-run
```

The following commands run real generation. The Web pilot includes a developer landing page and an approval workbench. The landing evaluation can stop at a reusable screen checkpoint.

```sh
npm run eval:web -- --case pilot
npm run eval:landing -- --cases appfoundry-devtool --to screens --stage-effort design=high,screens=medium
```

Set `seed_repo` to the printed checkpoint repository. Compare a first draft with a reviewed prototype from the same input tree. A replay uses the seed's protocol. For cross-protocol comparisons, start each from design with the same case, model and effort. Count retries, failed stages and generation calls separately from blind preferences.

```sh
npm run eval:landing -- --seed "$seed_repo" --from prototype --stage-effort prototype=xhigh --no-self-review --label first-draft
npm run eval:landing -- --seed "$seed_repo" --from prototype --stage-effort prototype=xhigh --label reviewed
```

The first draft still records screenshots and diagnostics. Compare `seedTree` in `eval-result.json` or `eval-failure.json` across runs. See the [ARC-Bench import and evaluation guide](benchmarks/arc/README.md), [Ctrip discovery experiment](benchmarks/arc/ctrip/auto/run.mjs), [frozen diagnostic results](benchmarks/arc/ctrip/flight-score.json), and two historical landing examples for [AppFoundry](experiments/appfoundry-landing/index.html) and [Build Web Apps](experiments/build-web-apps-landing/index.html).

## Upgrading from the original public release

The [earlier public tree](https://github.com/SymmetriadAI/appfoundry/tree/e173ffee5bb9b7e2239b03df47e620c09cde9a10) preserves the old reference collection CLI, its tests and the original onboarding pages. Current builds use the [curated reference catalog](docs/design-guidelines/reference-library.json) and the [design library](docs/design-guidelines/INDEX.md). Remove scheduled `npm run references` jobs when upgrading. The worker reads the local catalog directly. Existing projects keep the protocol recorded when they started.

## Hosted operation and licensing

The [Vercel configuration](vercel.json) serves the console and same-origin [control API](api/control.mjs). Apply the [Supabase migrations](supabase/migrations/) in order. Configure `SUPABASE_URL` and server-only `SUPABASE_SECRET_KEY` for the control function and persistent worker. Set `APPFOUNDRY_TOKEN` for console access. Run `npm run worker` on the machine that owns the Git workspaces, Codex session, browser, and SDKs. Use a dedicated account for executing generated or imported code.

Symmetriad AI publishes the [official site](https://symmetriadai.github.io/appfoundry/en/) from [the organization’s repository](https://github.com/SymmetriadAI/appfoundry/tree/main/site). The [read-only workbench and offline Xiange example](site/workbench/) ship in the same Pages deployment. Original code and public pages use the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [third-party credits](THIRD_PARTY_NOTICES.md) for bundled material.
