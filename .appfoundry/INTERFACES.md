# AppFoundry 工作台接口

控制台支持本机与托管两种运行方式。Web 客户端只向当前来源发送 `POST /api/control`。接口的 [OpenAPI](openapi.json) 以 `control` 表示这一个 HTTP 操作，`action` 区分命令。[fixtures.json](fixtures.json) 按场景提供 `request`、`status` 和 `body`。各场景是独立的合成快照或转移示例，传输错误示例可附 `transport` 来说明触发条件。范围依据 [PRODUCT.md](PRODUCT.md) 和 [SCREENS.md](SCREENS.md)。

## 操作与响应

请求使用 `Content-Type: application/json`，正文为含 `action` 的对象，成功统一返回 HTTP 200 和 `{ok:true,data}`。失败为相应 HTTP 状态和 `{ok:false,error:string}`。错误消息用于操作反馈，客户端按状态和当前操作判断行为。

| `action` | 请求数据 | `data` 与条件 |
| --- | --- | --- |
| `list` | 无 | 运行摘要、`stages`、`stageGraph`、`defaultModel`、`requiresAuth`、`worker:{online,lastSeen}`。服务按创建时间倒序返回全量摘要，首页按页面规格用更新时间重新排序、分组和筛选。 |
| `get` | `runId` | 公开运行详情。运行不存在返回 404，可直接按 URL 中的 ID 查询。 |
| `start` | `title`、`idea`、`platforms`，可传 `mode`、`repoPath`、`models`、`maxRepairs`、`requestId` | 返回持久化的排队运行。相同 UUID 和相同提交内容重放返回原运行，同一编号用于不同内容或入口返回 409。默认 `new` 和 3 次修复。增量路径须是工作器上的绝对 Git 仓库路径。 |
| `start_from_spec` | `start` 的参数、`spec`，可传 `expectedBaseCommit`，可省略 `idea` | 聊天确认规格后从 `design` 排队，沿用 `requestId` 去重。增量基线接受完整的 40 或 64 位 Git SHA。 |
| `answer` | `runId`、`answers:[{id,answer}]` 和可选 `expectedRound` | 仅接受 `waiting` 的本轮全部问题，每个 ID 恰好一次。`expectedRound` 取读取本轮问题时的 `conversation.length`，防止旧答案写进新轮次。输入错误为 400，轮次已改变或已结束为 409。 |
| `models` | `runId` 与整体或分阶段设置 | 按阶段编辑传 `changes` 和 `expectedModels`，分别携带编辑阶段的新值和原值。服务端在同一事务中校验并合并两个对象涉及的阶段，省略新值表示移除，冲突返回 409。原有 `models` 参数仍整体替换，`{}` 清空覆盖。持久化后返回详情，应用于尚未开始的执行。运行已交付或取消返回 409。 |
| `retry` | `runId`，可传 `continueRepair:true` 和 `expectedVerifyAttempt` | 默认重新执行失败阶段。对于修复额度已用完且当前验收报告有产品阻塞的运行，可凭 `stages.verify.attempt` 追加一轮并直接排队修复。保留检查点和证据，过期或不适用的操作返回 409。 |
| `cancel` | `runId` | 结束失败任务可传 `expectedStatus:"failed"`，运行已恢复时返回 409。仅在用户确认后发送，返回 `cancelled`，清空待回答问题，正在运行或等待的阶段变为 `skipped`，已发布证据仍可访问。详情返回 `finalizingDelivery: true` 时，交付提交已确定，取消返回 409。已交付或已取消也返回 409。 |
| `artifact` | `runId`、`artifactId` | 先查对应运行的已发布记录，再以这两个 ID 读取内容。返回 `mime`、`filename`、`encoding`、`content`。归属不匹配、记录不存在或文件缺失返回 404。 |

