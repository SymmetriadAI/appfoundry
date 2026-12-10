import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export class BrowserHostError extends Error {}

export async function assertBrowserHost() {
  if (process.platform !== 'darwin') return;
  const guidance = '请在可访问桌面的本机终端运行浏览器，或使用已配置的 Linux 验收环境。';
  if (process.env.CODEX_SANDBOX === 'seatbelt') {
    throw new BrowserHostError(`当前 macOS Codex 沙箱不支持本机浏览器启动。${guidance}`);
  }

  // Child tools may have a filtered environment. Query LaunchServices without opening an app.
  // A logged-in worker can have registered applications without a foreground application.
  for (const query of ['front', 'list']) {
    try {
      const { stdout } = await exec('/usr/bin/lsappinfo', [query], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 });
      if (/\bASN:0x[0-9a-f]+-0x[0-9a-f]+:/i.test(stdout)) return;
    } catch {
      // Try the session list if the foreground application could not be queried.
    }
  }
  throw new BrowserHostError(`当前 macOS 进程无法确认桌面会话可用。${guidance}`);
}

export async function launchChromium(options) {
  await assertBrowserHost();
  const { chromium } = await import('playwright');
  return chromium.launch(options);
}
