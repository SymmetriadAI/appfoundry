import { beginTurn, turnUsage } from './codex-session.mjs';
import { prepareLibrarySkill } from './design-library-skill.mjs';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { DEFAULT_MODEL, MODEL_EFFORTS, MODEL_ID } from './catalog.mjs';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

export const stageResponseSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, text: { type: 'string' } },
        required: ['id', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'questions'],
  additionalProperties: false,
};

const allowedEnvironment = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM',
  'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'WINDIR', 'PATHEXT',
  'CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY',
  'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'JAVA_HOME', 'DEVELOPER_DIR',
  'PLAYWRIGHT_BROWSERS_PATH',
]);

export function configuredTimeout(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 2_147_483_647) {
    throw new Error(`${name} must be a positive timeout in milliseconds (at least 1000).`);
  }
  return value;
}

export function processEnvironment(excluded = []) {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => allowedEnvironment.has(key) && !excluded.includes(key)));
}

export function safeDiagnostic(value) {
  let message = String(value ?? '');
  for (const [key, secret] of Object.entries(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL/i.test(key) && secret?.length >= 8) {
      message = message.replaceAll(secret, '[redacted]');
    }
  }
  return message.replace(/sk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, '[redacted]')
    .replace(/sb_secret_[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/Bearer [A-Za-z0-9._~-]{16,}/gi, 'Bearer [redacted]');
}

export function runProcess(command, args, {
  cwd, env, input, signal, timeout, onLine, maxOutput = 24_000,
}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32';
    const child = spawn(command, args, { cwd, env, detached, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let stopReason;
    let killTimer;
    const stop = (reason) => {
      stopReason ??= reason;
      if (killTimer) return;
      terminate('SIGTERM');
      killTimer = setTimeout(() => terminate('SIGKILL'), 3_000);
      killTimer.unref();
    };
    function terminate(sig) {
      try {
        if (detached && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch (error) {
        if (error.code !== 'ESRCH') child.kill(sig);
      }
    }
    const cancel = () => stop(signal.reason ?? new Error('Cancelled.'));
    const timer = setTimeout(() => stop(new Error(`${command} exceeded ${Math.round(timeout / 1000)} seconds.`)), timeout);
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdout.on('data', (data) => { stdout = (stdout + data).slice(-maxOutput); });
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-maxOutput); });
    if (onLine) createInterface({ input: child.stdout }).on('line', onLine);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('error', (error) => { cleanup(); reject(error); });
    child.once('close', (code, exitSignal) => {
      cleanup();
      if (stopReason) {
        if (detached) terminate('SIGKILL');
        reject(stopReason);
      }
      else resolve({ code, exitSignal, stdout: safeDiagnostic(stdout), stderr: safeDiagnostic(stderr) });
    });
  });
}

export async function codexBinary(explicit, env = process.env) {
  if (explicit || env.CODEX_BIN) return explicit || env.CODEX_BIN;
  // The desktop runtime and its model catalog update together. PATH may still point to an older CLI.
  const desktop = env.CODEX_APP_RUNTIME_CLI_PATH;
  const candidates = (env.PATH ?? '').split(delimiter).filter(Boolean).map(directory => join(directory, 'codex'));
  if (desktop && isAbsolute(desktop)) candidates.unshift(desktop);
  if (process.platform === 'darwin') candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  for (const binary of new Set(candidates)) {
    if (!(await stat(binary).catch(() => null))?.isFile()) continue;
    if (await access(binary, constants.X_OK).then(() => true, () => false)) return binary;
  }
  return 'codex';
}

export const CODEX_EFFORTS = MODEL_EFFORTS;

// Only the worker operator can opt into extra quota consumption. Never read
// the tier from a run, the generated project, or the user's global CLI config.
export function codexServiceTier() {
  const tier = process.env.APPFOUNDRY_CODEX_SERVICE_TIER || 'default';
  if (!['default', 'priority'].includes(tier)) {
    throw new Error('APPFOUNDRY_CODEX_SERVICE_TIER must be default or priority.');
  }
  return tier;
}

class MissingThread extends Error {}

