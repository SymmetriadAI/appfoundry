import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
      if (!stopReason) clearTimeout(killTimer);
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
      if (stopReason) reject(stopReason);
      else resolve({ code, exitSignal, stdout: safeDiagnostic(stdout), stderr: safeDiagnostic(stderr) });
    });
  });
}

export async function codexBinary(explicit) {
  if (explicit || process.env.CODEX_BIN) return explicit || process.env.CODEX_BIN;
  if (process.platform === 'darwin') {
    const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
    if (await access(bundled, constants.X_OK).then(() => true, () => false)) return bundled;
  }
  return 'codex';
}

export async function invokeCodex({
  cwd, model, prompt, images = [], signal, onEvent, cli, sandbox = 'workspace-write',
  responseSchema = stageResponseSchema, parseResponse = parseStageResponse,
  imageGeneration = false, onThreadStarted, skipGitCheck = false,
}) {
  const selectedModel = model?.model ?? 'gpt-6.2-sol';
  const effort = model?.effort ?? 'xhigh';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(selectedModel)) throw new Error('Invalid Codex model ID.');
  if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)) {
    throw new Error('Invalid Codex reasoning effort.');
  }
  const scratch = await mkdtemp(join(tmpdir(), 'appfoundry-codex-'));
  try {
    const schema = join(scratch, 'schema.json');
    const output = join(scratch, 'response.json');
    await writeFile(schema, JSON.stringify(responseSchema), { mode: 0o600 });
    const network = process.env.APPFOUNDRY_CODEX_NETWORK === '1';
    const args = [
      'exec', '--ignore-user-config', '--ephemeral', '--color', 'never', '--cd', cwd,
      '--model', selectedModel, '--sandbox', sandbox, '--json', '--output-schema', schema,
      '--output-last-message', output,
      '-c', 'approval_policy="never"', '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
      '-c', 'shell_environment_policy.inherit="all"',
      '-c', 'shell_environment_policy.ignore_default_excludes=false',
      '-c', 'shell_environment_policy.exclude=["OPENAI_*","CODEX_*","APPFOUNDRY_*","SUPABASE_*","VERCEL_*"]',
      '-c', `sandbox_workspace_write.network_access=${network}`,
    ];
    if (skipGitCheck) args.push('--skip-git-repo-check');
    if (imageGeneration) args.push('--enable', 'image_generation');
    for (const image of images) args.push('--image', image);
    args.push('-');

    const command = await codexBinary(cli);
    let failure;
    let lastProgress = 0;
    const emit = (type, message) => {
      if (onEvent) void Promise.resolve(onEvent({ type, message })).catch(() => {});
    };
    emit('codex', `${selectedModel} / ${effort}`);
    const result = await runProcess(command, args, {
      cwd,
      env: processEnvironment(),
      input: prompt,
      signal,
      timeout: configuredTimeout('APPFOUNDRY_CODEX_TIMEOUT_MS', 45 * 60_000),
      onLine(line) {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'thread.started') onThreadStarted?.(event.thread_id);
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
    if (result.code !== 0) {
      const detail = failure || result.stderr.trim().slice(-800);
      throw new Error(`Codex CLI failed (${result.code ?? result.exitSignal}).${detail ? ` ${detail}` : ''}`);
    }
    const response = JSON.parse(await readFile(output, 'utf8'));
    return await parseResponse(response);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function parseStageResponse(response) {
  if (typeof response?.summary !== 'string' || !response.summary.trim() || !Array.isArray(response.questions)) {
    throw new Error('Codex returned an invalid stage response.');
  }
  return { summary: safeDiagnostic(response.summary).trim().slice(0, 3_000), questions: response.questions };
}
