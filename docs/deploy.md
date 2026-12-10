# 托管控制台

Vercel 提供静态控制台和 `/api/control`。Supabase Postgres 保存运行状态、事件和工作器心跳，私有 Storage bucket 保存设计原型、协议文档和测试报告。常驻 Node 工作器在独立工作区运行 Codex CLI、浏览器和构建工具。工作器离线时仍可查看记录和提交运行，排队任务会在工作器启动后继续。

## 1. 配置 Supabase

使用专门的 Supabase 项目，启用 Data API 并保留 `public` 为暴露 schema。初始化迁移只创建 `appfoundry_state` 和私有桶 `appfoundry-artifacts`。运行表启用了 RLS，只有服务端 `service_role` 获得读取和更新权限。

在仓库根目录登录 Supabase CLI，然后先检查计划，再执行迁移。以下命令使用 Supabase CLI 3.5.0 的目标参数。

```sh
supabase login
supabase db push --remote=<项目引用> --dry-run
supabase db push --remote=<项目引用>
supabase migration list --remote=<项目引用>
```

从项目设置记录 `SUPABASE_URL`。为 Vercel 和工作器分别创建供服务端使用的 Supabase secret key。开发环境可以运行 `supabase start`，使用命令显示的本地 URL 和 Secret key。

### 本地迁移与初始数据

在有 Docker 兼容运行时的开发环境中，从仓库根目录运行以下命令。`db reset --no-seed` 仅用于可重置的本地测试实例，会清除该实例的状态。

```sh
supabase start
supabase migration list
supabase db reset --no-seed
```

迁移会写入空的 `appfoundry_state` 快照并创建私有产物桶。`supabase/config.toml` 关闭了独立 SQL 种子。需要运行样本时，在隔离的本地实例通过控制器或 `createStore().transact()` 写入合成数据，再用 `createStore().putArtifact()` 存入证据，避免把样本或服务密钥带入迁移。在本地 `.env` 中填入 CLI 提供的 `SUPABASE_URL`、`SUPABASE_SECRET_KEY`，并为验收设置独立的 `APPFOUNDRY_HOME`。可将下文的只读查询用于核对初始版本和数量。 [Supabase 本地迁移](https://supabase.com/docs/guides/local-development/database-migrations)

## 2. 部署 Vercel

将当前仓库导入 Vercel，Root Directory 设为仓库根目录，Framework Preset 选择 **Other**。`vercel.json` 通过 `npm ci --ignore-scripts` 安装、`npm run build` 构建并发布 `dist/web`。根目录的 `api/control.mjs` 提供同源 `/api/control`。在部署环境添加以下变量。

| 变量 | 用途 |
| --- | --- |
| `SUPABASE_URL` | Supabase 项目 URL |
| `SUPABASE_SECRET_KEY` | 供 Vercel Node 函数使用的服务端 secret key |
| `APPFOUNDRY_TOKEN` | 单用户控制台访问令牌，用 `openssl rand -hex 32` 生成 |

预览和生产如需各自独立状态，分别使用对应 Supabase 项目或分支及工作器。通过 Vercel 项目部署后，在控制台输入访问令牌。该令牌可查看和操作这一部署的全部运行。

## 3. 运行工作器

在装有 Node 24、Git 和已登录的 Codex CLI 的工作器主机上检出仓库。生成项目运行时所需软件由选用的技术栈决定。iOS 原生模拟器测试需要 macOS 与已安装的 Xcode 模拟器，Android 原生模拟器测试需要 Android SDK 与可用模拟器。

通过主机服务管理器或秘密存储配置环境变量，然后在仓库根目录运行 `npm ci --ignore-scripts`、`npm run browser:install` 和 `npm run worker`。对于长时运行，为工作器保留可持久化磁盘并配置进程自动重启。

| 变量 | 用途 |
| --- | --- |
| `SUPABASE_URL` | 与目标控制台相同的 Supabase 项目 URL |
| `SUPABASE_SECRET_KEY` | 供工作器使用的服务端 secret key |
| `APPFOUNDRY_HOME` | 持久化工作目录，默认为 `~/.appfoundry` |
| `APPFOUNDRY_IMPORT_ROOTS` | 允许导入的已有仓库范围，多个目录以系统路径分隔符连接 |

增量运行使用工作器主机上的绝对路径，因此本机控制台和托管控制台都应提交工作器能读取的路径。保留同一个工作目录来恢复运行，生成仓库和 Git 检查点都存放在该主机。控制台通过 Supabase 读取已经发布的文档、图片和报告。

可通过本机 `npm start` 同时运行控制台和工作器。省略 Supabase 配置时，两者使用同一个 SQLite 文件。连接托管 Supabase 项目时，本机工作器与 Vercel 控制台共享相同的任务状态。

## 上线验证

1. 打开 Vercel 预览 URL，填入访问令牌，确认运行历史能加载。
2. 启动工作器，等待控制台显示工作器在线。
3. 提交一个小型 Web 项目，回答一次需求澄清并确认工作器继续处理。
4. 打开控制台中的一份协议文件和一张原型图，确认私有 Storage 产物可读。
5. 在 Supabase SQL Editor 执行以下只读查询，检查版本号和运行数量是否增加。

```sql
select version, (select count(*) from jsonb_object_keys(body -> 'runs')) as runs
from public.appfoundry_state
where id = 1;
```

- [Supabase 服务器密钥](https://supabase.com/docs/guides/getting-started/api-keys)
- [Supabase CLI 迁移](https://supabase.com/docs/guides/deployment/database-migrations)
- [Vercel Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js)
