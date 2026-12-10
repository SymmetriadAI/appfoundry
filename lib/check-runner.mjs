import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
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

  const image = process.env.APPFOUNDRY_CHECK_DOCKER_IMAGE;
  const network = process.env.APPFOUNDRY_CHECK_DOCKER_NETWORK || 'none';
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
    commandHome = await mkdtemp(join(root, '.appfoundry-verifier-home-'));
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
    details: { image, imageId, network },
    async execute(command, args, { cwd, timeout, landingCaptureDir }) {
      signal?.throwIfAborted();
      const location = relative(root, await realpath(cwd));
      if (location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) {
        throw new CheckInfrastructureError('Docker 验证命令的工作目录必须在当前验证工作树内。');
      }
      const name = `appfoundry-check-${randomUUID()}`;
      const workdir = location ? `${WORKTREE}/${location.split(sep).join('/')}` : WORKTREE;
      const mount = `type=bind,${csv(`source=${root}`)},target=${WORKTREE}`;
      const invocation = [
        'run', '--rm', '--name', name, '--pull', 'never', '--network', network,
        '--init', '--user', `${uid}:${gid}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true',
        '--read-only', '--shm-size', '512m', '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777',
        '--mount', mount, '--workdir', workdir,
        '--env', `HOME=${WORKTREE}/${basename(commandHome)}`, '--env', 'TMPDIR=/tmp', '--env', 'CI=1',
        '--env', 'NEXT_TELEMETRY_DISABLED=1', '--env', 'EXPO_NO_TELEMETRY=1',
        '--env', 'npm_config_userconfig=/dev/null',
        ...(landingCaptureDir ? ['--env', 'APPFOUNDRY_LANDING_CAPTURE_DIR=' + WORKTREE + '/' + relative(root, landingCaptureDir).split(sep).join('/')] : []),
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

export async function createCheckRunner({ cwd, run, env, signal }) {
  const kind = process.env.APPFOUNDRY_CHECK_RUNNER || 'host';
  if (kind === 'host') {
    return {
      kind,
      execute: async (command, args, { cwd, timeout, landingCaptureDir }) => runProcess(command, args, {
        cwd, timeout, signal, env: landingCaptureDir ? { ...env, APPFOUNDRY_LANDING_CAPTURE_DIR: landingCaptureDir } : env,
      }),
      close: async () => {},
    };
  }
  if (kind === 'docker') return createDockerRunner(await realpath(cwd), run, env, signal);
  throw new CheckInfrastructureError('APPFOUNDRY_CHECK_RUNNER 只能设为 host 或 docker。');
}
