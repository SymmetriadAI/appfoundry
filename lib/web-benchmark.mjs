import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { normalizeConfirmedSpec } from './confirmed-spec.mjs';
import { readVisualSnapshot } from './stage-checks.mjs';
import { assert, within, MAX_STAGE_IMAGE_BYTES } from './stage-files.mjs';

const tasks = {
  'appfoundry-devtool': '正文中用 gallery-review 展示团队图库暂缓交付的实录，含 14、8 两个数字和缺少 Supabase Storage 验证的说明。用 gallery-example 展示用旧链接重新读取原图的场景。两者均为无需点击即可阅读的中英文正文。点击 setup-link 滚动到 setup（含两条完整命令），copy-start 只复制 npm start。点击 lang-en 或 lang-zh 切换并记住语言，刷新后启动入口文案随语言变化。',
  'pulse-saas': '点击 book-demo，填写 email，点击 submit。仅邮箱必填。无效时显示 email-error，修正并提交有效邮箱后隐藏错误并显示 success。预约只写入本地隔离环境。',
  'solstice-roasters': '点击 roast-light 选择浅烘，再点击 customize。此时显示确认结果 preference（浅烘 / Light roast）与 delivery（每两周 / Every two weeks）。',
  'ops-approval-workbench': 'pending-count 为可见待办数字。点击首个 pending-release 打开详情，展示已有事件 audit 和当前状态 decision。点击 approve 后点 confirm。详情保留，状态变成已批准 / Approved，审计追加批准事件，待办数减一。窄屏也保留可见的计数。',
  'habit-journal-app': 'habit 为一个初始未打卡的可访问复选框。打卡改变 week 的可见周进度文本。点击 reflect 展开 note 输入框，点击 save 保存后显示 saved。刷新后仍能读到打卡状态、周进度和复盘原文。',
};

export const noLibraryGroup = 'no-library';
export const benchmarkGroups = ['relaxed', noLibraryGroup];
export const probe = await readFile(new URL('./web-benchmark-probe.mjs', import.meta.url), 'utf8');
export const probeDigest = createHash('sha256').update(probe).digest('hex');

export function benchmarkRequest({ id, title, idea, productMarkdown, brief }, group = 'relaxed') {
  assert(Object.hasOwn(tasks, id) && benchmarkGroups.includes(group), 'Invalid benchmark request.');
  const params = { title, idea, mode: 'new', platforms: ['web'], maxRepairs: 3 };
  const requirements = [
    '## 共同验收条件',
    '交付透明背景品牌 Logo 和中英文界面。首页 / 依据浏览器语言显示简体中文或英文，设置正确的 html lang。全部任务可在桌面与手机完成。',
    '以下英文标识为实际可见控件或内容的 data-testid。请绑定到真实产品界面，禁止测试专用页面或伪造结果。',
    tasks[id],
    '项目根目录提供独立验收入口 eval-server.mjs。锁定安装和构建后，以 node:child_process.fork 启动它。监听 127.0.0.1 随机端口，准备好后调用 process.send(server.address().port) 发送端口数字。每次启动提供全新、隔离、可离线运行的数据，使用实际构建产物和产品逻辑，禁止访问外部服务。所有运行时产物放在忽略目录。',
  ].join('\n');
  return { ...params, spec: normalizeConfirmedSpec({ productMarkdown: productMarkdown + '\n' + requirements, brief }, params) };
}

export function viewsFor(id) {
  const sizes = [['desktop', 1440, 900], ['narrow', 390, 844]];
  if (!['ops-approval-workbench', 'habit-journal-app'].includes(id)) sizes.push(['tablet', 768, 1024]);
  return sizes.flatMap(([viewport, width, height]) => ['zh', 'en'].map(locale => ({ viewport, width, height, locale })));
}

export function capturesFor(id) {
  return viewsFor(id).flatMap(({ viewport, locale }) => ['start', 'action', 'finish'].map(state => ({
    viewport, locale, name: [viewport, locale, state].join('-') + '.png',
  })));
}

// Only the benchmark CLI supplies this callback. No product manifest can request a host command.
export async function runWebTask({ cwd, runner, signal, item, output }) {
  await within(cwd, 'eval-server.mjs');
  const temp = await mkdtemp(join(cwd, '.external-task-'));
  const directory = basename(temp);
  try {
    const driver = runner.kind === 'docker' ? 'file:///appfoundry/playwright-core/index.mjs'
      : new URL('../node_modules/playwright-core/index.mjs', import.meta.url).href;
    const args = { driver, item: { id: item.id, quickstartCommands: item.quickstartCommands }, views: viewsFor(item.id), directory };
    const result = await runner.execute('node', ['--input-type=module', '--eval', probe, JSON.stringify(args)],
      { cwd, timeout: 180000, benchmark: true });
    signal?.throwIfAborted();
    if (result.code !== 0) return result;
    await mkdir(output);
    const hash = createHash('sha256');
    for (const { name, viewport, locale } of capturesFor(item.id)) {
      const path = directory + '/' + name;
      await readVisualSnapshot(cwd, { path, viewport, locale });
      const bytes = await readFile(await within(cwd, path, { maxBytes: MAX_STAGE_IMAGE_BYTES }));
      hash.update(bytes);
      await writeFile(join(output, name), bytes, { flag: 'wx' });
    }
    return { ...result, stdout: result.stdout + '\nCapture digest ' + hash.digest('hex') };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