项目名称裁剪后为 1–100 字符，想法为 1–12000，增量路径为 1–2048，回答为 1–6000。模型覆盖以服务提供的阶段 ID 为键，每项提供 `model` 和 `effort`。目标至少一项，由服务去重，有效值是 `web` 和 `mobile`。这些字段描述运行将生成的产品。本次工作台验收平台为 Web。初始修复次数为 0–8 的整数，运行的额度可在符合恢复条件时逐轮追加。

## 鉴权和错误边界

- 本机监听 `127.0.0.1`，仅接受配置端口上的 localhost 或 127.0.0.1 Host，若有 Origin 则须属于同一组来源。检查失败返回 403。本机配置 `APPFOUNDRY_TOKEN` 时校验 `Authorization: Bearer …`，未配置的本机实例允许直接访问。托管要求 `APPFOUNDRY_TOKEN`、`SUPABASE_URL` 和 `SUPABASE_SECRET_KEY`，缺配置为 503。托管无有效令牌为 401，携带 `WWW-Authenticate`。一个有效控制台令牌授予该实例的全部运行权限。
- 401 清除无效的会话令牌，撤下受保护视图及预览。令牌只使用当前标签页的 `sessionStorage` 键 `appfoundry.operator-token` 与同源授权头。重连后重读原目标，核对问题 ID 再恢复适用的内存草稿。403 隐藏受影响的数据。Supabase 服务凭据只注入服务端及对应工作器的进程环境。URL、可分享内容、日志、截图及产物中均不得出现令牌。
- 400 对应无效 JSON、操作或字段，404 对应缺少运行或产物，409 对应操作与最新状态冲突。本机 POST 以外的方法返回 405。请求正文上限是 96 KiB，超出返回 413。托管成功响应超过 4,300,000 字节也返回 413。415 对应不支持的 Content-Type。意外服务错误用 500 和公开错误消息。API 响应为 `Cache-Control: no-store`。平台产生的非 JSON 错误和断网应明确反馈并提供重试。
- 非权限刷新失败时保留上次已确认数据及读取时间，首次失败、真实空列表和工作器离线各有独立提示。401 或 403 后忽略早先授权请求迟到的响应。写操作在途禁重入。发起创建前在当前标签页的会话存储记录提交内容与请求编号，刷新后可恢复。创建结果不明时保留草稿，手动重提同一份内容沿用 `requestId`。其它写操作发生 409 或响应不明时重读详情再由用户决定。轮询仅执行读取操作。

## 数据、状态与演进

- `list` 的摘要仅含 `id`、`title`、`mode`、`platforms`、`status`、`createdAt`、`updatedAt`、`currentStage` 和可空的 `repoPath`。成功的心跳结果独立于运行状态，`lastSeen` 可能为空，工作器以 45 秒租约窗口判定在线。工作器离线时服务仍可读取和排队。已分配的未结束运行另有可选的 `assignedWorker:{online,lastSeen}`，取自所属执行器，列表与详情均可显示等待原执行器恢复。首页仅读列表。创建视图只在需要目录和默认模型时读取列表。
- 详情用 `get`，共用目录和心跳缓存。可见的进行中详情延续约 2 秒刷新，首页约 5 秒。详情的列表快照在需要且缓存缺失或过期时读取，可见期间至少间隔 15 秒（手动重试、重连及回到前台时可主动刷新）。隐藏标签页中的当前视图刷新至少间隔 12 秒。每个读取通道最多一个在途轮询，视图变化和新确认的写结果依赖请求取消或序号隔离过期响应。无详情请求扇出，无预取产物。
- 运行状态为 `queued`、`running`、`waiting`、`failed`、`completed`、`cancelled`。阶段状态来自 `stages[stageId].status`，包括 `pending`、`running`、`waiting`、`succeeded`、`failed`、`skipped`。使用 `stageGraph` 分组，前端和后端各自可处于不同状态。验收失败可排队进入 `debug` 再回 `verify`，`verification` 在复验完成前仍可能是上次结果。用 `verification.stageAttempt` 识别较旧的报告。交付由 `completed` 确认。
- 详情含问题、历史回答、运行事件、产物元数据、检查点和验证报告等公开字段。文本及 Git 路径来自服务，以纯文本展示。控制器剔除工作器租约、内部队列和启动去重记录等内部字段。产物条目有独立 ID，重复的路径可代表不同发布记录。摘要和详情响应中的新增字段可被旧客户端忽略，历史运行缺少较新字段时按实际记录展示。
- 证据内容按需读取。文本和 JSON 按 UTF-8 返回，包括收到的 HTML 内容时也只作惰性文本渲染。二进制按 Base64 返回，限 PNG、JPEG 和 WebP 等现有光栅白名单通过本地 Blob URL 图片预览，其它格式可下载。使用服务文件名下载，离开预览或失去权限时释放 Blob URL。未发布文件仅留在工作区。单个发布文件原始字节上限为 3 MiB。
- 本机无 Supabase 配置时使用 `APPFOUNDRY_HOME/state.sqlite`。托管与显式启用的本机 Supabase 使用 `appfoundry_state` 的单行版本化 JSONB 快照，以版本条件更新，产物保存在私有 `appfoundry-artifacts`。现有迁移只向 `service_role` 授予状态读取及字段更新。浏览器直接访问的边界始终是控制 API。

