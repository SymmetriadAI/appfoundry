import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { CURRENT_PROTOCOL_VERSION, DEFAULT_MODEL, usesModelVisuals } from './catalog.mjs';
import { CODEX_EFFORTS, codexServiceTier, safeDiagnostic } from './codex.mjs';
import { contentGuide, readLandingContent } from './landing-content.mjs';
import { conceptMode } from './landing-concepts.mjs';
import { imageConcurrency } from './prototype-work.mjs';
import {
  loadLandingPageReferences, loadUiSkillReferences, loadVerificationSkillReferences,
} from './design-references.mjs';
import { paths, readJSON, within, work } from './stage-files.mjs';
import { selectionFiles } from './visual-selection.mjs';
import { boardFiles } from './visual-board.mjs';
import { checkpointStage } from './workspace.mjs';
import { executeStage } from './stages.mjs';

export const EVAL_STAGES = ['design', 'screens', 'prototype'];

export function evalProtocol(value, fromStage = 'design') {
  if (fromStage !== 'design') {
    if (value !== undefined) throw new Error('The seed determines the replay protocol. Omit --protocol.');
    return;
  }
  if (value === undefined) return CURRENT_PROTOCOL_VERSION;
  if (![33, 34].includes(value)) throw new Error('Invalid eval protocol. Choose 33 or 34.');
  return value;
}
const quickstartCommands = ['npm start',
  'codex mcp add appfoundry -- "$(command -v node)" "$PWD/bin/mcp.mjs"'];

