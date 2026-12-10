# AppFoundry

AppFoundry 将规格驱动开发、执行 Harness 与生成器–验证器闭环组合在同一条流水线。

从产品想法生成 Web 和原生移动端应用的 Codex 流水线。在 Codex 聊天中澄清并确认规格，或从控制台启动带后台问答的运行。生成过程中可以查看页面原型、接口契约、实现进度和端到端测试证据。新生成的产品网页和 Landing Page 默认支持简体中文与 English，首次访问时匹配浏览器语言，之后记住访客的选择。工作器的 Codex 阶段默认使用 **GPT-6.2 Sol / xhigh**，支持按运行覆盖某一阶段的模型和推理强度。

[项目介绍页源码](site/) · [公开源码仓库](https://github.com/SymmetriadAI/appfoundry)

## 本机运行

需要 Node.js 22.13+、Git、支持 GPT-6.2 Sol 的 Codex CLI，以及已登录的 Codex 账户。原型使用 Playwright Chromium。

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
APPFOUNDRY_CODEX_NETWORK=1 npm start
```

打开 [本机控制台](http://127.0.0.1:3847/)。点击「新建运行」，选 Web、原生移动端或两者。工作器在需要产品决策时暂停。提交本轮回答后继续，过程中可以查看阶段产物或调整后续阶段的模型。

设置在仓库根目录的 `.env` 中配置，见 [.env.example](.env.example)。macOS 上优先选择已安装的 ChatGPT 桌面应用附带的 Codex CLI，其他环境使用 PATH 上的 `codex`。设置 `CODEX_BIN` 可指定可执行文件。模型不可用时对应阶段会明确失败，可以更换 CLI、凭据或该阶段的模型设置后重试。

## 在 Codex 桌面应用发起

在这个仓库根目录执行一次注册命令。使用绝对 Node 路径，使桌面应用的 PATH 与终端不同时也能启动。

```sh
codex mcp add appfoundry --env APPFOUNDRY_CODEX_NETWORK=1 -- "$(command -v node)" "$PWD/bin/mcp.mjs"
```

刷新桌面应用的 MCP 配置或打开新聊天。你可以这样开始。

> 我想做一个「班级值日表」Web 应用。先在这个聊天里问清楚并整理规格，等我说「按这版开跑」后，用 AppFoundry 开始生成。

聊天负责追问和整理受众、用户流程、范围与验收条件。你确认后，Codex 调用 `appfoundry_start_from_spec` 把确认版交给工作器。工作器保存 `.appfoundry/PRODUCT.md` 和 `.appfoundry/brief.json`，记录规格修订和 Git 检查点，然后从设计开始自动执行。用控制台或 `appfoundry_status` 查看进度、原型和验收结果。

只有一句想法时也可以走控制台「新建运行」或 `appfoundry_start`，由后台需求阶段生成问题。你可以通过 `appfoundry_status` 查看问题，再用 `appfoundry_answer` 提交当前轮次的回答。两种入口都支持列出运行、改模型、查产物、重试和取消。MCP 默认会启动自己的工作器，与本机控制台共享状态。在仅运行控制工具的进程上可设 `APPFOUNDRY_MCP_WORKER=0`。 [规格交接协议](protocol/README.md#从已确认规格启动)

## 流水线与增量开发

1. **需求澄清**记录受众、角色、路径、异常状态和验收条件。在聊天中完成确认后，工作器保存确认版。直接启动时，后台就仍有影响的产品决策追问。
2. **设计与页面**将视觉方向、令牌、组件规范和页面状态写入项目。Chromium 按页面输出桌面或移动视口的 PNG。新项目在视觉原型阶段使用 Codex 内置生图生成透明品牌 Logo，和页面截图一起预览与下载。增量运行在确认范围包含 Logo 变更时重新设计。
3. **架构和接口**固定目标、组件、架构决策、OpenAPI、模拟数据、任务依赖与逐项验收标准。新项目优先采用 Next.js / React / TypeScript、Expo / React Native，需要托管数据时优先 Supabase / PostgreSQL。增量工作沿用已有技术栈，先找仓库内实现和成熟库。工作器给规格生成摘要，前后端从同一 Git 检查点在独立工作树并行实现。
4. **联调及验证**合并实现并执行锁定依赖安装、lint、构建、类型检查与逐项 E2E。有明确性能目标时记录可重跑的性能检查和对应预算。独立的只读 Codex 验收员核对功能、界面和防御性边界，指出可定位的阻断项。未通过时，修复器读取证据并重跑验收，规格、既有测试和 lint 规则受到保护。
5. **交付**保留可检出的 Git 分支与提交、产品和接口规范、原型、测试记录及部署说明。源码、锁文件、测试和 lint 配置随生成项目的 Git 历史一起交付。

增量模式提交工作器可读的已有 Git 仓库绝对路径。工作器复制干净的 HEAD，为该功能生成单独的输出仓库。生成项目可以直接作为下一轮的输入。其他已有项目需通过 `APPFOUNDRY_IMPORT_ROOTS` 指定允许导入的父目录。从聊天交接时可以只提交受影响的流程，并用 `expectedBaseCommit` 绑定澄清时读到的提交。流水线读取 `AGENTS.md`、设计系统、接口、现有代码和测试，缩小实现范围，并按受影响页面重新制图。工作器继续执行已登记的验收命令。项目约束适合自动判断时，在现有 lint 工具中补规则并纳入检查清单。每次迭代可以继续新增规则。这里的增量粒度是产品需求、规范、原型及代码变更，编译缓存由目标项目的构建工具负责。

新项目和增量输出保存在 `APPFOUNDRY_HOME/projects/<run-id>`，控制台会显示工作区和交付 SHA。实质工作在独立工作树完成。失败运行的最近检查点也可以从该仓库通过控制台显示的 SHA 检出。

## 设计选型参考

从工作台顶栏打开「设计库」，搜索 41 种界面风格与动效，查看每项的实施指南、原创样式图和网页案例。 [设计库说明](docs/design-guidelines/style-library/README.md)

设计阶段从受众、使用场景和项目现有规范出发，使用 [风格与动效参考索引](docs/design-guidelines/INDEX.md) 中的资料来选择视觉方向。它把选择原因、所用资料和减少动效方案写入生成项目的设计规范。参考库包含原创风格选型、通用界面技能和独立的 Landing Page 指南。外部指南使用来源链接，自动生成阶段读取仓库内的原创规则。第三方参考和许可范围见 [归因记录](THIRD_PARTY_NOTICES.md)。

产品界面沿用已有组件库。新 React Web 产品优先用 shadcn/ui，也可以选更符合场景的成熟组件库。原生移动端使用与项目和平台兼容的组件。已确认范围内的 Landing Page 使用 [Landing Page Design](skills/landing-page-design/SKILL.md) 辅助规划首屏、转化路径、内容区块和验收。它沿用系统为项目选定的主设计风格（如包豪斯、Swiss）及语义令牌。Landing Page 有自己的受众、主行动、内容节奏和路由布局。 [界面交接与验收](protocol/README.md#产品界面和-landing-page)

## 部署和执行环境

- [执行 Harness](docs/harness.md)记录本机与可选 Docker 验收方式，以及浏览器和设备工具链要求。
- [托管控制台部署](docs/deploy.md)使用 Vercel 提供页面和控制 API，Supabase 提供运行状态与私有产物存储。Codex、浏览器和 SDK 在持久化工作器上运行。
- 生成应用的 Vercel、Supabase 和 Expo/EAS 路径在各应用的交付文档中。执行部署需要目标项目的凭据及权限。
- 浏览器依赖可通过 `npm run browser:install` 安装。生成项目最初建立锁文件可能需要访问包仓库，可在受控工作器上设置 `APPFOUNDRY_CODEX_NETWORK=1`。移动端验收需要至少一个已配置的目标设备或模拟器，以及项目选用的原生 E2E 工具链。缺失环境时不会标记为通过。
- 运行导入仓库或生成项目中的命令时，请使用面向该任务的专用工作器。工作器将控制面的凭据与生成项目的子进程环境隔离，共享操作系统账号仍有本地文件访问权限。
- `npm test` 验证状态机、问答、并行检查点、失败重试、产物存取，以及 SQLite 和 Supabase 版本化写入。
- [工作台验收](web/README.md)列出 lint、类型检查、构建、Chromium E2E 和性能预算的运行方式。

## 参考

- [阶段协议与版本约定](protocol/README.md)
- [Codex CLI 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Codex 的 MCP 配置](https://learn.chatgpt.com/docs/extend/mcp)

## 许可证

AppFoundry 原创代码和公开介绍页采用 [Apache License 2.0](LICENSE)。随附参考资料和第三方资源保留各自权利。

公开介绍页的 HTML、CSS 和品牌图片位于 [`site/`](site/)。
