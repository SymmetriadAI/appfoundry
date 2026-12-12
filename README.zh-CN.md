<h1 align="center"><img src="docs/brand/appfoundry-logo.webp" width="46" height="46" alt="" align="absmiddle"> AppFoundry</h1>

<p align="center"><strong>从需求到可交付的应用，一条流水线完成。</strong></p>

[![概念图展示了产品规格如何经过 AppFoundry 流水线，生成旅行网站、花园日志和跑步应用。](docs/brand/appfoundry-pipeline.webp)](#快速开始)

<p align="center">
  <strong><a href="#快速开始">快速开始</a></strong> ·
  <a href="#界面示例">界面示例</a> ·
  <a href="#项目文档">项目文档</a> ·
  <a href="https://github.com/SymmetriadAI/appfoundry/issues">问题反馈</a> ·
  <a href="README.md">English</a>
</p>

[AppFoundry](https://symmetriadai.github.io/appfoundry/) 是 [Symmetriad AI](https://github.com/SymmetriadAI) 开源的应用生成工具。你来定义谁会用这款应用、需要完成什么任务。需求明确后，AppFoundry 通过一条由 Codex 驱动的流水线完成设计、开发、联调和测试。你会拿到可运行的 Web 或原生移动应用，以及完整源码、Git 历史和部署说明。

<details>
<summary><strong>我们的理念</strong></summary>

**把整个产品做出来。** 志愿者今天在花园日志里写下一条笔记，关掉网页，明天回来还能找到它。为了让这件事从头到尾都能做成，AppFoundry 把输入表单、数据存储和记录列表接起来，交付一个能运行、能继续开发的 Git 项目。

**先定义需求。** 一条笔记只保存在自己的设备上，还是整个花园团队都能看见？这个选择会改变界面和数据存储方式。AppFoundry 在写代码之前，先把这些关键决定写进产品规格（Spec）。

**让风格适合场景。** 花园日志可以用柔和的绿色和宽松的行距，方便慢慢读笔记。跑步应用更适合高对比度的大数字，让人一眼读清配速。布局、字体和动效都应该服务于使用者当下的任务。

**把约定变成可执行的检查。** 如果需求写着「刷新后记录还在」，浏览器测试就要保存一条笔记，刷新页面，再找到刚才那条记录。独立的 Codex 会话会对照规格审查实现和测试，发现阻塞问题后，流水线会修复并重新测试。

</details>

## 快速开始

建议先试一个简单的网页应用。工作台自带本地数据库，会自动启动后台执行器，无需配置云服务。

### 1. 准备工具

安装 [Node.js 22.13 或更新版本](https://nodejs.org/en/download)（含 npm）和 [Git](https://git-scm.com/install/)。在 macOS 或 Linux 上打开终端，确认下面两条命令都能显示版本号。

```sh
node --version
git --version
```

运行以下命令，安装 [Codex 命令行工具](https://learn.chatgpt.com/docs/codex/cli) 并按提示登录。已安装的用户可以用 `codex login status` 检查登录状态。

```sh
npm install -g @openai/codex
codex login
```

### 2. 安装 AppFoundry

在终端里进入存放项目的目录，首次使用时运行以下命令。最后一步会安装 Chromium，供原型截图和浏览器测试使用。

```sh
git clone https://github.com/SymmetriadAI/appfoundry.git
cd appfoundry
npm ci --ignore-scripts
npm run browser:install
```

### 3. 打开工作台

在 `appfoundry` 目录里运行以下命令，保持终端窗口打开。

```sh
APPFOUNDRY_CODEX_NETWORK=1 npm start
```

等终端显示地址后，在浏览器打开 **[http://127.0.0.1:3847](http://127.0.0.1:3847/)**。看到 **执行器在线** 就可以开始了。

任务结束后，在终端按 `Ctrl+C` 停止工作台。下次使用时，重复第 3 步即可。

> `APPFOUNDRY_CODEX_NETWORK=1` 允许 Codex 访问网络。生成应用会消耗 Codex 账户额度，并在本机运行项目命令。请只导入可信的仓库，不要在需求中粘贴密码或密钥。

## 做出第一个应用

试着做一本叫 **Field Notes** 的花园日志。第一版只要能记下植物的变化，刷新网页后还能找到记录。

1. 点击 **新建运行**，保留 **新建项目**。
2. 在 **项目名称** 填写 `Field Notes`。两个平台默认都已勾选，取消勾选 **移动端**，只保留 **Web**。
3. 把下面这段话粘贴到 **产品构想**，点击 **启动流水线**。

> 给社区花园的志愿者做一本种植日志。每条记录包含植物名称、日期和一句观察笔记，按日期从新到旧排列。刷新页面后，在同一个浏览器里仍然能看到记录。第一版先不做登录和照片上传。

看到 **待回答** 时，打开这次运行，回答问题后点击 **提交回答并继续**。选中某个阶段，在 **产物** 中就能查看该阶段生成的文件。

### 找到代码，试用成品

看到 **已交付** 后，展开 **运行信息**，复制 **工作区路径**，用编辑器打开这个目录。每次运行都有独立的 Git 仓库，默认保存在 `~/.appfoundry/projects/` 下。可通过 `APPFOUNDRY_HOME` 更改数据根目录。

| 交付目录里的文件 | 用途 |
| --- | --- |
| `.appfoundry/DELIVERY.md` | 先读这份说明，按其中的命令启动刚生成的应用。 |
| `.appfoundry/PRODUCT.md` | 查看本次实现的功能和约定的范围。 |
| `.appfoundry/verification.json` | 核对执行过的检查和独立的 Codex 审查结果。 |

**亲手验收一次。** 在花园日志里给罗勒记上一笔「长出了第一对叶子」。保存并刷新页面，确认记录还在。**运行信息** 里的 **交付提交** 记录了这个版本的 Git 提交号。

<a name="gallery"></a>

## 界面示例

| [Field Notes](https://symmetriadai.github.io/appfoundry/#gallery) · 回答需求问题 | AppFoundry 官网 · [查看验收结果](site/assets/first-build-verification.json) |
| --- | --- |
| [![花园日志等待确认谁可以添加和查看记录](site/assets/scope-review.webp)](site/assets/scope-review.webp) | [![官网交付后，工作台展示的验收报告与审查结果](site/assets/workbench-verification.webp)](site/assets/workbench-verification.webp) |

## 更多用法

<details>
<summary><strong>继续开发已有的 Git 项目</strong></summary>

选择 **增量迭代**，在 **现有仓库路径** 填入仓库根目录的绝对路径，在 **本次变更** 写下要改的内容。请先运行 `git status`，确认没有未提交的更改。AppFoundry 会从当前提交创建独立副本，原仓库保持不变。

以前交付的项目可以直接导入。要导入其他仓库，请在 AppFoundry 根目录的 `.env` 文件中设置 `APPFOUNDRY_IMPORT_ROOTS`，填入可信的上级目录绝对路径，然后重启工作台。参见[配置示例](.env.example)。

</details>

<details>
<summary><strong>在 Codex 聊天中确认需求后再开始</strong></summary>

安装完成后，在 `appfoundry` 目录里运行以下命令，把 AppFoundry 注册为本地 [MCP 服务](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)。

```sh
codex mcp add appfoundry --env APPFOUNDRY_CODEX_NETWORK=1 -- "$(command -v node)" "$PWD/bin/mcp.mjs"
```

新开一个 Codex 对话，试着这样说。

> 帮我规划一个花园日志网页。先问清楚谁会用、第一版需要做什么、怎么判断它能用。整理成一份方案给我看，等我确认后再用 AppFoundry 开始生成。

Codex 会用 `appfoundry_start_from_spec` 提交确认过的方案。你可以让它用 `appfoundry_status` 查询进度，也可以打开工作台查看。[了解规格交接流程](protocol/README.md#从已确认规格启动)

</details>

<details>
<summary><strong>开发原生移动应用</strong></summary>

新建运行时勾选 **移动端**。要验证应用，执行任务的电脑需要装好目标平台的开发工具包（SDK），并准备可用的模拟器或真机。参见[验收环境说明](docs/harness.md)。

</details>

## 常见问题

| 遇到的情况 | 处理方法 |
| --- | --- |
| 终端提示 `EADDRINUSE`，端口已占用 | 运行 `APPFOUNDRY_PORT=3848 APPFOUNDRY_CODEX_NETWORK=1 npm start`，打开 [3848 端口的工作台](http://127.0.0.1:3848/)。 |
| 默认模型不可用 | 用 `codex login status` 检查登录状态。新建运行时打开 **高级设置**，为各阶段填写账户可用的模型。默认使用 `gpt-6.2-sol`，推理强度为 `xhigh`。 |
| Chromium 无法启动 | 重新运行 `npm run browser:install`。在 macOS 上，请从能访问桌面的终端启动工作台。 |
| 验收失败 | 打开 **端到端验证** 查看报告。若缺少依赖，先补齐依赖，再点击 **重新验收**（如有）。 |

## 项目文档

- **使用指南** · [产品官网](https://symmetriadai.github.io/appfoundry/) · [流程阶段与交付文件](protocol/README.md) · [环境变量](.env.example)
- **设计资源** · [界面与动效库](docs/design-guidelines/INDEX.md) · [落地页参考库](docs/design-guidelines/landing-references/README.md)
- **开发与部署** · [工作台开发与测试](web/README.md) · [本机与 Docker 验收](docs/harness.md) · [托管部署](docs/deploy.md) · [官网源码](site/)

## 参与贡献

遇到问题可以先[搜索已有讨论](https://github.com/SymmetriadAI/appfoundry/issues)，或[提交新问题](https://github.com/SymmetriadAI/appfoundry/issues/new)。请写明操作系统、Node.js 和 Codex 版本、复现步骤、预期结果和实际现象。分享日志或截图前，请去掉令牌、个人路径和私有项目内容。

提交 Pull Request 时，建议一次聚焦一个改动，说明改动原因和验证结果。所需命令见[开发与测试指南](web/README.md#验收)。

## 许可证

[Apache License 2.0](LICENSE) · [第三方许可与署名](THIRD_PARTY_NOTICES.md)
