import { readFile, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { needsBrowser } from './stage-checks.mjs';
import { changedPaths, fileExists, readJSON, replaceWorkerOutput, trackedPaths, within } from './stage-files.mjs';

export const preflightPath = '.appfoundry/browser-preflight.cjs';

export async function writeBrowserPreflight(cwd) {
  const probe = await readFile(new URL('./browser-host-probe.cjs', import.meta.url), 'utf8');
  // The standalone CLI always checks. Config imports may collect tests without a browser.
  const onConfigLoad = `
if (require.main !== module) {
  const args = process.argv.slice(2);
  const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const listOnly = options.includes('--list') && !options.some(arg => /^--(?:ui|debug)(?:$|[-=])/.test(arg));
  if (!listOnly) assertBrowserHost();
}
`;
  await replaceWorkerOutput(cwd, preflightPath, probe + onConfigLoad);
  await replaceWorkerOutput(cwd, '.appfoundry/browser-preflight.d.cts', 'export {};\n');
}

function relativeProbe(directory) {
  const relative = posix.relative(directory, preflightPath);
  return relative.startsWith('../') ? relative : './' + relative;
}

async function usesCommonJS(cwd, path) {
  if (/\.c[jt]s$/.test(path)) return true;
  if (!path.endsWith('.js')) return false;
  let directory = posix.dirname(path);
  for (;;) {
    const pkg = posix.join(directory, 'package.json');
    if (await fileExists(cwd, pkg)) return (await readJSON(cwd, pkg)).type !== 'module';
    if (directory === '.') return true;
    directory = posix.dirname(directory);
  }
}

export async function wireBrowserPreflight(cwd, manifest) {
  const byDirectory = new Map();
  for (const spec of manifest.checks) {
    if (!needsBrowser(spec, true)) continue;
    if (!byDirectory.has(spec.cwd)) byDirectory.set(spec.cwd, { manager: spec.manager, scripts: new Set() });
    byDirectory.get(spec.cwd).scripts.add(spec.script);
  }
  for (const [directory, { manager, scripts }] of byDirectory) {
    const path = await within(cwd, posix.join(directory, 'package.json'));
    const source = await readFile(path, 'utf8');
    const pkg = JSON.parse(source);
    const prefix = `node ${relativeProbe(directory)} && `;
    let changed = false;
    for (const script of scripts) {
      for (const name of [`pre${script}`, script]) {
        const body = pkg.scripts[name];
        if (typeof body !== 'string' || body.startsWith(prefix)) continue;
        // A top-level fallback or command separator could run after a failed probe.
        // Keep complex scripts intact in a package script so forwarded arguments still work.
        if (/[;|&\n]/.test(body.replaceAll('&&', ''))) {
          let original = `appfoundry:${name}`;
          while ([original, 'pre' + original, 'post' + original].some(key => Object.hasOwn(pkg.scripts, key))) original += ':run';
          pkg.scripts[original] = body;
          const tool = manager === 'yarn-modern' ? 'yarn' : manager;
          pkg.scripts[name] = prefix + `${tool} run ${original}` + (tool === 'npm' ? ' --' : '');
        } else {
          pkg.scripts[name] = prefix + body;
        }
        changed = true;
      }
    }
    if (changed) await writeFile(path, JSON.stringify(pkg, null, /^\{\r?\n([ \t]+)/.exec(source)?.[1] ?? 2) + '\n');
  }

  const [tracked, changed] = await Promise.all([trackedPaths(cwd), changedPaths(cwd)]);
  const paths = new Set([...tracked, ...changed]);
  for (const path of paths) {
    if (!/(?:^|\/)playwright\.config\.(?:[cm]?[jt]s)$/.test(path) || !await fileExists(cwd, path)) continue;
    const file = await within(cwd, path);
    const source = await readFile(file, 'utf8');
    const local = relativeProbe(posix.dirname(path));
    const statement = await usesCommonJS(cwd, path) ? `require('${local}');` : `import '${local}';`;
    if (source.split(/\r?\n/).includes(statement)) continue;
    // Preserve the shebang and directive prologue before loading any config dependencies.
    const header = /^(?:\uFEFF)?(?:#![^\n]*\n)?(?:(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?:'[^'\\\r\n]*'|"[^"\\\r\n]*")[ \t]*(?:;|(?=\r?\n)))*/;
    const offset = header.exec(source)[0].length;
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const before = source.slice(0, offset);
    const separator = before && !before.endsWith('\n') && before !== '\uFEFF' ? newline : '';
    await writeFile(file, before + separator + statement + newline + source.slice(offset));
  }
}
