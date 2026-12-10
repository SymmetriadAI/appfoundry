# AppFoundry 项目协议

每次运行以独立 Git 分支和提交为边界。生成项目的 `.appfoundry/` 文件随源码提交。运行 ID、阶段状态、执行事件和工件快照由控制面保存。新运行使用协议版本 8，既有版本 1–7 运行按原协议执行。

## 阶段和交接

| 阶段 | 接收并产生的内容 |
| --- | --- |
| 需求澄清 | 根据启动入口，接收聊天确认的 `PRODUCT.md` 与 `brief.json`，或使用 idea、选定平台、历轮回答和已有代码生成它们。 |
| 设计系统 | 结合目标受众、用户流程和 [设计参考库](../docs/design-guidelines/INDEX.md)生成 `DESIGN.md`、`DESIGN-GUIDELINES.md` 与 `design-tokens.json`，记录设计选型、资料出处和减少动效方案。 |
| 页面清单 | 在 `SCREENS.md` 和 `pages.json` 中记录路由、界面用途、导航、页面行为和交互状态。 |
| 视觉原型 | Codex 编写独立 HTML，Chromium 为每个 Web 页面渲染桌面和窄屏图，为 Landing Page 另渲染 768px 平板图，为每个原生页面渲染手机图。路径和尺寸存入 `prototype/images.json`。版本 6 的新项目同时生成透明品牌 Logo。 |
| 架构与接口 | 固定 `architecture.json`、`task-dag.json`、`acceptance.json`、OpenAPI、模拟数据与前后端范围。工作器记录冻结规格的 Git 检查点和摘要。 |
| 并行实现与集成 | 前后端从同一契约版本在不同 Git 工作目录实现。集成阶段接通真实数据、解决合并冲突、实现 E2E，并把 lint 和其它可执行验收命令登记到 `checks.json`。 |
| 验证与修复 | 工作器执行全部已声明命令。命令通过后，独立的只读 Codex 核对每项验收的实现和实际断言。命令失败或审查阻断触发定向修复与复验。 |
| 交付 | `DELIVERY.md` 记录验证环境、本地运行方法和部署步骤，包括 Vercel、Supabase 和原生应用分发路径。 |

生成阶段使用以下 JSON 形状。独立验收使用专门的审查结果形状。只有需求澄清阶段可以返回待回答的问题。问题 ID 使用小写连字符格式，单轮最多四个。提问中的一轮保持在等待状态，模型在需求闭合时写入规格。

```json
{
  "summary": "本轮结果",
  "questions": [{"id": "member-invitation", "text": "谁可以邀请新成员？"}]
}
```


## Landing Page 参考研究与成品审查

协议 v8 在页面规划确认本次受影响的公开 Web 页面后启动研究。新项目按页面类型选择，增量项目只研究 `changedPageIds` 中的 Landing Page。项目共有设计规范继续约束产品界面。聊天确认规格和工作台启动使用同一条研究路径。

1. 从仓库证据和已确认范围生成 `.appfoundry/landing/PRODUCT_BRIEF.md`。按受众、决策、产品演示方式从[案例库](../docs/design-guidelines/landing-references/README.md)选择 2–3 个互补案例，至少一个提供完整桌面和手机截图。
2. 研究会话直接接收所选案例的渲染截图。对照矩阵 `REFERENCE_STUDY.md` 记录证据来源与日期、可见细节、作用、本项目的适配、舍弃项与证据盲区。本地 SQLite 全文索引返回候选的预处理设计卡和截图。区块叙事检索补入可用的整页案例。研究记录首屏之后每段回答的问题、产品证据以及去往下一段或下一页的理由。归档来源的观察需与原图比对。检索词、入选案例版本、来源日期与截图校验值写入 `selection.json`，后续阶段按本次选择复核。
3. 比较 2–3 个原创方向，把选择依据、页面叙事、双语文案与表面设计分别写入 `DESIGN_DIRECTION.md`、`PAGE_STRUCTURE.md`、`COPY.md` 和同目录的 `DESIGN.md`。工作器发布这些文档，生成独立 HTML 原型与截图，然后冻结文档和原型供实现使用。
4. 每个受影响路由都有绑定真实流程的 Web UI 用例。其浏览器测试把当前成品的 1440、1024、390px 全页 PNG 写入工作器为本次验收新建的目录。先由独立会话仅凭截图说明产品、受众、价值、下一步与困惑，再由验收会话对照设计规格、浏览器断言和观察结果。证据不完整或审查阻断会进入既有修复与复验流程。截图和 `QA_REPORT.md` 随验收结果交付。

## 从已确认规格启动