## 实时工作器与测试模式

- 实时模式沿用 `npm start` 的本机内置工作器，或由 `npm run worker` 在持久化主机上执行托管任务。真实阶段继续使用既有 Codex CLI、Git 工作目录、租约、导入根目录和存储。产品构建始终调用真实同源接口。
- 浏览器验收可用 Playwright 拦截同源请求，按 `fixtures.json` 推进确定性状态并校验实际请求体。真实服务用例通过隔离的 `APPFOUNDRY_HOME` 和随机测试端口启动现有本机服务器。测试使用合成状态与文件，通过只运行读取用例或把有待执行动作的场景隔离在浏览器拦截和测试控制器中来避免触发真实模型。工作器状态机回归沿用已有 `createWorker` 的 `executeStage` 注入点，测试构建之外没有新增模拟开关。

## 本机开发和 Vercel Preview

- 根目录锁定安装后，以 `npm run build` 生成 `dist/web`。`npm start` 在干净检出中先构建，再通过现有 Node 入口提供静态文件和真实 API。三个视图及旧片段共用根文档。静态服务限定构建目录和支持的类型，保留真实路径校验、安全响应头、本机 Host 和 Origin 检查，并对 HTML 使用与 Vercel 一致的现有 CSP。
- 本机 SQLite 用于常规开发。需要检查托管存储等价路径时，在本仓库按现有 `supabase/config.toml` 和迁移执行本地 `supabase start`。用 CLI 提供的本地 API URL 与服务端密钥设置 `SUPABASE_URL` 和 `SUPABASE_SECRET_KEY`，用合成数据核对新状态、版本更新和私有产物读写。仅操作本地实例。参见 [Supabase 本地开发](https://supabase.com/docs/guides/local-development/cli-workflows)。
- Vercel 保留项目根目录及 Other 预设，使用锁定 npm 安装和 `npm run build`，输出设为 `dist/web`，同源函数仍为根目录 `api/control.mjs`。保留现有 CSP、安全头及函数路径，静态规则与 `/api/control` 各自验证。若获得预览环境，使用与生产隔离的 Supabase 和 Preview 专用服务端变量，通过分开的工作器演示执行，停用工作器时验证仍可读取及排队。参见 [项目配置](https://vercel.com/docs/project-configuration/vercel-json) 与 [仓库部署指南](../docs/deploy.md)。

## 实现分工

前端工作树实现 `web/`，并在新入口接入时移除三个旧控制台静态入口。后端工作树只把 `bin/server.mjs` 的静态根目录接到 `dist/web` 并继续保护静态边界，沿用同一 API 和工作器启动逻辑。联调接入根 `package.json`、`package-lock.json`、`vercel.json`、`.gitignore`、lint 配置、文档与测试，并登记 `.appfoundry/checks.json`。签入源文件和锁文件，构建及测试输出留在各自工作目录。
