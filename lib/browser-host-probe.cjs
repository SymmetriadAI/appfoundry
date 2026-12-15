const { execFileSync } = require('node:child_process');
class BrowserHostError extends Error {}

function assertBrowserHost() {
  if (process.platform !== 'darwin') return;
  const guidance = '请在可访问桌面的本机终端运行浏览器，或使用已配置的 Linux 验收环境。';
  if (process.env.CODEX_SANDBOX === 'seatbelt') {
    throw new BrowserHostError(`当前 macOS Codex 沙箱不支持本机浏览器启动。${guidance}`);
  }

  // Child tools may have a filtered environment. Query LaunchServices without opening an app.
  // A logged-in worker can have registered applications without a foreground application.
  for (const query of ['front', 'list']) {
    try {
      const stdout = execFileSync('/usr/bin/lsappinfo', [query], {
        encoding: 'utf8', timeout: 2000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (/\bASN:0x[0-9a-f]+-0x[0-9a-f]+:/i.test(stdout)) return;
    } catch {
      // Try the session list if the foreground application could not be queried.
    }
  }
  throw new BrowserHostError(`当前 macOS 进程无法确认桌面会话可用。${guidance}`);
}

module.exports = { assertBrowserHost, BrowserHostError };

if (require.main === module) assertBrowserHost();