当前 Codex 聊天负责澄清并展示待确认的产品规格。用户确认当前版本并要求开始生成后，聊天使用 MCP 工具 `appfoundry_start_from_spec` 提交规格。控制 API 提供对应的 `start_from_spec` 操作。控制台的「新建运行」仍使用 `start`，由工作器生成需求问题并等待回答。

除了通用运行参数 `title`、`platforms`、`mode`、`repoPath`、`models` 和 `maxRepairs`，确认版入口还接收以下字段。

| 字段 | 用途 |
| --- | --- |
| `idea` | 可选的一句话背景，便于后续阶段理解任务。 |
| `spec.productMarkdown` | 已确认的产品规格正文，包含受众、操作路径、范围和可观察的验收结果。工作器将其写入 `PRODUCT.md`。 |
| `spec.brief` | 与下文一致的版本 1 结构化需求，包含 `audiences` 和 `flows`。工作器将其写入 `brief.json`。 |
| `spec.revision` | 已确认规格的正整数修订号，默认 `1`。 |
| `expectedBaseCommit` | 增量运行可选，用于核对聊天澄清时读取的 Git 提交。接受 40 或 64 位十六进制提交 ID。 |
| `requestId` | 可选 UUID。重试同一次交接时沿用它，以取得同一个运行 ID。 |

新项目的 `spec.brief` 覆盖每个选中平台。增量模式指定工作器可读的 `repoPath` 绝对路径，用 `spec.brief.changedFlowIds` 标记涉及的流程，并沿用已有的受众和流程 ID。工作器结合已有 `brief.json` 合并确认的改动，保留历史流程。

工作器把接受的规格提交为 Git 检查点和可查看的阶段产物，然后进入设计阶段。架构与接口阶段仍会将设计、原型、接口和验收标准与产品规格一起纳入 `frozen-spec.json`。

普通启动和确认规格启动均可传入 `requestId`。同一 UUID 和同一份提交重放会返回原运行。UUID 用于另一份提交或另一个启动入口时返回冲突。通过 MCP 回答澄清问题时，一并提交本轮 `appfoundry_status` 返回的 `expectedRound`。

## 生成网页的默认语言

协议 v7 为新生成的产品网页和 Landing Page 提供简体中文（`zh-CN`）与英语（`en`）。增量生成覆盖本次新增或改动的 Web 页面，并复用项目已有语言、翻译资源和默认设置。首次访问按浏览器的语言偏好依次匹配，支持地区变体，新项目匹配不到时使用简体中文。访客可以用键盘切换语言，手动选择优先，刷新和导航后继续生效。

设计和前端阶段覆盖正文、控件、无障碍名称、状态反馈及日期和数字格式，并为后续添加语言保留独立的翻译资源。语言切换保留所在页面与表单输入。契约阶段为本次涉及的每类 Web 界面冻结一个验收用例，产品页使用 `web-i18n-product`，公开介绍页使用 `web-i18n-landing`。联调把它们映射到真实浏览器测试，独立审查核对翻译结果、文档语言、偏好持久化和窄屏布局的执行证据。

## 验收失败后继续

验收报告记录命令结果和独立审查结果，交付要求两者都通过。环境恢复后可重新验收。若当前报告发现产品阻塞且已用完修复额度，通过工作台明确追加一轮，或调用 `appfoundry_retry` 并传入 `continueRepair: true` 和当前 `stages.verify.attempt` 作为 `expectedVerifyAttempt`。工作器从已有检查点运行修复并复验。每次追加绑定到当时的失败报告，重复提交或过期尝试会返回冲突。

## 结构化项目文件

