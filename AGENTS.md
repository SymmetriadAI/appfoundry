# AppFoundry

- 先核对已确认的[产品范围](.appfoundry/PRODUCT.md)、[设计](.appfoundry/DESIGN.md)、[设计规范](.appfoundry/DESIGN-GUIDELINES.md)和[接口](.appfoundry/INTERFACES.md)。工作台走同源 `POST /api/control`，浏览器测试使用隔离状态或测试夹具。
- 在 macOS 上通过可访问桌面的终端或已配置的 Linux 验收环境执行 Playwright 和原型截图；受限沙箱内执行非浏览器检查。
- 按[验收计划](.appfoundry/ACCEPTANCE.md)和[检查清单](.appfoundry/checks.json)执行锁定安装及检查。`npm run lint` 使用 [ESLint 配置](web/eslint.config.mjs)检查产品源码及控制 API 边界，校验公开站点和测试夹具导入及产物 HTML 渲染。生成文件遵循 [.gitignore](.gitignore)。