export const BENCHMARK_CASES = {
  'appfoundry-devtool': {
    id: 'appfoundry-devtool',
    category: 'tob-devtool',
    title: 'AppFoundry',
    quickstartCommands,
    idea: '为 AppFoundry 打造面向软件工程师与独立开发者的公开落地页。AppFoundry 是基于 Codex 的规格驱动应用生成流水线：先在聊天或本机工作台确认需求，再冻结设计令牌、双语多视口原型与 OpenAPI 契约，在独立 Git 工作树中并行实现前后端，并经锁定命令验收、Playwright 真实测试与独立只读 Codex 审查通过后才交付可检出 Git 提交。支持新建 Web / 原生移动应用与已有 Git 仓库增量开发。',
    productMarkdown: `# AppFoundry 公开落地页规格

## 目标受众
- 评估 spec-driven AI 开发流水线的软件工程师、技术负责人与独立开发者。

## 核心价值主张
- 先冻结规格、设计、双语原型与接口契约，再在互斥 Git 工作树中并行实现前后端，经锁定命令测试与独立只读 Codex 审查后交付可检出提交。
- 同时支持新建（Web：Next.js / React / TypeScript；移动端：Expo / React Native；后端：Supabase）与已有本地 Git 仓库增量开发。

## 需要讲清的技术取舍与案例
- 让读者理解为什么先定义验收，区分检查命令成功和产品获准交付。展示管理员移除图库成员后，用原来的链接重试读取原图的验收场景。说明需要观察是否仍可读取图片数据。
- 团队图库试点最后一轮记录中，14 条检查命令全部通过，独立审查仍有 8 项阻塞，交付暂停。缺少真实 Supabase Storage 网关的验证。不能表述成 8 个已复现的故障或通用成功率。

## 核心页面与转化动作
- 公开落地页 \`/\`（支持简体中文 \`zh-CN\` 与英文 \`en\` 自动识别与切换）。
- 主行动（Primary CTA）：跳转本机快速启动区（本机工作台启动命令 + Codex MCP 注册命令）。
- 在 AppFoundry 仓库根目录启动工作台：\`npm ci --ignore-scripts\`、\`npm run browser:install\`、\`${quickstartCommands[0]}\`。打开 \`http://127.0.0.1:3847/\`。
- 在同一目录注册本机 MCP：\`${quickstartCommands[1]}\`。
- 必须仅基于真实仓库能力，禁止编造客户 Logo、评价或虚构数据指标。
`,
    brief: {
      version: 1,
      audiences: [
        {
          id: 'engineer',
          name: '软件工程师与独立开发者',
          needs: [
            '3 秒内看懂 AppFoundry 是规格驱动的 Codex 应用生成与验证流水线',
            '理解冻结规格、并行 Git 工作树与独立只读审查机制',
            '快速复制本机启动或 Codex MCP 注册命令开始试用',
          ],
        },
      ],
      flows: [
        {
          id: 'evaluate-and-start-local',
          platform: 'web',
          audienceId: 'engineer',
          trigger: '访问 AppFoundry 公开落地页',
          steps: [
            '在首屏理解产品定位并通过产品舞台看到规格到交付的真实流水线',
            '浏览交互式流水线演示、工程能力与可核对交付物说明',
            '点击主 CTA 跳转至本机启动区并复制工作台或 Codex MCP 命令',
          ],
          success: '访客在无需登录的情况下理解工作原理并完成本机启动命令复制',
          edgeCases: ['390px 窄屏完整显示标题与主 CTA', '无脚本与减弱动态下核心内容与命令完整可用'],
        },
        {
          id: 'switch-landing-locale',
          platform: 'web',
          audienceId: 'engineer',
          trigger: '在不同浏览器语言环境访问或点击顶栏语言切换',
          steps: ['根据浏览器语言自动匹配简体中文或英文', '点击语言切换并在刷新后保持选择'],
          success: '全部标题、正文、演示文案与标签即时切换并持久化',
          edgeCases: ['非中英文浏览器回退至简体中文', '英文长标题不溢出容器'],
        },
      ],
      changedFlowIds: ['evaluate-and-start-local', 'switch-landing-locale'],
    },
  },
  'pulse-saas': {
    id: 'pulse-saas',
    category: 'tob-saas',
    title: 'PulseLedger Analytics',
    idea: '面向 B2B SaaS 增长与产品团队的实时埋点与漏斗诊断工作台公开落地页。主打零采样事件流、SQL 透明可查的漏斗对比与异常告警，主行动是预约演示或体验交互式只读沙箱。',
    productMarkdown: `# PulseLedger Analytics 公开落地页规格

## 目标受众
- 需要高可信漏斗归因与实时事件查询的 SaaS 产品经理与数据工程师。

## 核心价值主张
- 零采样实时事件摄取、可直接展开底层 SQL 的转化漏斗、以及按版本发布自动标记的留存波动诊断。

## 转化动作
- 主行动（Primary CTA）：打开免登录只读体验沙箱或提交团队演示预约表单。
- 仅使用真实可演示的产品功能视图与代表性示例数据，不伪造客户证言。
`,
    brief: {
      version: 1,
      audiences: [
        {
          id: 'product-lead',
          name: 'SaaS 产品与数据负责人',
          needs: ['直观看到漏斗分析与 SQL 透明核查工作台', '判断接入复杂度并快速进入只读沙箱或预约演示'],
        },
      ],
      flows: [
        {
          id: 'explore-and-book-demo',
          platform: 'web',
          audienceId: 'product-lead',
          trigger: '访问 PulseLedger 公开介绍页',
          steps: ['在首屏查看实时事件漏斗工作台预览', '对比查询透明性与告警能力', '点击主行动进入体验或填写预约表单'],
          success: '清晰展示表单提交成功与校验反馈',
          edgeCases: ['无效邮箱给出行内提示', '移动端完整可读且无横向滚动'],
        },
      ],
      changedFlowIds: ['explore-and-book-demo'],
    },
  },
  'solstice-roasters': {
    id: 'solstice-roasters',
    category: 'toc-consumer',
    title: 'Solstice Roasters 节气烘焙',
    idea: '面向精品手冲爱好者的单品咖啡豆节气订阅品牌公开落地页。每两周按产地微批次现烘直发，强调清晰风味轮、冲煮配方卡与随时暂停订阅，主行动是定制首盒品鉴套装。',
    productMarkdown: `# Solstice Roasters 节气烘焙 公开落地页规格

## 目标受众
- 在家制作手冲或意式浓缩、关注产地透明与新鲜烘焙日期的咖啡爱好者。

## 核心价值主张
- 产地可溯源的单品微批次咖啡豆，下单后 48 小时内小批量烘焙发货，每盒随附手冲水温与研磨度卡片。

## 转化动作
- 主行动（Primary CTA）：选择风味偏好并定制首盒品鉴订阅（支持随时跳过或暂停）。
- 视觉需要呈现真实温暖的手冲咖啡场景、烘焙质感与产地风味层次。
`,
    brief: {
      version: 1,
      audiences: [
        {
          id: 'coffee-drinker',
          name: '家庭手冲咖啡爱好者',
          needs: ['第一眼感受温暖新鲜的精品烘焙与风味品质', '30 秒内按酸度/烘焙度挑选首盒品鉴套装'],
        },
      ],
      flows: [
        {
          id: 'customize-tasting-box',
          platform: 'web',
          audienceId: 'coffee-drinker',
          trigger: '打开节气烘焙落地页',
          steps: ['感受当季单品主视觉与风味亮点', '浏览当期微批次产区与冲煮建议', '选择烘焙偏好并点击定制首盒'],
          success: '确认风味偏好并展示清晰的订阅配送周期说明',
          edgeCases: ['窄屏首屏完整展示标题与定制按钮', '中英双语风味描述自然排版'],
        },
      ],
      changedFlowIds: ['customize-tasting-box'],
    },
  },
  'ops-approval-workbench': {
    id: 'ops-approval-workbench',
    category: 'tob-product',
    title: 'Gatehouse 发布审批台',
    idea: '面向企业研发与运维团队的生产发布审批工作台（纯产品界面，无公开落地页）。核心包含待处理发布队列（筛选与状态分组）、发布详情（变更摘要、回滚预案、检查项结果、审批日志）以及一键批准/退回操作，要求极高的信息层次、键盘可达性与克制高效的功能动效。',
    productMarkdown: `# Gatehouse 发布审批台 规格

## 目标受众
- 每日处理十余条生产变更的研发值班负责人与发布审批人。

## 核心界面（纯产品界面）
- 待审批队列 \`/\`（列表分诊、按状态与服务筛选、紧急发布置顶）。
- 发布详情 \`/releases/:id\`（主从结构或详情视图：变更摘要、自动检查清单、审批决策、历史事件流）。
- 无需公开 Landing Page，视觉全部采用真实工程数据与 UI 控件，不使用无关装饰插图或抽象 3D 模型。

## 关键约束
- 审批按钮与高危退回弹窗需具备清晰的层次与二次确认。
- 390px 移动端可单手完成审批查看与状态切换，无横向溢出。
`,
    brief: {
      version: 1,
      audiences: [
        {
          id: 'release-approver',
          name: '发布审批负责人',
          needs: ['快速分诊高优先级待审批发布单', '在详情页核对检查结果并执行批准或退回'],
        },
      ],
      flows: [
        {
          id: 'triage-and-approve-release',
          platform: 'web',
          audienceId: 'release-approver',
          trigger: '打开 Gatehouse 审批工作台',
          steps: [
            '在队列中按服务或状态筛选待审批发布单',
            '打开目标发布单核对自动检查证据与变更范围',
            '点击批准或退回并查看即时状态反馈与审计记录',
          ],
          success: '审批状态即时更新并写入审计事件流，队列计数同步刷新',
          edgeCases: ['网络失败时保留表单输入并提示重试', '390px 窄屏完整可读且触控目标 ≥ 44px'],
        },
      ],
      changedFlowIds: ['triage-and-approve-release'],
    },
  },
  'habit-journal-app': {
    id: 'habit-journal-app',
    category: 'toc-product',
    title: 'Stillday 晨间习惯手账',
    idea: '面向个人用户的极简日常习惯打卡与三行复盘手账 Web 应用（纯产品界面）。首页聚焦今日习惯打卡清单与本周节律条，支持展开手账记录感受与查看近 7 天回顾，强调温和克制的浅色纸感层次、无压迫感排版与顺滑的微交互反馈。',
    productMarkdown: `# Stillday 晨间习惯手账 规格

## 目标受众
- 希望在 2 分钟内完成每日核心习惯打卡与简短文字复盘的个人用户。

## 核心界面（纯产品界面）
- 今日手账 \`/\`（今日日期标题、3–5 个核心习惯打卡项、本周节律进度条、可展开的今日三行笔记）。
- 习惯管理与回顾 \`/history\`（7 天打卡记录与习惯编辑）。
- 无需公开 Landing Page；界面温暖平静、信息克制，保持清晰的阅读层次与触控反馈。
`,
    brief: {
      version: 1,
      audiences: [
        {
          id: 'daily-journaler',
          name: '日常习惯记录者',
          needs: ['一屏完成今日核心习惯打卡', '随时展开记录简短复盘且不被冗余统计打扰'],
        },
      ],
      flows: [
        {
          id: 'checkin-and-reflect',
          platform: 'web',
          audienceId: 'daily-journaler',
          trigger: '清晨打开 Stillday 今日手账',
          steps: [
            '查看今日待打卡习惯并逐项轻点完成',
            '展开今日复盘面板写下简短记录并保存',
            '切换至近 7 天回顾确认连续节律',
          ],
          success: '打卡状态与复盘内容即时反馈并同步反映在周节律条中',
          edgeCases: ['减弱动态模式下打卡与展开即时呈现终态', '窄屏单手操作舒适无溢出'],
        },
      ],
      changedFlowIds: ['checkin-and-reflect'],
    },
  },
};