- `brief.json` 中的 `audiences[]` 描述人群 ID、名称与需求。每个 `flows[]` 具备 ID、`platform`、`audienceId`、触发条件、步骤、成功条件和边界情况。每个选中平台至少有一条完整流程。增量运行通过 `changedFlowIds` 标记受影响流程，同时保留其他流程。
- `design-tokens.json` 至少定义 `color.background`、`color.text`、`color.accent`、`typography.family`、`typography.sizes` 和 `spacing`。`typography.family` 是产品界面的默认字体栈，纯落地页项目可将该字段设为 `system-ui`。落地页可用 `typography.landing` 单独记录 `body`（正文与操作）、`heading`（章节标题）、`hero`（首屏 H1）的字体栈。各字段是可选的非空字符串。正文优先采用 `body`，其次是已有 `typography.landingFamily`，缺省时使用有语言回退的系统字体。章节标题继承正文，首屏 H1 继承章节标题，除非覆盖对应字段。设计文档记录 H1、H2 与正文的字号、字重、行高和换行，再说明组件用法、响应式策略、焦点、动效、交互反馈和原生安全区。
- `pages.json` 中的 `pages[]` 记录 `id`、`title`、`route`、`platform`、`flowIds` 和 `states`。每页有 `default` 状态，路由在同平台唯一。每条用户流程可追踪到该平台的页面。v6 增量运行在冻结前对照导入 Git 基线，所选平台上的新增及实质变更的页面必须进入 `changedPageIds`，据此重新渲染。首次导入没有旧清单时登记所选平台页面，旧页补 `surface` 可沿用原型。
- `openapi.json` 使用 OpenAPI 3 和唯一的 `operationId`。数据样例以 ID 存入 `fixtures.json` 的 `operations`。服务端和客户端都以同一错误格式及权限规则为准。
- `implementation.json` 的 `frontend` 与 `backend` 是互斥的相对文件名或目录路径。共享设置和冲突由集成阶段处理。后端范围为空需在接口文档解释。
- `architecture.json` 记录目标平台、技术栈、组件职责、接口边界及架构决策和理由。`task-dag.json` 描述实际执行依赖、并行汇合、验证失败后的反馈路径和交付门槛。
- `acceptance.json` 中每个用例有稳定的 ID、平台、关联流程、执行步骤和可观察的预期结果。每个选中平台覆盖功能、界面或可访问性，以及防御性安全或隐私要求。`checks.json` 用 `caseIds` 把标准关联到执行它的测试文件。
- `frozen-spec.json` 收录产品、设计、原型、接口、架构和验收的文件摘要。控制面另外保留本次运行的冻结清单摘要，编码、联调、修复和交付前后均会核对。
- `checks.json` 记录锁定安装位置以及每项验收脚本的工作目录、类型和名称。需要类型检查、构建，以及每个选中平台的 E2E。版本 3 还要求可执行的 lint。E2E 项须声明仓库内的 `testFiles` 和覆盖的 `flowIds`。实际运行使用相应包管理器的锁定安装和 `run` 命令。增量运行验证已选平台的回归用例和受影响流程，其他平台的 E2E 检查保留在清单中，并作为跳过项写入执行报告。移动端需要可用的模拟器或设备以及现有测试工具链，例如 Maestro。
- `verification.json` 记录每次执行命令、尝试次数、耗时、是否通过、必要输出及可识别的环境缺失。通过命令验收后，独立审查的覆盖用例和阻断证据也写入同一报告。修复阶段保留既有测试、lint 规则文件和命令，可追加独立执行的新回归用例和规则。

生成项目的 `AGENTS.md` 引导后续 Codex 会话读取这些文档。增量运行从已有提交开始，保留已有技术栈和组件约定。导入项目首次生成协议时，Codex 从代码、现有设计文档和测试反推基线；后续改动使用已版本化的文档和受影响的页面清单。

## 透明品牌 Logo

