# 验证执行环境

AppFoundry 按项目的 `.appfoundry/checks.json` 运行锁定依赖安装和验收命令。工作器将每条命令的退出码、耗时和脱敏输出写入验证报告。默认使用工作器主机执行。需要 iOS 模拟器、Android 模拟器或真实设备的运行使用主机，并提供对应 SDK 和测试工具。

## macOS 浏览器验收

原型截图、工作台浏览器测试及生成项目的主机 Web 验收会先检查 macOS 会话。Codex 受限沙箱或无法访问桌面会话时，启动前会报告环境错误，Web 验收记录为未通过。可以在已登录桌面的本机终端启动工作器，或使用已配置的 Linux 工作器。Docker 模式在容器内执行验收；原型截图仍由工作器主机执行。

## Docker 模式

Web 项目可在 macOS 或 Linux 工作器上启用 Docker 验证。通过本机 Docker daemon 提供已准备的镜像，镜像需要包含所用 Node 版本、包管理器以及浏览器和系统依赖。Playwright 项目需要让镜像的浏览器版本与项目锁文件对应。使用 v1.65.2 的项目可执行以下命令。

```sh
docker pull mcr.microsoft.com/playwright:v1.65.2-noble
export APPFOUNDRY_CHECK_RUNNER=docker
export APPFOUNDRY_CHECK_DOCKER_IMAGE=mcr.microsoft.com/playwright:v1.65.2-noble
export APPFOUNDRY_CHECK_DOCKER_NETWORK=bridge
npm run worker
```

工作器每次验证开始时，把镜像名解析到本地镜像 ID。每条验证命令启动独立容器，并共享这次验证的临时工作树和专用用户目录。构建和测试可以读取已安装的依赖及包管理器缓存。容器根文件系统只读，临时目录可写。测试服务器应由测试命令在容器内启动，使用容器自己的回环地址。Docker 模式下，工作器运行用户的 UID 和 GID 需要有权写入挂载的工作树。

网络默认为 `none`，适用于依赖缓存和浏览器已随镜像提供的离线验证。需要访问软件包仓库时设置 `bridge`，它也会给同次验证的构建和测试命令开放网络。容器只绑定验证工作树。专用用户目录在该工作树内创建，并随本轮验证清理。Docker socket 和工作器凭据保留在容器外。

配置错误、不可用的 Docker daemon、未准备的镜像、缺少包管理器，以及尝试在 Docker 中验证原生应用，均会作为环境问题进入验证报告。修复工作器配置后，可从控制台重试该阶段。验证脚本本身失败时，依然由原有生成、验证和修复循环处理。

- [Playwright Docker 镜像](https://playwright.dev/docs/docker)
- [Docker 挂载行为](https://docs.docker.com/engine/storage/bind-mounts/)
