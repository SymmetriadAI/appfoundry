# AppFoundry

[![Turn confirmed specs into tested apps.](site/assets/appfoundry-hero.webp)](https://symmetriadai.github.io/appfoundry/en/)

AppFoundry uses Codex to build web and native mobile apps from specs you approve. Start from an empty project or extend an existing Git repository. Each delivery includes a Git commit you can check out, plus the acceptance evidence and independent review behind it.

[Gallery](#gallery) · [Website](https://symmetriadai.github.io/appfoundry/en/) · [Quick start](#quick-start) · [简体中文](README.zh-CN.md)

## Gallery

### AppFoundry’s first landing page

[![AppFoundry homepage showing the setup button and the three-step workflow](site/assets/landing-preview-en.webp)](https://symmetriadai.github.io/appfoundry/en/)

AppFoundry built its first product site from an empty repository and verified it in Chromium, Firefox and WebKit. [Current site](https://symmetriadai.github.io/appfoundry/en/) · [Original source](https://github.com/SymmetriadAI/appfoundry/tree/f29bf6613989cbb02dfe35db43cca7bcf4990cef/site) · [Verification record](site/assets/first-build-verification.json)

## What you get

- **A confirmed scope.** Approve the user flows and acceptance criteria before implementation. Start in a Codex chat or use the local workbench.
- **A build you can inspect.** Follow visual prototypes, interface contracts and Git checkpoints as the project takes shape.
- **Evidence you can rerun.** The worker runs the registered checks, then an independent review compares the implementation and its assertions with the spec. Blocking findings go through repair and a fresh verification run.

## Quick start

You need Node.js 22.13+, Git, and a compatible Codex CLI signed in to your account. The worker defaults to GPT-6.2 Sol with xhigh reasoning. You can change the model and reasoning effort per stage.

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
```

### Use the local workbench

```sh
APPFOUNDRY_CODEX_NETWORK=1 npm start
```

Open [the local workbench](http://127.0.0.1:3847/) and choose **新建运行** (New run). Select a platform, describe the app, and answer any questions about scope as they appear.

### Start from a Codex chat

Register the MCP server from the same repository root.

```sh
codex mcp add appfoundry --env APPFOUNDRY_CODEX_NETWORK=1 -- "$(command -v node)" "$PWD/bin/mcp.mjs"
```

Open a new Codex chat. For example, ask:

> Help me specify a class chore roster as a Web app. Ask me about the users and acceptance criteria. When I approve the spec, start the run with AppFoundry.

Codex calls `appfoundry_start_from_spec` to hand off the approved spec. Use `appfoundry_status` or the workbench to follow the run. See the [MCP handoff protocol](protocol/README.md#从已确认规格启动) and [local settings](.env.example) for details.

## Workflow and documentation

**Confirm spec → prototype and contracts → implement and integrate → test and review → deliver.**

At delivery, the workbench shows the workspace path and commit SHA. Outputs live under `APPFOUNDRY_HOME/projects/<run-id>`. You can use the delivered Git checkout as input to another run.

- [Sync and search the offline landing page reference library](docs/design-guidelines/landing-references/README.md)
- [Workflow stages, artifacts, and incremental runs](protocol/README.md)
- [Design styles, motion, and UI reference library](docs/design-guidelines/INDEX.md)
- [Local and Docker verification](docs/harness.md)
- [Workbench development and tests](web/README.md)
- [Hosted workbench deployment](docs/deploy.md)

The [product site](https://symmetriadai.github.io/appfoundry/en/) is published to GitHub Pages from [`site/`](site/).

## License

AppFoundry is released under [Apache License 2.0](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for bundled resources and attribution.
