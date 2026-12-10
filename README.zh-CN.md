# AppFoundry

[![将确认的规格变成经过测试的应用](site/assets/appfoundry-hero.webp)](https://symmetriadai.github.io/appfoundry/)

**用 Codex 把确认的规格变成可验收的应用。**

AppFoundry 按你确认的规格生成 Web 和原生移动应用。你可以从空仓库起步，也可以在已有 Git 仓库中继续开发。每次交付都有可检出的 Git 提交、实际运行的验收记录和独立审查结论。

[作品展示](#gallery) · [产品官网](https://symmetriadai.github.io/appfoundry/) · [快速开始](#快速开始) · [English](README.md)

## Gallery

### AppFoundry 的第一个官网

[![AppFoundry 首屏展示接入入口与三步生成流程](site/assets/landing-preview.webp)](https://symmetriadai.github.io/appfoundry/)

AppFoundry 从空仓库生成了首个官网，已通过 Chromium、Firefox 和 WebKit 验收。[当前官网](https://symmetriadai.github.io/appfoundry/) · [首版源码](https://github.com/SymmetriadAI/appfoundry/tree/f29bf6613989cbb02dfe35db43cca7bcf4990cef/site) · [验收记录](site/assets/first-build-verification.json)

## 你会得到什么

- **明确的交付范围。** 在 Codex 聊天或本机工作台发起，先确认用户流程和验收条件，再开始实现。
- **可核对的过程产物。** 在开发过程中查看视觉原型、接口契约和 Git 检查点。
- **可复跑的验收证据。** 工作器执行已登记的检查，独立审查再对照规格核对实现和断言。发现阻塞时，修复后重新验收。

## 快速开始

需要 Node.js 22.13+、Git，以及兼容且已登录的 Codex CLI。工作器默认使用 GPT-6.2 Sol 和 xhigh 推理强度，各阶段的模型与推理强度可单独调整。

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
```

### 用本机工作台

```sh
APPFOUNDRY_CODEX_NETWORK=1 npm start
```

打开[本机工作台](http://127.0.0.1:3847/)，点击「新建运行」。选择平台、描述想做的应用，按提示回答仍需确认的范围问题。

### 从 Codex 聊天发起

在同一个仓库根目录注册 MCP 服务。

```sh
codex mcp add appfoundry --env APPFOUNDRY_CODEX_NETWORK=1 -- "$(command -v node)" "$PWD/bin/mcp.mjs"
```

打开一个新的 Codex 聊天。例如，你可以这样开始。

> 我想做一个班级值日表 Web 应用。先跟我确认使用者和验收条件，等我确认规格后，用 AppFoundry 开始生成。

Codex 会调用 `appfoundry_start_from_spec` 交接已确认的规格。用 `appfoundry_status` 或工作台查看进度。更多细节见 [MCP 规格交接协议](protocol/README.md#从已确认规格启动)和[本机配置](.env.example)。

## 流程与文档

**确认规格 → 原型与接口契约 → 实现与联调 → 测试与审查 → 交付。**

工作台会显示交付工作区和 Git 提交号。产物保存在 `APPFOUNDRY_HOME/projects/<run-id>`，交付仓库可以作为下一次增量运行的输入。

- [同步与检索可持续更新的 Landing Page 参考库](docs/design-guidelines/landing-references/README.md)
- [流程阶段、产物与增量开发](protocol/README.md)
- [界面、动效与设计库](docs/design-guidelines/INDEX.md)
- [本机与 Docker 验收](docs/harness.md)
- [工作台开发与测试](web/README.md)
- [托管工作台部署](docs/deploy.md)

[产品官网](https://symmetriadai.github.io/appfoundry/)由 GitHub Pages 从 [`site/`](site/) 发布。

## 许可证

AppFoundry 采用 [Apache License 2.0](LICENSE)。随附资源及第三方归因见[许可说明](THIRD_PARTY_NOTICES.md)。
