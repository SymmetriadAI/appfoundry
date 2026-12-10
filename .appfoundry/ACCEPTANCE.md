# AppFoundry 工作台验收计划

[acceptance.json](acceptance.json) 定义待联调执行的用例。本次三个既有工作流均在 [brief.json](brief.json) 的 `changedFlowIds` 中。保留此前的 `npm test` 和既有测试文件。基线没有旧验收清单，无需迁移既有用例 ID。

| 已确认流程 | 功能正路径及数据断言 | 负路径及边界 |
| --- | --- | --- |
| `triage-runs` | `triage-priority-navigation` 核对分组、排序、匹配与目标运行 ID。 `local-server-real-contract` 在实际静态服务对接 SQLite 摘要。 | `triage-empty-and-reconnect` 区分真空态、无待办、工作器离线、首次失败与刷新失败。 `auth-denial-and-recovery` 覆盖权限撤回和恢复。 |
| `start-and-unblock-run` | `create-new-and-incremental`、`answer-round-during-refresh`、`save-stage-models`、`retry-and-confirm-cancel` 检查完整的 POST 参数以及服务返回的状态与数据。 | `create-validation-and-uncertain-response` 校验字段与未知提交结果。回答、保存模型、重试和取消覆盖过期状态或确认边界。 `auth-denial-and-recovery` 覆盖 401 后允许重连。 |
| `inspect-run-evidence` | `open-deep-links-and-missing-run`、`inspect-parallel-repair-delivery`、`inspect-download-and-artifact-errors`、`local-server-real-contract` 校验阶段、验收、复制数据与原始文件。 | 覆盖缺运行、缺文件、超限、网络故障和迟到响应。 `artifact-inert-preview` 与 `auth-denial-and-recovery` 校验文本预览、产物归属和权限泄漏。 |
| 三个流程的界面 | `responsive-keyboard-workspace` 通过 Chromium 操作三页并比对 1440 px 和 390 px 实际截图。 | 检查长内容折行、忙碌及错误语义、对话框焦点和窄屏触控。 |

`recovery-after-repair-budget` 用 Chromium 和隔离 HTTP 控制器、SQLite、Git 工作树及工作器验证失败恢复。验收在工作树中执行真实的退出码断言，生成与修复阶段使用测试内确定性任务。核对两个视口的首屏、最新报告读取、普通复验、追加一轮和最终 Git 交付。

## 联调执行与追踪

1. 保留根锁文件及全部既有回归，通过 `npm ci` 安装，使用现有 `npm run browser:install` 准备 Chromium。新增 `npm run lint`、`npm run typecheck`、`npm run build` 和 `npm run test:e2e`。联调通过显式测试脚本运行 `e2e/workbench.browser.mjs` 或同目录按场景拆分的入口，用现有 Playwright 与 Node 测试工具打开真实构建。`npm test` 保持既有 Node 测试范围。脚本必须传播失败，浏览器缺失属于环境失败。
2. 延续 [项目协议](../protocol/README.md)，`.appfoundry/checks.json` 登记根 npm 锁定安装、lint 的规则文件、类型检查、构建、既有后端测试、Web E2E 和 `performance` 检查。性能脚本登记其测量与阈值文件，超预算时返回非零退出码。Web E2E 的 `testFiles`、`flowIds` 和 `caseIds` 对应实际执行路径。每个冻结用例 ID 必须逐字出现在执行它的 Playwright 或 Node 测试名称中。保留实际浏览器画面与失败诊断，用户凭据与真实运行信息不进入报告。
3. 以 [fixtures.json](fixtures.json) 和隔离的合成 SQLite 状态覆盖等待、失败、离线、执行、修复、复验、交付和取消。浏览器断言请求方法、URL、字段与动作次数，同时断言页面结果。至少执行 `local-server-real-contract` 与真实 401 初始连接，无浏览器拦截。其余状态转移可使用确定性的浏览器响应及既有注入工作器回归。测试服务使用专用端口和清理后的临时目录，避免写入开发者的状态和触发实时任务。
4. 静态联调核对 `vercel.json` 的安装命令、构建命令、实际输出目录及 `api/control.mjs`，用本机真实服务验证三个入口、静态安全头和 API 请求。浏览器在打开确认框、切换证据标签与预览光栅图片时检查 CSP 无违规。具备预览授权与独立服务配置时，再用 Preview 做只读烟测。以单独的本地 Supabase 环境验证迁移、状态读写和私有文件路径。记录各环境实际结果。
5. 本次选中平台为 Web。手机浏览器布局在 Chromium 中验证，表单的移动端目标只是生成选项。原生设备 E2E 在未来选中原生平台时，须在已配置的目标设备或模拟器上使用项目现有 E2E 工具或 Maestro，执行该平台的真实用例并登记 `native-e2e`。

## 性能验证

- 在 production build 上逐路由冷启动，浏览器 API 返回确定性样本。以实际请求到的构建文件为准，同一路由去重后按 Node `gzip` 的压缩字节求和，JavaScript ≤200 KiB，CSS ≤45 KiB。记录实际文件与字节，构建不得装载设计原型或测试夹具。
- 用 500 条运行摘要和含 250 条事件的运行详情复验高基数渲染，含 390 px 触屏视口。在桌面 Chromium、相同视口与 4 倍 CPU 限速下预热，分别执行 20 次混合名称筛选和 20 次阶段或标签切换。以用户事件到更新可见的浏览器时间测量，两组 p95 各 ≤100 ms。记录 Chromium 版本、样本数和结果。
- 记录网络请求。在工作台无 `get` 或 `artifact`，详情只轮询当前运行，列表只作所需的目录或心跳读，前台详情的常规 `list` 间隔 ≥15 秒。每个读取通道最多一个在途轮询。模拟切换视图、后台及恢复前台，验证没有迟到更新覆盖当前上下文。选择产物前零个 `artifact` 请求。
