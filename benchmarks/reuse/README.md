# Paired implementation benchmark

How much work can a registered package save after product scope and host interfaces are fixed? This benchmark compares two implementations of a recipient-bound share link in a team report app and a private album app.

## Run

Use the repository's locked install, a non-root user, and a local Docker context with the output directory shared. Install the same Playwright image used by [the check runner](../../lib/check-runner.mjs). For fresh generation, sign in to the Codex CLI.

```sh
npm ci
docker pull mcr.microsoft.com/playwright:v1.65.2-noble
npm run eval:reuse -- --run
```

The last command spends model quota. It makes four initial calls and allows up to two repairs per failed trial before moving to the next trial. Append `tob` or `toc` to select just one pair. Set `APPFOUNDRY_DEFAULT_MODEL` before running to change the model. All calls use medium reasoning effort. Keep the model, service tier, image and lockfile constant when comparing runs.

To check the original submissions again without model calls, set `results` to the directory printed by the run. Include the same market argument if the run used one.

```sh
npm run eval:reuse -- --replay "$results"
```

Replay installs the locked runtime, checks the specification, scenario and source hashes, reconstructs the package selection, compares the frozen files byte for byte, and executes the saved attempts. A new `replay-*` directory holds the new verification times and outcomes. Model times and usage come from the saved submissions. Preserve the original directory and use the same checkout to reproduce a result.

## What changes

* The [contract](contract.mjs) fixes the directory, ownership, database and HTTP interfaces for each market. Version 2 explicitly supplies the owner column mapping and the digest input encoding. Replay also supports the original pilot, which first supplied these details during repair.
* Both arms use AppFoundry's module planner, contract freeze and registered scenarios. The bundled arm imports the registered PostgreSQL migrations, policy, service, React form and HTTP adapter. The custom arm implements the same feature with the same underlying libraries. The verifier checks reachable imports and runs the same behavioral checks for both.
* Each initial call gets an empty temporary Git repository and the same three-file output schema. The bundled prompt contains a handwritten interface guide. Kit source stays local. A repair resumes only its own trial with the names of failed checks. A fresh fallback also receives the prior generated files. Set `APPFOUNDRY_CODEX_SESSION=off` to use ephemeral calls throughout. Otherwise Codex can retain local session files under the worker home. The model never grades its own output.
* Execution is serial in the order ToB bundled, ToB custom, ToC custom, ToC bundled. Installation runs with lifecycle scripts disabled before submissions are mounted. The preflight opens Chromium, queries PGlite and bundles React. Each submission runs in a disposable, network-disabled container with a fresh in-memory database and a loopback HTTP server.

## Evidence

The [acceptance suite](accept.mjs) checks grant persistence, repeated initialization, invalid issuance, revocation, live membership or follower status, and restricted-role visibility. A restrictive policy tests whether application reads actually respect the database role. The five registered scenarios use a working control request before each target. Additional probes change resource digests and counters and introduce leaks into denials. Chromium drives failed and successful issuance, double submission, denied revocation and retry.

The ignored results directory contains `environment.json`, `report.json` and one directory per trial. Attempt zero is the original generation. Each numbered directory retains the sources, manifest, cases, `generation.json` and `check.json`. Infrastructure failures interrupt the run. A final failed submission causes a nonzero exit. Missing token data or unmatched comparisons also fail the report.

Read the [summary](report.mjs) as a paired measurement. The pass counts use complete submissions. Input includes cached tokens, which are also broken out separately. Totals count all calls including failed submissions. The `cache` section reports input-weighted hit rates, uncached tokens and resumed calls by arm. `generation.json` records the sent and full prompt sizes in bytes. The worker converts cumulative Codex thread counters to per-turn deltas before aggregation. Record the CLI version and settings alongside runs, especially when comparing against earlier trials with repairs scheduled after all four initial submissions. `sourceBytes` measures only the final three generated files. `modelMs` measures CLI wall time, `assemblyMs` covers module preparation, and `checkMs` includes static checks, container execution and browser acceptance. Dependency provisioning and workspace copies are outside those timers.

This experiment starts at a fixed integration contract. The common host supplies identities, session handling and the resource store. Design, prototyping, full worker orchestration, deployment and package maintenance are outside the measurement. A single pair cannot establish a general speedup or a change in pass probability.