版本 6 的新项目在视觉原型阶段根据产品定位和设计系统，调用 Codex 内置生图生成一个透明背景品牌 Logo。增量项目沿用现有 Logo，确认范围包含新增或换标时重新生成。工作器需要支持内置图片生成的 Codex CLI、ChatGPT 登录和可用的生图额度。 [Codex 图片生成](https://learn.chatgpt.com/docs/image-generation?surface=cli)

工作器读取本次 Codex 调用生成的原始 PNG，验证文件和真实透明像素，并原样保存到 `prototype/brand/logo.png`。该文件在「视觉原型」阶段提供预览和下载。页面原型通过 `brand/logo.png` 引用同一文件，工作器离线截图时嵌入图片。`prototype/images.json` 的可选 `logo` 字段记录生成运行、路径和尺寸，PNG 随规格冻结。

前端复用这张透明 PNG，使用可见文本呈现产品名。页眉展示图与字标的组合，favicon 按标签页尺寸独立制作。本次运行生成 Logo 时，验收以 `brand-logo-web` 或 `brand-logo-mobile` 检查真实界面的素材加载、比例和可访问名称。协议 v5 的既有运行沿用已保存的应用图标与验收条目。

## 产品界面和 Landing Page

版本 4 要求 `pages.json` 的每页填写 `surface`。交互式产品页面用 `product`，公开的 Web Landing Page 用 `landing`。是否设计 Landing Page 由已确认需求决定。增量运行给旧页面补分类，并保留现有 ID 和路由。

`architecture.json` 的 `uiSurfaces` 为每个选定平台的实际界面类型记录 `platform`、`surface` 和独立入口 `entryFile`。例如 Web 项目同时有产品和 Landing Page 时，可以分别使用 Next.js 的 `app/(product)/layout.tsx` 和 `app/(marketing)/page.tsx`。两类页面沿用同一项目主设计风格与语义令牌。Landing Page 的内容、主行动和页面布局有独立规格。 [Next.js 路由分组](https://nextjs.org/docs/app/api-reference/file-conventions/route-groups)

设计阶段在 `DESIGN.md` 选定或继承项目主设计风格，如包豪斯或 Swiss。Landing Page 的构图、字体、图像与动效沿用该风格，即使附件没有收录。仅已确认且受本次变更影响的公开页面使用 [Landing Page Design](../skills/landing-page-design/SKILL.md) 的转化策略、区块和验收参考。接口阶段将访客访问、真实 CTA 和 390、768、1440px 响应式要求写入验收，联调阶段用真实浏览器执行。

视觉原型为每个待渲染页面组合全局设计基础和一个模式，模式由该页的产品或 Landing Page 类型和 To B 或 To C 受众共同决定。受众明确时可在该页记录可选的 `visualReferenceAudience`，取值为 `tob` 或 `toc`。字段缺省时，从已确认的规格和关联流程判断。前端阶段有对应页面截图时，接收实现检查指南并对照原型。 [视觉参考图 Prompt Guide v3](../docs/design-guidelines/visual-reference-prompts/APPFOUNDRY.md)

新建或有改动的产品界面在 `componentLibrary` 中声明所用组件库和证据路径。所有路径相对于项目根目录，联调与交付前核对项目中的真实文件和引用。

| 字段 | 用途 |
| --- | --- |
| `name` | 组件库名称。包型库填写实际包名。 |
| `source` | `shadcn` 表示使用已装入仓库的 shadcn/ui 组件。`package` 表示已声明的第三方包。`existing` 用于增量项目的现有共享组件库。 |
| `configFile` | 使用 shadcn CLI 时填写 `components.json`。包型或既有组件库填写声明依赖的 `package.json` 或现有组件库入口文件。 |
| `componentFile` | 直接引入 shadcn 注册表源码时填写实际文件路径，也可用于指明自定义别名对应的组件。 |
| `usageFile`、`module` | 产品代码中实际导入组件的文件与模块路径。 |

shadcn/ui 组件源码随生成项目的 Git 历史保存。Landing Page 的组件库字段可省略，包含表单或弹窗时可复用可访问的组件。 [shadcn/ui 项目配置](https://ui.shadcn.com/docs/components-json)

## 在项目中积累 lint 规则

各项目沿用自身技术栈的 lint 工具和共享配置。可通过静态分析判定的规则，例如导入边界、令牌使用、组件约束和已知性能反模式，优先采用现有规则。缺少合适规则时写入项目专用规则或小型检查脚本，在 `checks.json` 登记并用 Git 跟踪。运行时性能用可复现的预算和测量命令验证。

```json
{
  "id": "lint",
  "kind": "lint",
  "cwd": ".",
  "script": "lint",
  "ruleFiles": ["eslint.config.mjs"]
}
```

`ruleFiles` 列出仓库内的规则配置、规则实现和相关检查脚本，路径相对于仓库根目录。`script` 指向对应工作目录的真实包脚本，例如 `eslint . --max-warnings 0`。工作器用锁文件安装依赖，依次执行检查，并将退出码、耗时及日志写入验证报告。按需登记 `kind: "performance"`，在可重复的输入和环境下执行性能预算，并用 `testFiles` 关联测量脚本与预算配置。

手动增量可以在沿用工具的基础上补充规则。自动修复保留已登记的规则文件、脚本和检查条目，可以追加引用新规则文件的 lint 条目并重跑全部验收。

## 执行约定

运行器需预先准备 Codex CLI 登录和 Playwright Chromium。macOS 优先使用 ChatGPT App 当前自带的 CLI，`CODEX_BIN` 可明确覆盖。各阶段默认使用 `gpt-6.2-sol` 和 `xhigh`，以运行时保存的模型设置为准。需要在线安装依赖的 Codex 阶段可以在运行器中设置 `APPFOUNDRY_CODEX_NETWORK=1`。验证脚本使用独立进程和受限环境变量执行，包安装禁用安装钩子。应在仅存放授权项目和测试环境的专用运行器上执行生成项目的构建和测试。

`APPFOUNDRY_CODEX_TIMEOUT_MS` 与 `APPFOUNDRY_CHECK_TIMEOUT_MS` 分别控制单次模型调用和单项验收命令的时限。原型由无页面脚本、无外部网络的 Chromium 上下文截图，HTML 必须内嵌样式和图像资源。
