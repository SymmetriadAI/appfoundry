import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from './codex.mjs';

const STARTUP_TIMEOUT = 20_000;
const CLEANUP_TIMEOUT = 10_000;
const WORKTREE = '/appfoundry/worktree';
const MISSING_TOOL = 'APPFOUNDRY_DOCKER_TOOL_MISSING:';
const START_COMMAND = `mkdir -p "$HOME" || exit 125
if ! command -v "$1" >/dev/null; then
  printf '%s %s\\n' '${MISSING_TOOL}' "$1" >&2
  exit 127
fi
exec "$@"`;

export class CheckInfrastructureError extends Error {}

function failure(message, result) {
  const detail = result?.stderr.trim().slice(-1400);
  return new CheckInfrastructureError(detail ? `${message} ${detail}` : message);
}

function csv(value) {
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

async function createDockerRunner(root, run, env, signal) {
  if (run.platforms.includes('mobile')) {
    throw new CheckInfrastructureError('Docker 验证暂不连接原生设备。请在配置好原生模拟器或设备的工作器上使用 APPFOUNDRY_CHECK_RUNNER=host。');
  }

  const image = process.env.APPFOUNDRY_CHECK_DOCKER_IMAGE || 'mcr.microsoft.com/playwright:v1.65.2-noble';
  const network = process.env.APPFOUNDRY_CHECK_DOCKER_NETWORK || 'bridge';
  if (!image || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$/.test(image)) {
    throw new CheckInfrastructureError('请通过 APPFOUNDRY_CHECK_DOCKER_IMAGE 配置已安装的 Docker 验证镜像。');
  }
  if (!['none', 'bridge'].includes(network)) {
    throw new CheckInfrastructureError('APPFOUNDRY_CHECK_DOCKER_NETWORK 只能设为 none 或 bridge。');
  }
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (!uid || gid === undefined) {
    throw new CheckInfrastructureError('Docker 验证需要以非 root 用户运行的 macOS 或 Linux 工作器。');
  }

  const dockerEnv = Object.fromEntries(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE']
    .filter(name => env[name] !== undefined).map(name => [name, env[name]]));
  const contextEnv = { ...dockerEnv };
  for (const name of ['DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST']) {
    if (process.env[name]) contextEnv[name] = process.env[name];
  }

  let host;
  try {
    const result = await runProcess('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
      cwd: root, env: contextEnv, signal, timeout: STARTUP_TIMEOUT,
    });
    if (result.code !== 0) throw failure('无法读取工作器的 Docker context。', result);
    host = result.stdout.trim();
  } catch (error) {
    if (signal?.aborted || error instanceof CheckInfrastructureError) throw error;
    throw new CheckInfrastructureError(`无法运行 Docker CLI。请安装 Docker 并检查工作器的 PATH。 ${error.message}`);
  }

  if (!/^unix:\/\/\/[^\r\n\0]+$/.test(host)) {
    throw new CheckInfrastructureError('Docker 验证需要工作器上的本地 Unix socket context。');
  }

  const config = await mkdtemp(join(tmpdir(), 'appfoundry-docker-'));
  const docker = (args, timeout, commandSignal) => runProcess('docker', ['--config', config, '--host', host, ...args], {
    cwd: root, env: dockerEnv, signal: commandSignal, timeout,
  });
  let imageId;
  let commandHome;
  try {
    const result = await docker(['image', 'inspect', '--format', '{{.Id}}', '--', image], STARTUP_TIMEOUT, signal);
    imageId = result.stdout.trim();
    if (result.code !== 0 || !/^sha256:[a-f0-9]{64}$/.test(imageId)) {
      throw failure(`无法读取本地验证镜像 ${image}。请启动 Docker 并确认镜像已在当前 context 中安装。`, result);
    }
    commandHome = await mkdtemp(join(dirname(root), '.appfoundry-verifier-home-'));
  } catch (error) {
    await rm(config, { recursive: true, force: true });
    if (signal?.aborted || error instanceof CheckInfrastructureError) throw error;
    throw new CheckInfrastructureError(`无法连接本地 Docker 检查验证镜像。 ${error.message}`);
  }

  async function removeContainer(name) {
    const result = await docker(['container', 'rm', '--force', name], CLEANUP_TIMEOUT);
    if (result.code !== 0 && !/no such container/i.test(result.stderr)) {
      throw failure(`无法清理验证容器 ${name}。`, result);
    }
  }

  return {
    kind: 'docker',
    details: { image, imageId, network: 'none', installNetwork: network },
    async execute(command, args, { cwd, timeout, install = false, benchmark = false }) {
      signal?.throwIfAborted();
      const location = relative(root, await realpath(cwd));
      if (location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) {
        throw new CheckInfrastructureError('Docker 验证命令的工作目录必须在当前验证工作树内。');
      }
      const name = `appfoundry-check-${randomUUID()}`;
      const workdir = location ? `${WORKTREE}/${location.split(sep).join('/')}` : WORKTREE;
      const mount = `type=bind,${csv(`source=${root}`)},target=${WORKTREE}`;
      const invocation = [
        'run', '--rm', '--name', name, '--pull', 'never', '--network', install ? network : 'none',
        '--init', '--user', `${uid}:${gid}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true',
        '--pids-limit', '512', '--cpus', '4', '--memory', '4g', '--memory-swap', '4g',
        '--read-only', '--shm-size', '512m', '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=1g,mode=1777',
        ...(benchmark ? ['--mount', `type=bind,${csv('source=' + fileURLToPath(new URL('../node_modules/playwright-core', import.meta.url)))},target=/appfoundry/playwright-core,readonly`] : []),
        '--mount', mount, '--mount', `type=bind,${csv(`source=${commandHome}`)},target=/appfoundry/home`, '--workdir', workdir,
        '--env', 'HOME=/appfoundry/home', '--env', 'TMPDIR=/tmp', '--env', 'CI=1',
        '--env', 'NEXT_TELEMETRY_DISABLED=1', '--env', 'EXPO_NO_TELEMETRY=1',
        '--env', 'npm_config_userconfig=/dev/null',
        // A stalled tarball request must leave time for retries inside the
        // check's overall deadline. Keep the actual integrity checks enabled.
        ...(install && command === 'npm' && args[0] === 'ci' ? [
          '--env', 'npm_config_maxsockets=6', '--env', 'npm_config_fetch_timeout=30000',
          '--env', 'npm_config_fetch_retry_mintimeout=2000',
        ] : []),
        '--entrypoint', '/bin/sh', imageId, '-c', START_COMMAND, 'appfoundry-check', command, ...args,
      ];

      let result;
      try {
        result = await docker(invocation, timeout, signal);
      } catch (error) {
        try {
          await removeContainer(name);
        } catch (cleanup) {
          if (!signal?.aborted) throw new CheckInfrastructureError(`${error.message} ${cleanup.message}`);
        }
        throw error;
      }
      if (result.code === 125 || result.code === null) {
        await removeContainer(name);
        throw failure('Docker 未能启动或完成验证命令。', result);
      }
      if (result.code === 127 && result.stderr.includes(MISSING_TOOL)) {
        throw failure(`验证镜像缺少 ${command}。`, result);
      }
      return result;
    },
    async close() {
      await Promise.all([config, commandHome].map(path => rm(path, { recursive: true, force: true })));
    },
  };
}

// The factory belongs to the trusted local worker. Manifests and run inputs
// cannot request credentials or choose a service provider.
const serviceChecks = new Set(['web-e2e', 'web-task', 'visual-repair', 'native-e2e', 'backend', 'performance', 'scenario', 'application-mutation']);

async function closeServices(services) {
  try {
    await services.close();
  } catch {
    throw new CheckInfrastructureError('本机临时测试服务清理失败。');
  }
}

async function withServices(open, context, execute) {
  context.signal?.throwIfAborted();
  let services;
  try {
    services = await open(context);
    if (typeof services?.close !== 'function') throw new Error();
  } catch {
    context.signal?.throwIfAborted();
    throw new CheckInfrastructureError('本机临时测试服务启动失败。请检查服务提供程序的本地日志。');
  }
  try {
    if (!services.env || typeof services.env !== 'object' || Array.isArray(services.env) ||
        Object.values(services.env).some(value => typeof value !== 'string')) {
      throw new CheckInfrastructureError('本机临时测试服务需要提供字符串环境变量。');
    }
    const result = await execute(services.env);
    for (const [key, value] of Object.entries(services.env)) {
      if (!/KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL/i.test(key) || !value) continue;
      const secrets = [value];
      const password = URL.canParse(value) && new URL(value).password;
      if (password) secrets.push(password);
      for (const secret of secrets) {
        result.stdout = result.stdout.replaceAll(secret, '[redacted]');
        result.stderr = result.stderr.replaceAll(secret, '[redacted]');
      }
    }
    return result;
  } finally {
    await closeServices(services);
  }
}

export async function createCheckRunner({ cwd, run, env, signal, openHostServices }) {
  const kind = process.env.APPFOUNDRY_CHECK_RUNNER || 'docker';
  if (kind === 'host') {
    return {
      kind,
      execute: async (command, args, { cwd: directory, timeout, kind, id }) => {
        const execute = extra => runProcess(command, args, {
          cwd: directory, timeout, signal, env: extra ? { ...extra, ...env } : env,
        });
        if (!openHostServices || !serviceChecks.has(kind)) return execute();
        return withServices(openHostServices, { cwd, id, kind, signal }, execute);
      },
      close: async () => {},
    };
  }
  if (openHostServices) throw new CheckInfrastructureError('本机临时测试服务需要 APPFOUNDRY_CHECK_RUNNER=host。');
  if (kind === 'docker') return createDockerRunner(await realpath(cwd), run, env, signal);
  throw new CheckInfrastructureError('APPFOUNDRY_CHECK_RUNNER 只能设为 host 或 docker。');
}