function runGit(cwd, args) {
  return execFileSync('git', [
    '-C', cwd,
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=AppFoundry Eval',
    '-c', 'user.email=eval@appfoundry.local',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function currentRepoCommit(repoRoot) {
  try {
    return runGit(repoRoot, ['describe', '--always', '--dirty', '--exclude', '*']);
  } catch {
    return 'unknown';
  }
}

async function seedCaseId(seedDir) {
  if (!seedDir) return;
  const root = resolve(seedDir);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(root, '..', 'eval-result.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let tagged;
  if (existsSync(join(root, '.git')) && runGit(root, ['tag', '--list', 'eval-seed'])) {
    const subject = runGit(root, ['log', '-1', '--format=%s', 'refs/tags/eval-seed']);
    tagged = /^Seed benchmark case ([a-z0-9-]+)$/.exec(subject)?.[1];
  }
  if (manifest?.caseId && tagged && manifest.caseId !== tagged) throw new Error('Seed manifest and Git checkpoint identify different cases.');
  return manifest?.caseId ?? tagged;
}

export function stageSlice(fromStage = 'design', toStage = 'prototype') {
  const start = EVAL_STAGES.indexOf(fromStage);
  const end = EVAL_STAGES.indexOf(toStage);
  if (start < 0 || end < 0 || start > end) {
    throw new Error(`Invalid stage range: --from ${fromStage} --to ${toStage}. Expected subset of ${EVAL_STAGES.join(' -> ')}.`);
  }
  return EVAL_STAGES.slice(start, end + 1);
}

export function evalStageEfforts(stages, effort, overrides = {}) {
  if (!CODEX_EFFORTS.includes(effort)) throw new Error(`Invalid eval effort: ${effort}`);
  for (const [stage, value] of Object.entries(overrides)) {
    if (!EVAL_STAGES.includes(stage) || !CODEX_EFFORTS.includes(value)) {
      throw new Error(`Invalid eval stage effort: ${stage}=${value}`);
    }
  }
  return Object.fromEntries(stages.map(stage => [stage, overrides[stage] ?? effort]));
}

export async function inspectPromptBudget() {
  const landing = {};
  for (const stage of ['design', 'screens', 'prototype', 'contracts', 'frontend', 'integration', 'verify']) {
    const [entry] = await loadLandingPageReferences(stage);
    landing[stage] = {
      bytes: Buffer.byteLength(entry.excerpt),
      truncated: entry.excerpt.includes('[Excerpt shortened]'),
    };
  }
  const uiSkills = {};
  let webLandingSkillBytes = 0;
  for (const stage of [...Object.keys(landing), 'debug']) {
    const [ui, verification] = await Promise.all([
      loadUiSkillReferences(stage, ['web']),
      loadVerificationSkillReferences(stage),
    ]);
    uiSkills[stage] = [...ui, ...verification].map(entry => ({
      skill: entry.skill ?? entry.source, bytes: Buffer.byteLength(entry.excerpt),
      truncated: entry.excerpt.includes('[Excerpt shortened]'),
    }));
    if (stage !== 'debug') {
      webLandingSkillBytes += landing[stage].bytes + uiSkills[stage].reduce((sum, entry) => sum + entry.bytes, 0);
    }
  }
  const anyTruncated = [
    ...Object.values(landing),
    ...Object.values(uiSkills).flat(),
  ].some((item) => item?.truncated);
  const contentBytes = (await readFile(contentGuide)).length;
  return { landing, uiSkills, webLandingSkillBytes, contentBytes, anyTruncated };
}

async function seedEvalWorkspace({ targetDir, benchmarkCase, seedDir, fromStage }) {
  await mkdir(targetDir, { recursive: true });
  if (seedDir) {
    const resolvedSeed = resolve(seedDir);
    const stageIndex = EVAL_STAGES.indexOf(fromStage);
    const upstreamTags = ['eval-seed', ...EVAL_STAGES.slice(0, stageIndex).map(stage => `eval-after-${stage}`)];
    const neededTag = upstreamTags.at(-1);
    const hasGit = existsSync(join(resolvedSeed, '.git'));
    if (hasGit) {
      const tags = runGit(resolvedSeed, ['tag', '--list']).split(/\r?\n/).filter(Boolean);
      if (tags.includes(neededTag)) {
        const format = runGit(resolvedSeed, ['rev-parse', '--show-object-format']);
        runGit(targetDir, ['init', '-q', '-b', 'eval-main', '--object-format=' + format]);
        const refs = upstreamTags.filter(tag => tags.includes(tag)).map(tag => `refs/tags/${tag}:refs/tags/${tag}`);
        runGit(targetDir, ['fetch', '--no-tags', '--no-recurse-submodules', '--', resolvedSeed, ...refs]);
        runGit(targetDir, ['checkout', '-B', 'eval-main', neededTag]);
        return runGit(targetDir, ['rev-parse', 'HEAD']);
      }
      if (tags.includes('eval-seed') || tags.some(tag => tag.startsWith('eval-after-'))) {
        throw new Error(`Seed is missing checkpoint ${neededTag} required for ${fromStage}.`);
      }
    }
    // Untagged workspace seed: clear outputs at/after fromStage so A/B comparison stays clean.
    await cp(resolvedSeed, targetDir, { recursive: true, filter: path => basename(path) !== '.git' });
    await within(targetDir, work, { directory: true });
    if (stageIndex <= 2) {
      await rm(join(targetDir, paths.prototype), { recursive: true, force: true });
      await rm(join(targetDir, paths.webAuditions), { force: true });
      await rm(join(targetDir, '.appfoundry/web-auditions'), { recursive: true, force: true });
    }
    if (stageIndex <= 1) {
      await rm(join(targetDir, paths.webTrials), { force: true });
      await rm(join(targetDir, paths.webCompositions), { force: true });
      await rm(join(targetDir, paths.screenDoc), { force: true });
      await rm(join(targetDir, paths.pages), { force: true });
    }
    await rm(join(targetDir, paths.visualReview), { force: true });
    if (stageIndex === 0) {
      await rm(join(targetDir, paths.webBehavior), { force: true });
      for (const [name] of [...selectionFiles, ...boardFiles(3)]) await rm(join(targetDir, name), { force: true });
      await rm(join(targetDir, paths.landingContent), { force: true });
      await rm(join(targetDir, paths.design), { force: true });
      await rm(join(targetDir, paths.specification), { force: true });
      await rm(join(targetDir, paths.tokens), { force: true });
    }
    runGit(targetDir, ['init', '-q', '-b', 'eval-main']);
    const required = [paths.product, paths.brief];
    const present = file => existsSync(join(targetDir, file));
    if (stageIndex >= 1) {
      required.push(paths.design, paths.specification, paths.tokens, ...[paths.webBehavior, paths.landingContent].filter(present));
      if (present(paths.visualSelection)) {
        // A seed may ignore all of .appfoundry. Only checkpoint known study
        // paths for this selection, never arbitrary paths from its manifest.
        const selection = await readJSON(targetDir, paths.visualSelection);
        const count = selection.version === 2 && Array.isArray(selection.scenes) ? selection.scenes.length : 1;
        const studies = [...selectionFiles, ...([2, 3].includes(count) ? boardFiles(count) : [])];
        required.push(...studies.map(([file]) => file).filter(present));
      }
    }
    if (stageIndex >= 2) {
      required.push(paths.screenDoc, paths.pages, ...[paths.webCompositions, paths.webTrials].filter(present));
    }
    await checkpointStage(targetDir, 'eval-seed', required);
    runGit(targetDir, ['tag', '-f', neededTag]);
    return runGit(targetDir, ['rev-parse', 'HEAD']);
  }

  if (fromStage !== 'design') {
    throw new Error(`Starting from "${fromStage}" requires --seed <previous-eval-repo> so upstream artifacts exist.`);
  }
  const productPath = join(targetDir, paths.product);
  const briefPath = join(targetDir, paths.brief);
  await mkdir(dirname(productPath), { recursive: true });
  await writeFile(productPath, benchmarkCase.productMarkdown);
  await writeFile(briefPath, JSON.stringify(benchmarkCase.brief, null, 2) + '\n');
  runGit(targetDir, ['init', '-q', '-b', 'eval-main']);
  runGit(targetDir, ['add', '.']);
  runGit(targetDir, ['commit', '-qm', `Seed benchmark case ${benchmarkCase.id}`]);
  runGit(targetDir, ['tag', '-f', 'eval-seed']);
  return runGit(targetDir, ['rev-parse', 'HEAD']);
}

function summarizeMotion(diagnostics, images) {
  const views = diagnostics.filter(entry => entry.motion?.normal && entry.motion?.reduced);
  const measured = new Set(views.map(entry => entry.path));
  const expected = images.filter(image => image.platform === 'web');
  if (!expected.length || expected.some(image => !measured.has(image.path))) {
    throw new Error('Prototype motion evidence is missing for a rendered Web view.');
  }
  const totals = mode => views.reduce((sum, entry) => ({
    errors: sum.errors + entry.motion[mode].errors,
    warnings: sum.warnings + entry.motion[mode].warnings,
  }), { errors: 0, warnings: 0 });
  const normal = totals('normal'), reduced = totals('reduced');
  return { views: views.length, normal, reduced, errors: normal.errors + reduced.errors, warnings: normal.warnings + reduced.warnings };
}

export async function runLandingEvalCase({
  caseId,
  protocolVersion,
  label,
  fromStage = 'design',
  toStage = 'prototype',
  seedDir = null,
  model = DEFAULT_MODEL.model,
  effort = DEFAULT_MODEL.effort,
  stageEfforts = {},
  selfReview = true,
  outputRoot,
  repoRoot,
  cli,
  onLog = () => {},
}) {
  const seedId = await seedCaseId(seedDir);
  if (seedId && caseId && seedId !== caseId) {
    throw new Error(`Seed case ${seedId} differs from requested case ${caseId}.`);
  }
  caseId ??= seedId ?? (seedDir ? 'custom-seed' : 'appfoundry-devtool');
  const benchmarkCase = Object.hasOwn(BENCHMARK_CASES, caseId) ? BENCHMARK_CASES[caseId] : undefined;
  if (!benchmarkCase && !seedDir) {
    throw new Error(`Unknown case "${caseId}". Available cases: ${Object.keys(BENCHMARK_CASES).join(', ')}.`);
  }
  const stages = stageSlice(fromStage, toStage);
  const selectedProtocol = evalProtocol(protocolVersion, fromStage);
  const efforts = evalStageEfforts(stages, effort, stageEfforts);
  const pipelineCommit = currentRepoCommit(repoRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeLabel = String(label || 'run').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 48);
  const resolvedCaseId = benchmarkCase?.id ?? 'custom-seed';
  await mkdir(outputRoot, { recursive: true });
  const runDir = await mkdtemp(join(outputRoot, `${stamp}_${resolvedCaseId}_${safeLabel}-`));
  const runSlug = basename(runDir);
  const repoDir = join(runDir, 'repo');

  const seedCommit = await seedEvalWorkspace({ targetDir: repoDir, benchmarkCase, seedDir, fromStage });

  const run = {
    id: `eval-${runSlug}`,
    workflow: 'relaxed',
    title: benchmarkCase?.title ?? safeLabel,
    idea: benchmarkCase?.idea ?? `Evaluate landing page pipeline (${safeLabel})`,
    mode: 'new',
    platforms: ['web'],
    protocolVersion: selectedProtocol,
    specification: { source: 'chat', revision: 1 },
  };

  // Replays retain the seed's independent design decision. Older seeds predate visual selection.
  const replay = fromStage !== 'design';
  const seedSelection = replay && existsSync(join(repoDir, paths.visualSelection))
    ? await readJSON(repoDir, paths.visualSelection) : undefined;
  if (replay && !seedSelection) throw new Error('Replay requires an approved visual selection from the design stage.');
  if (replay) run.protocolVersion = Math.max(32, Math.min(CURRENT_PROTOCOL_VERSION, seedSelection.protocolVersion ?? 0));
  const category = benchmarkCase?.category?.split('-')[0];
  if (run.protocolVersion >= 34 && ['toc', 'tob'].includes(category)) run.market = category;
  // A pre-v31 prototype replay must not invent triggers missing from its locked screen catalogue.
  if (fromStage === 'prototype' && (seedSelection.protocolVersion ?? 0) < 31) run.legacyMotionReplay = true;
  const timings = {};
  const modelCalls = [];
  const summaries = {};
  const concepts = [];
  const plan = {
    version: 1,
    id: runSlug,
    caseId: resolvedCaseId,
    category: benchmarkCase?.category ?? 'custom',
    label: safeLabel,
    pipelineCommit,
    protocolVersion: run.protocolVersion,
    ...(run.legacyMotionReplay && { legacyMotionReplay: true }),
    workflow: run.workflow,
    conceptMode: stages.includes('design') || (run.protocolVersion < 34 && stages.includes('prototype')) ? conceptMode() : 'off',
    ...(run.market && { market: run.market }),
    imageConcurrency: imageConcurrency(),
    serviceTier: codexServiceTier(),
    concepts,
    stages,
    seededFrom: seedDir ? resolve(seedDir) : null,
    seedCommit,
    seedTree: runGit(repoDir, ['rev-parse', 'HEAD^{tree}']),
    model,
    effort,
    stageEfforts: efforts,
    selfReview: stages.includes('prototype') ? selfReview : null,
    repoDir: relative(outputRoot, repoDir),
  };
  const startedAll = Date.now();
  async function executeAndCheckpoint(stage) {
    onLog(`[${resolvedCaseId}/${safeLabel}] -> stage ${stage} (${model} / ${efforts[stage]})`);
    const result = await executeStage({
      stage,
      cwd: repoDir,
      run,
      model: { model, effort: efforts[stage] },
      evalFirstDraft: stage === 'prototype' && !selfReview,
      evalSelectionRunId: seedSelection?.runId,
      evalQuickstart: benchmarkCase?.quickstartCommands,
      async onDesignStudy({ source, sha256, width, height }) {
        const file = join(runDir, 'direction.png');
        await writeFile(file, await readFile(source), { flag: 'wx' });
        plan.directionStudy = { path: relative(outputRoot, file), sha256, width, height };
      },
      async onConceptImage({ source, path, ...ref }) {
        // Keep the study and its prompt even if authoring or Chromium fails later.
        const copy = join(runDir, 'concepts', basename(path));
        await mkdir(dirname(copy), { recursive: true });
        await writeFile(copy, await readFile(source), { flag: 'wx' });
        concepts.push({ ...ref, path: relative(outputRoot, copy), checkpointPath: path });
        await writeFile(join(runDir, 'concepts', 'index.json'), JSON.stringify(concepts, null, 2) + '\n');
      },
      onModelTiming: timing => modelCalls.push({ stage, ...timing }),
      ...(cli && { cli }),
      onEvent: (event) => {
        if (event?.message) onLog(`  [${resolvedCaseId}/${stage}] ${event.message}`);
      },
    });
    if (result.webTasks) run.webTasks = result.webTasks;
    if (stage === 'prototype' && concepts.length) {
      for (const ref of concepts) {
        const match = result.concepts?.find(item => item.number === ref.number && item.sha256 === ref.sha256);
        if (!match?.decision) throw new Error('Missing prototype decision for reference ' + ref.number);
        ref.decision = match.decision;
      }
      await writeFile(join(runDir, 'concepts', 'index.json'), JSON.stringify(concepts, null, 2) + '\n');
    }
    const required = [...result.artifacts.map(({ path }) => path), ...(result.checkpointPaths ?? [])];
    await checkpointStage(repoDir, stage, required);
    runGit(repoDir, ['tag', '-f', `eval-after-${stage}`]);
    return result.summary;
  }
  for (const stage of stages) {
    const stageStart = Date.now();
    try {
      summaries[stage] = await executeAndCheckpoint(stage);
    } catch (error) {
      const failure = {
        ...plan, createdAt: new Date().toISOString(), failedStage: stage,
        completedStages: Object.keys(timings), timings, modelCalls, summaries,
        failedStageSeconds: (Date.now() - stageStart) / 1000,
        totalSeconds: (Date.now() - startedAll) / 1000,
        error: safeDiagnostic(error.message ?? error).slice(0, 3000),
      };
      const file = join(runDir, 'eval-failure.json');
      try {
        await writeFile(file, JSON.stringify(failure, null, 2) + '\n');
        onLog(`[${resolvedCaseId}/${safeLabel}] Failure report: ${file}`);
      } catch (writeError) {
        onLog(`Could not save failure report: ${safeDiagnostic(writeError.message)}`);
      }
      throw error;
    }
    timings[stage] = Math.round((Date.now() - stageStart) / 100) / 10;
    onLog(`[${resolvedCaseId}/${safeLabel}] <- stage ${stage} done in ${timings[stage]}s`);
  }
  const totalSeconds = Math.round((Date.now() - startedAll) / 100) / 10;

  const tokens = await readJSON(repoDir, paths.tokens).catch(() => null);
  const protoIndex = stages.includes('prototype') ? await readJSON(repoDir, paths.prototypeIndex) : null;
  const readability = protoIndex ? await readJSON(repoDir, `${paths.prototype}/readability.json`) : null;

  const diagnostics = readability?.diagnostics ?? [];
  const totalErrors = diagnostics.reduce((sum, item) => sum + (item.errors ?? 0), 0);
  const totalWarnings = diagnostics.reduce((sum, item) => sum + (item.warnings ?? item.findings?.filter(finding => finding.severity === 'warning').length ?? 0), 0);

  const screenshots = {};
  const pageScreenshots = {};
  for (const img of protoIndex?.images ?? []) {
    const key = `${img.viewport}-${img.locale ?? 'zh'}`;
    (pageScreenshots[img.pageId] ??= {})[key] = relative(outputRoot, join(repoDir, img.path));
    if (!screenshots[key]) screenshots[key] = relative(outputRoot, join(repoDir, img.path));
  }
  const visuals = (protoIndex?.visualAssets ?? []).map((asset) => ({
    id: asset.id,
    label: asset.label,
    path: relative(outputRoot, join(repoDir, asset.path)),
  }));
  const logoPath = protoIndex?.logo?.path ? relative(outputRoot, join(repoDir, protoIndex.logo.path)) : null;
  const visualMedium = tokens?.meta?.visualMedium ?? null;
  const visualMediumAligned = usesModelVisuals(run) || visualMedium !== 'product-ui-stage' || visuals.length === 0;
  const motionAudit = protoIndex ? summarizeMotion(diagnostics, protoIndex.images) : null;

  const content = await readLandingContent(repoDir, run);
  const manifest = {
    ...plan,
    ...(content && { landingContent: { sectionIds: content.ids, path: relative(outputRoot, join(repoDir, paths.landingContent)) } }),
    landingConceptsEnabled: Boolean(plan.directionStudy) || concepts.length > 0,
    createdAt: new Date().toISOString(),
    timings,
    modelCalls,
    totalSeconds,
    style: tokens?.meta ?? null,
    visualMedium,
    visualMediumAligned,
    motion: {
      styleId: tokens?.meta?.motionStyleId ?? null,
      patterns: tokens?.motion?.patterns ?? [],
      duration: tokens?.motion?.duration ?? null,
      audit: motionAudit,
      choreography: diagnostics.filter(d => d.choreography).map(({ path, choreography }) => ({ path, choreography })),
    },
    readability: {
      views: diagnostics.length,
      errors: totalErrors,
      warnings: totalWarnings,
    },
    logoPath,
    visuals,
    screenshots, pageScreenshots,
    summaries,
  };
  await writeFile(join(runDir, 'eval-result.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

export async function buildComparisonGallery(outputRoot) {
  await mkdir(outputRoot, { recursive: true });
  const entries = await readdir(outputRoot, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(outputRoot, entry.name, 'eval-result.json');
    const info = await stat(manifestPath).catch(() => null);
    if (!info?.isFile()) continue;
    try {
      results.push(JSON.parse(await readFile(manifestPath, 'utf8')));
    } catch {
      // Skip malformed manifest.
    }
  }
  results.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));

  const payload = JSON.stringify(results).replace(/<\/script/gi, '<\\/script');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AppFoundry Web UI &amp; Landing Eval Gallery</title>
  <style>
    :root { color-scheme: dark; --bg: #0c0f12; --surface: #14191e; --surface2: #1c232a; --ink: #f4f2ed; --muted: #a5b0ba; --border: #28323c; --accent: #e86d38; --ok: #6fe3ad; --err: #ff8a8e; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.55 system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); }
    header { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; background: rgba(12, 15, 18, 0.9); backdrop-filter: blur(10px); border-bottom: 1px solid var(--border); }
    h1 { margin: 0; font-size: 16px; letter-spacing: -0.02em; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    select, button { font: inherit; background: var(--surface2); color: var(--ink); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; cursor: pointer; }
    button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
    main { padding: 20px; display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 18px; align-items: start; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
    .card-head { padding: 14px 16px; border-bottom: 1px solid var(--border); display: grid; gap: 6px; }
    .card-title-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .card-title { font-weight: 700; font-size: 15px; }
    .badge { font: 600 12px/1 ui-monospace, monospace; padding: 4px 8px; border-radius: 999px; background: var(--surface2); color: var(--muted); }
    .badge.ok { color: var(--ok); }
    .badge.err { color: var(--err); }
    .meta { display: flex; flex-wrap: wrap; gap: 8px 14px; font: 12px/1.4 ui-monospace, monospace; color: var(--muted); }
    .shot-wrap { background: #07090b; max-height: 760px; overflow-y: auto; border-bottom: 1px solid var(--border); }
    .shot-wrap img { display: block; width: 100%; height: auto; }
    .visuals-strip { display: flex; gap: 8px; padding: 10px 14px; overflow-x: auto; background: var(--bg); }
    .visual-thumb { flex: none; width: 112px; font-size: 11px; color: var(--muted); }
    .visual-thumb img { width: 112px; height: 63px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border); display: block; margin-bottom: 4px; }
    .empty { padding: 48px 20px; text-align: center; color: var(--muted); grid-column: 1 / -1; }
  </style>
</head>
<body>
  <header>
    <h1>AppFoundry Web UI &amp; Landing Pipeline · Side-by-Side Eval Gallery</h1>
    <div class="controls">
      <select id="case-filter" aria-label="Filter case"><option value="all">All cases</option></select>
      <div id="view-tabs" role="group" aria-label="Viewport and locale"></div>
    </div>
  </header>
  <main id="grid"></main>
  <script>
    const RUNS = ${payload};
    const VIEWS = [
      ['desktop-zh', 'Desktop ZH (1440)'],
      ['desktop-en', 'Desktop EN (1440)'],
      ['narrow-zh', 'Mobile ZH (390)'],
      ['narrow-en', 'Mobile EN (390)'],
      ['tablet-zh', 'Tablet ZH (768)'],
      ['tablet-en', 'Tablet EN (768)'],
    ];
    let activeCase = 'all';
    let activeView = 'desktop-zh';

    const caseFilter = document.getElementById('case-filter');
    for (const id of [...new Set(RUNS.map(r => r.caseId))]) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      caseFilter.append(opt);
    }
    caseFilter.addEventListener('change', () => { activeCase = caseFilter.value; render(); });

    const tabs = document.getElementById('view-tabs');
    function renderTabs() {
      tabs.replaceChildren();
      for (const [key, label] of VIEWS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.setAttribute('aria-pressed', String(key === activeView));
        btn.addEventListener('click', () => { activeView = key; renderTabs(); render(); });
        tabs.append(btn);
      }
    }

    function render() {
      const grid = document.getElementById('grid');
      grid.replaceChildren();
      const visible = RUNS.filter(r => activeCase === 'all' || r.caseId === activeCase);
      if (!visible.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No evaluation runs found yet. Run: npm run eval:landing -- --label baseline';
        grid.append(empty);
        return;
      }
      for (const run of visible) {
        const card = document.createElement('article');
        card.className = 'card';

        const head = document.createElement('div');
        head.className = 'card-head';
        const row = document.createElement('div');
        row.className = 'card-title-row';
        const title = document.createElement('div');
        title.className = 'card-title';
        title.textContent = run.label + ' · ' + run.caseId;
        const badge = document.createElement('span');
        const errs = (run.readability?.errors ?? 0) + (run.motion?.audit?.errors ?? 0);
        const mediumBad = run.visualMediumAligned === false;
        badge.className = 'badge ' + (errs === 0 && !mediumBad ? 'ok' : 'err');
        badge.textContent = (errs === 0 && !mediumBad ? '0 errors · ' : errs + ' errors' + (mediumBad ? ' · medium mismatch' : '') + ' · ') + run.totalSeconds + 's';
        if (!run.stages?.includes('prototype') || !run.motion?.audit || !run.readability?.views) {
          badge.className = 'badge';
          badge.textContent = 'Visual audit incomplete · ' + run.totalSeconds + 's';
        }
        row.append(title, badge);

        const meta = document.createElement('div');
        meta.className = 'meta';
        const styleText = run.style ? [run.style.styleId, run.style.motionStyleId, ...(run.style.referenceIds ?? []), run.style.theme]
          .filter(Boolean).join(' / ') || 'custom' : 'no-tokens';
        const mediumText = 'medium:' + (run.visualMedium || 'auto');
        const motionText = run.motion?.audit
          ? 'motion:' + run.motion.audit.errors + 'e/' + run.motion.audit.warnings + 'w'
          : 'motion:n/a';
        const pieces = [
          'commit:' + run.pipelineCommit,
          'stages:' + (run.stages || []).join('→'),
          run.model + ' · ' + (run.stageEfforts ? Object.entries(run.stageEfforts).map(([s,e]) => s + '=' + e).join(', ') : run.effort),
          ...(run.stages?.includes('prototype') ? [run.selfReview === false ? 'First draft' :
            run.protocolVersion >= 34 ? 'Independently reviewed' : 'Self-reviewed'] : []),
          styleText,
          mediumText,
          'Relaxed',
          '构图参考 ' + ((run.concepts?.length ?? 0) + Number(Boolean(run.directionStudy))) + ' 张',
          'visuals:' + (run.visuals?.length ?? 0),
          motionText,
          ...(run.motion?.choreography?.length ? ['实测动效 ' + run.motion.choreography.reduce((sum, d) => sum + d.choreography.length, 0) + ' 次'] : []),
        ];
        for (const text of pieces) {
          const span = document.createElement('span');
          span.textContent = text;
          meta.append(span);
        }
        head.append(row, meta);
        card.append(head);

        const shotWrap = document.createElement('div');
        shotWrap.className = 'shot-wrap';
        const captures = Object.entries(run.pageScreenshots || { [run.caseId]: run.screenshots || {} }).filter(([, views]) => views[activeView]);
        for (const [page, views] of captures) {
          const src = views[activeView];
          const img = document.createElement('img');
          img.src = src;
          img.alt = run.label + ' ' + page + ' ' + activeView;
          shotWrap.append(img);
        }
        if (!captures.length) {
          const miss = document.createElement('div');
          miss.className = 'empty';
          miss.textContent = 'No capture for ' + activeView;
          shotWrap.append(miss);
        }
        card.append(shotWrap);

        if (run.concepts?.length) {
          for (const ref of run.concepts) {
            const details = document.createElement('details');
            details.style.padding = '10px 14px';
            const title = document.createElement('summary');
            title.textContent = '构图参考 ' + ref.number + ' · ' + ref.label;
            const img = document.createElement('img');
            img.src = ref.path;
            img.alt = ref.label;
            img.style.maxWidth = '100%';
            const note = document.createElement('p');
            note.textContent = ref.decision;
            const prompt = document.createElement('p');
            prompt.style.whiteSpace = 'pre-wrap';
            prompt.textContent = ref.prompt;
            details.append(title, img, note, prompt);
            card.append(details);
          }
        }
        if (run.visuals?.length || run.logoPath) {
          const strip = document.createElement('div');
          strip.className = 'visuals-strip';
          const items = [
            ...(run.logoPath ? [{ label: 'brand/logo', path: run.logoPath }] : []),
            ...(run.visuals || []),
          ];
          for (const item of items) {
            const thumb = document.createElement('div');
            thumb.className = 'visual-thumb';
            const img = document.createElement('img');
            img.src = item.path;
            img.alt = item.label;
            const cap = document.createElement('div');
            cap.textContent = item.label;
            thumb.append(img, cap);
            strip.append(thumb);
          }
          card.append(strip);
        }
        grid.append(card);
      }
    }
    renderTabs();
    render();
  </script>
</body>
</html>
`;
  const galleryPath = join(outputRoot, 'compare.html');
  await writeFile(galleryPath, html);
  return { galleryPath, count: results.length };
}