export async function invokeCodex(options) {
  let started = false;
  const onThreadStarted = id => {
    started = true;
    options.onThreadStarted?.(id);
  };
  for (let retry = 0; ; retry++) {
    try { return await invokeOnce({ ...options, onThreadStarted }); }
    catch (error) {
      if (!started && error instanceof MissingThread) {
        options.signal?.throwIfAborted();
        await options.onEvent?.({ type: 'model-retry', message: '本阶段会话已失效，正在使用完整输入重新生成。' });
        return invokeOnce({ ...options, session: undefined });
      }
      if (!options.retryRouting || started || retry >= 2 ||
          !/^Codex CLI failed \(1\)\. workspace routing discovery (?:timed out|failed)\s*$/.test(error.message)) throw error;
      options.signal?.throwIfAborted();
      await options.onEvent?.({ type: 'model-retry', message: '模型启动时连接失败，正在重新连接。' });
    }
  }
}

async function invokeOnce({
  cwd, model, prompt, images = [], signal, onEvent, cli, sandbox = 'workspace-write',
  responseSchema = stageResponseSchema, parseResponse = parseStageResponse,
  session, followUp, run, imageGeneration = false, onThreadStarted, onModelUsage, stage, designLibrary, pass, textOnly = false,
}) {
  const selectedModel = model?.model ?? DEFAULT_MODEL.model;
  const effort = model?.effort ?? DEFAULT_MODEL.effort;
  const tier = codexServiceTier();
  if (!MODEL_ID.test(selectedModel)) throw new Error('Invalid Codex model ID.');
  if (!CODEX_EFFORTS.includes(effort)) {
    throw new Error('Invalid Codex reasoning effort.');
  }
  let turn;
  const scratch = await mkdtemp(join(tmpdir(), 'appfoundry-codex-'));
  try {
    if (designLibrary) {
      const library = await prepareLibrarySkill(scratch, designLibrary);
      // The query helper has a random path. Keep it after the stable instructions.
      if (followUp) followUp += '\nUse this updated library command if needed.\n' + library;
      const split = prompt.indexOf('\nRequest data:\n');
      const at = split < 0 ? prompt.length : split;
      prompt = prompt.slice(0, at) + '\n\n' + library + '\n' + prompt.slice(at);
    }
    const full = process.env.APPFOUNDRY_CODEX_CONTEXT === 'full';
    if (textOnly && (sandbox !== 'read-only' || images.length || imageGeneration || designLibrary)) {
      throw new Error('Text-only requests require read-only inline input.');
    }
    const schema = join(scratch, 'schema.json');
    const output = join(scratch, 'response.json');
    await writeFile(schema, JSON.stringify(responseSchema), { mode: 0o600 });
    const network = sandbox === 'workspace-write' && process.env.APPFOUNDRY_CODEX_NETWORK === '1' &&
      ['frontend', 'backend', 'integration', 'debug'].includes(stage);
    if (network && !process.env.APPFOUNDRY_TOKEN) {
      throw new Error('联网实现阶段需要受控工作器和 APPFOUNDRY_TOKEN。');
    }
    const command = await codexBinary(cli);
    if (session) {
      turn = await beginTurn(session, {
        cwd, stage, runId: run?.id, attempt: run?.stages?.[stage]?.attempt, checkpoint: run?.checkpoint,
        selectedModel, effort, tier, responseSchema, designLibrary, sandbox, network, imageGeneration, textOnly, full, command,
        home: process.env.CODEX_HOME ?? process.env.HOME,
      }, images, followUp);
    }
    const previous = turn?.previous;
    const input = previous ? followUp : prompt;
    const args = [
      'exec', '--ignore-user-config', '--color', 'never', '--cd', cwd,
      '--model', selectedModel, '--json',
      '-c', 'approval_policy="never"', '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
      ...(tier === 'priority' ? ['-c', 'service_tier="priority"'] : []),
      '-c', 'shell_environment_policy.inherit="all"',
      '-c', 'shell_environment_policy.ignore_default_excludes=false',
      '-c', 'shell_environment_policy.exclude=["OPENAI_*","CODEX_*","APPFOUNDRY_*","SUPABASE_*","VERCEL_*"]',
      ...(network ? [
        '--enable', 'network_proxy', '-c', 'default_permissions="appfoundry_packages"',
        '-c', 'permissions.appfoundry_packages.extends=":workspace"',
        '-c', 'permissions.appfoundry_packages.network.enabled=true',
        '-c', 'permissions.appfoundry_packages.network.allow_local_binding=false',
        '-c', 'permissions.appfoundry_packages.network.allow_upstream_proxy=false',
        '-c', 'permissions.appfoundry_packages.network.domains={"registry.npmjs.org"="allow","registry.yarnpkg.com"="allow"}',
      ] : ['--sandbox', sandbox, '-c', 'sandbox_workspace_write.network_access=false']),
    ];
    // Local stage guides are provided by the worker. Global connector and skill
    // catalogs otherwise accompany even a one-word structured request.
    const glance = pass === 'visual-glance';
    if (glance) {
      if (turn || sandbox !== 'read-only' || images.length !== 1 || imageGeneration || designLibrary) {
        throw new Error('First impressions require one isolated image.');
      }
      args.push('--skip-git-repo-check');
    }
    if (!full || glance) {
      args.push('-c', 'skills.include_instructions=false', '--disable', 'apps', '--disable', 'plugins');
      if (!imageGeneration) args.push('-c', 'features.image_generation=false');
      if (textOnly || glance) args.push('--disable', 'shell_tool');
    }
    if (imageGeneration) args.push('--enable', 'image_generation');
    if (!turn) args.push('--ephemeral');
    else args.push('-c', 'history.persistence="none"');
    if (previous) args.push('resume', previous.id);
    else for (const image of images) args.push('--image', image);
    args.push('--output-schema', schema, '--output-last-message', output, '-');

    const guard = new AbortController();
    let threadId, totals, failure;
    let lastProgress = 0;
    const emit = (type, message) => {
      if (onEvent) void Promise.resolve(onEvent({ type, message })).catch(() => {});
    };
    emit('codex', `${selectedModel} / ${effort}${tier === 'priority' ? ' / Fast' : ''}`);
    const result = await runProcess(command, args, {
      cwd,
      env: processEnvironment(),
      input,
      signal: signal ? AbortSignal.any([guard.signal, signal]) : guard.signal,
      timeout: configuredTimeout('APPFOUNDRY_CODEX_TIMEOUT_MS', 45 * 60_000),
      onLine(line) {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'turn.completed' && event.usage) {
          const usage = turnUsage(event.usage, totals ?? previous?.usage);
          totals = event.usage;
          onModelUsage?.({ ...usage, pass, session: previous ? 'resumed' : turn ? 'new' : 'ephemeral',
            promptBytes: Buffer.byteLength(input), fullPromptBytes: Buffer.byteLength(prompt) });
        }
        if (event.type === 'item.completed' && event.item?.type === 'image_generation') onModelUsage?.({ images: 1 });
        if (event.type === 'thread.started') {
          threadId = event.thread_id;
          if (previous && threadId !== previous.id) guard.abort(new Error('Unexpected Codex thread on resume.'));
          onThreadStarted?.(threadId);
        }
        if (event.type === 'error' || event.type === 'turn.failed') {
          failure = safeDiagnostic(event.error?.message ?? event.message ?? '').slice(0, 800);
        }
        const kind = event.item?.type;
        if (Date.now() - lastProgress < 6_000 || event.type !== 'item.started') return;
        if (kind === 'command_execution' || kind === 'file_change' || kind === 'mcp_tool_call') {
          lastProgress = Date.now();
          emit('codex', kind === 'file_change' ? 'Codex 正在更新阶段文件' : 'Codex 正在运行阶段工具');
        }
      },
    });
    guard.signal.throwIfAborted();
    if (result.code !== 0) {
      const detail = failure || result.stderr.trim().slice(-800);
      if (previous && !threadId && !totals && /(?:session|thread|rollout).*not found|no (?:saved )?(?:session|thread|rollout) found/i.test(detail)) {
        throw new MissingThread();
      }
      throw new Error(`Codex CLI failed (${result.code ?? result.exitSignal}).${detail ? ` ${detail}` : ''}`);
    }
    const response = JSON.parse(await readFile(output, 'utf8'));
    if (previous && threadId !== previous.id) throw new Error('Missing Codex resume confirmation.');
    const parsed = await parseResponse(response);
    turn?.commit(threadId, totals);
    return parsed;
  } finally {
    turn?.release();
    await rm(scratch, { recursive: true, force: true });
  }
}

export function parseStageResponse(response) {
  if (typeof response?.summary !== 'string' || !response.summary.trim() || !Array.isArray(response.questions)) {
    throw new Error('Codex returned an invalid stage response.');
  }
  return { summary: safeDiagnostic(response.summary).trim().slice(0, 3_000), questions: response.questions };
}
