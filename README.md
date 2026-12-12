<h1 align="center"><img src="docs/brand/appfoundry-logo.webp" width="46" height="46" alt="" align="absmiddle"> AppFoundry</h1>

<p align="center"><strong>From spec to working app in one pipeline.</strong></p>

[![Concept illustration of a product spec going through AppFoundry and emerging as a travel website, a garden journal and a running app.](docs/brand/appfoundry-pipeline.webp)](#quick-start)

<p align="center">
  <strong><a href="#quick-start">Quick start</a></strong> ·
  <a href="#gallery">Gallery</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="https://github.com/SymmetriadAI/appfoundry/issues">Issues</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

[AppFoundry](https://symmetriadai.github.io/appfoundry/en/) is an open-source app builder from [Symmetriad AI](https://github.com/SymmetriadAI). You define who the app is for and what they need to do. From that spec, one Codex pipeline designs, builds and tests a web or native mobile app. You get a working project with source code, Git history and instructions to run and deploy it.

<details>
<summary><strong>Our philosophy</strong></summary>

**Build the whole product.** A garden journal is ready to use when a volunteer can save a note, close the page and find it again tomorrow. AppFoundry takes that flow through design, implementation, integration and testing, then delivers a Git repository you can keep developing.

**Settle the important decisions first.** Should a note stay on one device or be shared with the whole garden team? Your answer shapes both the interface and how the app stores data. AppFoundry captures those decisions in the product spec before writing code.

**Design for the people using it.** A garden journal can use muted greens and generous spacing for long entries. A running app needs high-contrast numbers you can read at a glance. The layout, typography and motion should fit the task.

**Turn requirements into executable checks.** If notes must survive a refresh, a browser test saves a note, reloads the page and looks for that exact entry. A separate Codex review compares the implementation and tests with the spec. Blocking findings feed back into repair and retesting.

</details>

## Quick start

For your first web app, you can skip cloud setup. AppFoundry includes a local database and starts its own background worker.

### 1. Get the tools

Install [Node.js 22.13+](https://nodejs.org/en/download) (includes npm) and [Git](https://git-scm.com/install/). Check both versions in a macOS or Linux terminal.

```sh
node --version
git --version
```

Install the [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) and sign in. Already installed? Check your account with `codex login status`.

```sh
npm install -g @openai/codex
codex login
```

### 2. Install AppFoundry

Run these commands once. The last step installs Chromium for screenshots and browser tests.

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
```

### 3. Open the workbench

Run this from the `appfoundry` folder. Keep the terminal open while you work.

```sh
APPFOUNDRY_CODEX_NETWORK=1 npm start
```

Open **[http://127.0.0.1:3847](http://127.0.0.1:3847/)** when the address appears. Look for **执行器在线** (worker online). The workbench uses Simplified Chinese. The first project below includes translations.

After a run finishes, press `Ctrl+C` in the terminal to stop the workbench. Repeat step 3 to reopen it.

> `APPFOUNDRY_CODEX_NETWORK=1` gives Codex network access. Builds use your Codex account and run project commands locally. Only import repositories you trust. Keep passwords and keys out of project descriptions.

## Your first app

Build **Field Notes**, a simple garden journal you can test by adding a single entry.

1. Click **新建运行** (New run) and keep **新建项目** (New project) selected.
2. Enter `Field Notes` under **项目名称** (Project name). Both platforms are selected by default. Uncheck **移动端** (Mobile) so only **Web** remains.
3. Paste the brief below into **产品构想** (Project idea) and click **启动流水线** (Start).

> Build a garden journal for our volunteers. Let me add a plant name, a date and a short observation. Show the newest entries first. Keep the entries in this browser after I refresh the page. Skip accounts and photo uploads for now.

If you see **待回答** (Waiting for answers), answer the questions and click **提交回答并继续** (Submit and continue). Under **产物** (Artifacts), you can inspect each stage's output.

### Open the finished app

Once you see **已交付** (Delivered), expand **运行信息** (Run info). Copy **工作区路径** (Workspace path) and open that folder in your editor. It contains a separate Git repository, by default under `~/.appfoundry/projects/`. You can change the base directory with `APPFOUNDRY_HOME`.

| In the delivered project | What to look for |
| --- | --- |
| `.appfoundry/DELIVERY.md` | Start here for the commands to run your new app. |
| `.appfoundry/PRODUCT.md` | The requirements the build followed. |
| `.appfoundry/verification.json` | The checks that ran and the findings from a separate Codex review. |

**Check the result.** Add an entry for basil, save it and refresh the page. Your note should still be there. **交付提交** (Delivery commit) identifies the version you tested.

## Gallery

| [Field Notes](https://symmetriadai.github.io/appfoundry/en/#gallery) · Answering scope questions | AppFoundry website · [Test results](site/assets/first-build-verification.json) |
| --- | --- |
| [![Field Notes waiting for decisions about who can add and read entries](site/assets/scope-review.webp)](site/assets/scope-review.webp) | [![The completed website run with its verification report and review](site/assets/workbench-verification.webp)](site/assets/workbench-verification.webp) |

## More ways to build

<details>
<summary><strong>Extend an existing Git repository</strong></summary>

Check that `git status` shows a clean working tree. Choose **增量迭代** (Update an existing project), enter the full path to the repository root in **现有仓库路径**, and describe your change in **本次变更**. AppFoundry works on a separate copy of the current commit.

You can import a previous delivery directly. To import another repository, set `APPFOUNDRY_IMPORT_ROOTS` in the AppFoundry root `.env` file to the absolute path of a trusted parent folder, then restart the server. See [configuration examples](.env.example).

</details>

<details>
<summary><strong>Start from a Codex chat</strong></summary>

From the `appfoundry` folder, register AppFoundry as a local [MCP server](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

```sh
codex mcp add appfoundry --env APPFOUNDRY_CODEX_NETWORK=1 -- "$(command -v node)" "$PWD/bin/mcp.mjs"
```

Open a new Codex chat and try this request.

> Help me plan a web app for our garden journal. Ask me who will use it and what should work in the first version. Show me the plan and wait for my approval before starting AppFoundry.

Codex hands off the approved plan with `appfoundry_start_from_spec`. Ask for progress with `appfoundry_status` or follow the run in the workbench. [Read the handoff protocol](protocol/README.md#从已确认规格启动).

</details>

<details>
<summary><strong>Build a native mobile app</strong></summary>

Select **移动端** (Mobile) in the new run form. To verify the app, the machine running AppFoundry needs the target platform's SDK and a compatible simulator, emulator or device. [Check the verification environment](docs/harness.md).

</details>

## Troubleshooting

| What you see | What to try |
| --- | --- |
| The terminal reports `EADDRINUSE` | Run `APPFOUNDRY_PORT=3848 APPFOUNDRY_CODEX_NETWORK=1 npm start` and open [port 3848](http://127.0.0.1:3848/). |
| Codex can't use the default model | Run `codex login status`. Under **高级设置** (Advanced settings), enter an available model for each stage. The default is `gpt-6.2-sol` with `xhigh` reasoning. |
| Chromium won't start | Run `npm run browser:install` again. On macOS, start AppFoundry from a terminal with access to your desktop. |
| A check failed | Open **端到端验证** (Verification) and read the report. Fix any missing dependencies, then choose **重新验收** (Verify again) if available. |

## Documentation

The technical guides are currently in Simplified Chinese.

- **Using AppFoundry** · [Website](https://symmetriadai.github.io/appfoundry/en/) · [Stages and outputs](protocol/README.md) · [Settings](.env.example)
- **Design** · [UI and motion library](docs/design-guidelines/INDEX.md) · [Landing page references](docs/design-guidelines/landing-references/README.md)
- **Engineering** · [Workbench development and tests](web/README.md) · [Local and Docker checks](docs/harness.md) · [Hosted deployment](docs/deploy.md) · [Website source](site/)

## Contributing

[Search existing issues](https://github.com/SymmetriadAI/appfoundry/issues) or [report a problem](https://github.com/SymmetriadAI/appfoundry/issues/new). Include your operating system, Node.js and Codex versions, the steps to reproduce it, what you expected and what happened. Remove tokens, personal paths and private project details from logs and screenshots.

For code changes, keep the pull request focused and describe how you tested it. The [development guide](web/README.md#验收) lists the checks to run.

## License

[Apache License 2.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
