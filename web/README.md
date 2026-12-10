# AppFoundry 工作台前端

`/`、`/?view=new` 和 `/?run=<id>` 分别打开工作台、新建运行和详情，共用 `web/index.html`。旧 `/#run=<id>` 会规范化为查询链接。生产构建通过同源 `POST /api/control` 访问实际存储和工作器。公开介绍页在独立的 `site/` 目录。

工作台提交 `answer` 时传入可选的 `expectedRound`，取读取到的 `conversation.length`。控制器在同一写事务内核对轮次，过期提交返回 409。现有未传入轮次的调用继续按原协议提交。

从仓库根目录安装和运行。`npm start` 会先构建 `dist/web`，再启动本机服务和内置工作器。环境变量见 [`.env.example`](../.env.example)，托管与本地 Supabase 配置见[部署指南](../docs/deploy.md)。

```sh
npm ci --ignore-scripts
npm run browser:install
npm start
```

React、Vite、Tailwind CSS 及检查工具的版本由根包和 npm 锁文件固定。产品使用 shadcn/ui Radix registry 的 Button 和 Tabs，组件源地址和 MIT 许可保留在 [`src/components/ui`](src/components/ui)。[`eslint.config.mjs`](eslint.config.mjs)覆盖界面和 Node 控制边界，并限制从产品导入公开站点、验收规格及测试夹具。

## 验收

```sh
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run test:performance
```

浏览器用例对实际构建执行，共用[合成测试数据](tests/fixtures.json)。请勿把真实运行记录、凭据或个人路径写入测试数据。真实控制接口用例从临时目录启动 `bin/server.mjs`，用隔离的 SQLite、已结束的合成运行和测试令牌验证三个入口、同源访问及证据读取。其余场景在浏览器测试中使用确定性响应，覆盖状态转移及错误。性能检查按[预算文件](tests/performance-budgets.json)验证包体和交互延迟。

桌面和窄屏浏览器用例默认在 `test-results/workbench` 保存六张截图，可用 `APPFOUNDRY_WEB_SCREENSHOTS` 指定目录。工作器需要与锁文件中 Playwright 版本匹配的 Chromium 和系统库。macOS 上的浏览器测试先检查沙箱和桌面会话。环境受限时直接报告原因；可用环境中仍可显式设置 `APPFOUNDRY_CHROMIUM_SINGLE_PROCESS=1` 选择单进程模式。
