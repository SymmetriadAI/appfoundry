import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { safeDiagnostic } from './codex.mjs';
import { within } from './stage-files.mjs';

const exec = promisify(execFile);
const executionSignal = new AsyncLocalStorage();
export function withWorkspaceSignal(signal, execute) {
  return executionSignal.run(signal, execute);
}
const GIT_OPTIONS = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=AppFoundry', '-c',
  'user.email=appfoundry@localhost', '-c', 'commit.gpgSign=false',
];
const EXCLUDES = 'node_modules/\n.env\n.env.local\n.env.*.local\n.vercel/\n.expo/\n.next/\nplaywright-report/\ntest-results/\n';

async function git(cwd, ...args) {
  try {
    const { stdout } = await exec('git', [...GIT_OPTIONS, ...args], {
      cwd,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no',
      },
      signal: executionSignal.getStore(), timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    // Frozen manifests are hashed over the original bytes, including the LF.
    return args[0] === 'cat-file' ? stdout : stdout.trimEnd();
  } catch (error) {
    const detail = safeDiagnostic(error.stderr || error.stdout || error.message).trim().slice(-1400);
    throw new Error(`Git ${args[0]}: ${detail}`, { cause: error });
  }
}

export async function committedBlob(cwd, commit, path) {
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit)) {
    throw new Error('读取基线文件需要完整的 Git 提交 SHA。');
  }
  const entry = await git(cwd, 'ls-tree', '--full-tree', '-z', commit, '--', path);
  if (!entry) return undefined;
  const match = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t[^\0]+\0$/.exec(entry);
  if (!match) throw new Error(`基线文件必须是普通文件：${path}。`);
  return match[1];
}

export async function readCommittedFile(cwd, commit, path) {
  const hash = await committedBlob(cwd, commit, path);
  if (hash) return git(cwd, 'cat-file', 'blob', hash);
}

export function inside(root, filename) {
  const suffix = relative(root, filename);
  return suffix !== '' && suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function createWorkspace(home, importRoots, run) {
  const projects = join(home, 'projects');
  await mkdir(projects, { recursive: true, mode: 0o700 });
  const workspace = join(projects, run.id);
  if (!(await exists(workspace))) {
    const temporary = await mkdtemp(join(projects, 'init-'));
    try {
      if (run.mode === 'incremental') {
        const source = await realpath(run.repoPath);
        const roots = [projects, ...importRoots.split(delimiter).filter(Boolean)];
        const allowed = (await Promise.all(roots.map(root => realpath(root).catch(() => null))))
          .some(root => root && inside(root, source));
        if (!allowed) throw new Error('增量输入不在 APPFOUNDRY_IMPORT_ROOTS 允许的目录内。');
        if (await git(source, 'rev-parse', '--show-toplevel') !== source) {
          throw new Error('增量运行需要 Git 工作树的根目录。');
        }
        const commit = await git(source, 'rev-parse', '--verify', 'HEAD');
        if (run.expectedBaseCommit && commit !== run.expectedBaseCommit) {
          throw new Error(`增量仓库的 HEAD 已变化（当前为 ${commit}）。请按新基线确认规格后发起新的运行。`);
        }
        if (await git(source, 'status', '--porcelain')) {
          throw new Error('源仓库有未提交的更改。请先提交所需改动，再重试增量运行。');
        }
        const objectFormat = commit.length === 64 ? ['--object-format=sha256'] : [];
        await git(temporary, 'init', '-b', 'main', ...objectFormat);
        await git(temporary, 'fetch', '--no-tags', '--no-recurse-submodules', '--', source, commit);
        await git(temporary, 'reset', '--hard', 'FETCH_HEAD');
      } else {
        await git(temporary, 'init', '-b', 'main');
        await writeFile(join(temporary, '.gitignore'), EXCLUDES, { mode: 0o600 });
        await git(temporary, 'add', '--', '.gitignore');
        await git(temporary, 'commit', '-m', 'Initialize generated project');
      }
      await writeFile(join(temporary, '.git', 'info', 'exclude'), EXCLUDES);
      await rename(temporary, workspace);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
  }
  const baseCommit = await git(workspace, 'rev-parse', '--verify', 'HEAD');
  return { workspace, baseCommit, checkpoint: baseCommit };
}

// Git reads sibling commondir files while adding/removing a worktree. Serialize
// only those metadata changes per checkout. Stage work still runs in parallel.
const worktreeEdits = new Map();
async function editWorktrees(workspace, action) {
  const previous = worktreeEdits.get(workspace) ?? Promise.resolve();
  const current = previous.then(action, action);
  worktreeEdits.set(workspace, current);
  try {
    return await current;
  } finally {
    if (worktreeEdits.get(workspace) === current) worktreeEdits.delete(workspace);
  }
}

export async function createStageTree(home, run, stage, base) {
  const parent = join(home, 'worktrees', run.id);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = join(parent, `${stage}-${randomUUID()}`);
  async function close() {
    // Cleanup must finish even if cancellation interrupted checkout or stage execution.
    await editWorktrees(run.workspace, () => withWorkspaceSignal(undefined, async () => {
      try {
        await git(run.workspace, 'worktree', 'remove', '--force', '--force', '--', path);
      } catch {
        await rm(path, { recursive: true, force: true, maxRetries: 3 });
        await git(run.workspace, 'worktree', 'prune', '--expire', 'now');
      }
    }));
  }
  try {
    await editWorktrees(run.workspace, () => git(run.workspace, 'worktree', 'add', '--detach', '--', path, base));
  } catch (error) {
    await close();
    throw error;
  }
  return { path, close };
}

export async function mergeParallel(cwd, commits) {
  for (const commit of commits) {
    try {
      await git(cwd, 'merge', '--no-edit', '--no-ff', commit);
    } catch (error) {
      const conflicted = await git(cwd, 'diff', '--name-only', '--diff-filter=U');
      if (!conflicted) throw error;
      return conflicted.split('\n');
    }
  }
  return [];
}

export async function checkpointStage(cwd, stage, requiredPaths = []) {
  const conflicts = await git(cwd, 'diff', '--name-only', '--diff-filter=U', '-z');
  for (const name of conflicts.split('\0').filter(Boolean)) {
    const path = resolve(cwd, name);
    if (!inside(cwd, path)) throw new Error('合并冲突路径不在工作树内。');
    const stat = await lstat(path).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat?.isFile() && /^(?:<<<<<<<|>>>>>>>) /m.test(await readFile(path, 'utf8'))) {
      throw new Error(`合并仍有未解决的冲突：${name}`);
    }
  }
  await git(cwd, 'add', '-A', '--', '.');
  if (requiredPaths.length) {
    const files = [...new Set(requiredPaths)];
    for (const file of files) await within(cwd, file, { minBytes: 0, maxBytes: Infinity });
    await git(cwd, '--literal-pathspecs', 'add', '--force', '--', ...files);
  }
  const staged = await git(cwd, 'diff', '--cached', '--name-only', '-z');
  if (staged.split('\0').some(path => /(^|\/)\.(?:env(?:$|\.)|npmrc$)/i.test(path) &&
    !/\.(?:example|sample|template)$/i.test(path))) {
    throw new Error('阶段尝试提交环境文件。请使用 .env.example 声明配置。');
  }
  if (staged || await exists(resolve(await git(cwd, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'))) {
    await git(cwd, 'commit', '-m', `AppFoundry: ${stage}`);
  }
  const commit = await git(cwd, 'rev-parse', 'HEAD');
  await git(cwd, 'update-ref', `refs/appfoundry/checkpoints/${commit}`, commit);
  return commit;
}

export async function requireCleanDeliveryWorkspace(workspace) {
  if (await git(workspace, 'status', '--porcelain')) {
    throw new Error('交付工作树包含外部改动。提交或移出本地改动后再重试。');
  }
}

export async function deliveryIsCheckedOut(run, commit) {
  const [currentBranch, head] = await Promise.all([
    git(run.workspace, 'branch', '--show-current'), git(run.workspace, 'rev-parse', 'HEAD'),
  ]);
  return currentBranch === `appfoundry/${run.id.slice(0, 8)}` && head === commit;
}

export async function deliverWorkspace(run, commit) {
  // Checkout may already have succeeded before the worker recorded its completion.
  if (await deliveryIsCheckedOut(run, commit)) return;
  await requireCleanDeliveryWorkspace(run.workspace);
  await git(run.workspace, 'switch', '--no-overwrite-ignore', '-C', `appfoundry/${run.id.slice(0, 8)}`, commit);
}
