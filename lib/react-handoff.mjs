import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { committedBlob } from './workspace.mjs';
import { usesWebTasks } from './catalog.mjs';
import { posix } from 'node:path';
import { brandLogoFiles, visualAssetFiles } from './stage-brand-logo.mjs';
import { assert, fileExists, fingerprint, isSlug, paths, readJSON, within } from './stage-files.mjs';
import { productSlices } from './product-slices.mjs';
import { bindVisualRepairs } from './visual-repair.mjs';
import { localeRoot, reactComponents, reactPage } from './react-prototype.mjs';

const mounting = `Use React 19 and a JSX-capable Web build (Vite recommended). Under the Web target workspace the worker supplies src/approved/<page-id>.jsx, src/approved/LocaleRoot.jsx, src/approved/theme.css and public/brand/logo.png and public/visuals/<id>.png when present. Reserve these files in implementation.json frontend ownership. Use the actual workspace-relative prefix in repo paths. Use src/approved/theme.css as the Web tokenSource and the public/visuals/ paths for any approved visualAssets. Check public/brand/logo.png separately in brand-logo-web. Keep entryFile outside src/approved. Install react, react-dom and any imported package such as lucide-react via the project's locked dependencies. Load the CSS and render each approved default export from its declared surface entry, e.g. <LocaleRoot page={Page} {...props} />. Supply live data, navigation, kit components, feature evidence and service adapters through wrappers and props.`;
const checkViews = 'Test the mounted views and locale persistence in production.';
export const reactHandoffInstructions = [
  'The approved Web prototype IS the React frontend.', mounting,
  'Do not redraw, duplicate, or edit the approved files.', checkViews,
].join(' ');

export function handoffInstructions(run) {
  if (!usesWebTasks(run)) return reactHandoffInstructions;
  return [
    'Build directly from the winning React implementation.', mounting,
    'The frozen .appfoundry references, approved theme, LocaleRoot, shared slices, logo and artwork remain byte-exact. Evolve only the shipping page JSX as needed for production behavior, accessibility and integration. Keep the accepted intent, visual signature, named controls, roles and journeys. Import and render the original page paths through LocaleRoot. Supply runtime for task pages through real data, stable record identity, concurrency handling, navigation and persistence. Keep synthetic examples out of production. Never replace the approved views with an unrelated app. Every change is compared against the frozen reference and must pass live tasks, bilingual screenshots and independent review.',
    checkViews,
  ].join(' ');
}

// The original source stays under the frozen .appfoundry tree. The shipping
// app must be buildable without importing that private tree.
export async function planReactHandoff(cwd, architecture, catalog, ownership) {
  const workspace = architecture.targets.find(target => target.platform === 'web')?.workspace;
  assert(workspace === '.' || (typeof workspace === 'string' && workspace.split('/').every(part =>
    part && !['.', '..', '.git', '.appfoundry', 'node_modules'].includes(part.toLowerCase()) && !/[\p{Cc}\\:*?]/u.test(part))),
  'Invalid React workspace.');
  const at = file => posix.join(workspace, file);
  const index = await readJSON(cwd, paths.prototypeIndex);
  const theme = at('src/approved/theme.css');
  const adapter = at('src/approved/LocaleRoot.jsx');
  const copies = [{ source: paths.prototype + '/_tokens.css', file: theme }];
  if (index.supportFiles?.includes(reactComponents)) {
    copies.push({ source: reactComponents, file: at('src/approved/_components.jsx') });
  }
  const pages = [];
  for (const page of catalog.pages.filter(p => p.platform === 'web')) {
    const source = reactPage(page.id);
    const shots = index.images.filter(image => image.pageId === page.id);
    assert(isSlug(page.id) && shots.length && shots.every(image => image.source === source && image.platform === 'web'),
      'Missing approved React source for ' + page.id);
    const file = at('src/approved/' + page.id + '.jsx');
    pages.push({ id: page.id, surface: page.surface, file });
    copies.push({ source, file });
  }
  assert(pages.length, 'No approved React pages in the Web project.');
  for (const s of productSlices(catalog.pages)) {
    assert(index.supportFiles?.includes(s.source), 'Missing approved slice ' + s.source);
    copies.push({ source: s.source, file: at('src/approved/' + s.name + '.jsx') });
  }
  const assets = [...brandLogoFiles(index.logo), ...visualAssetFiles(index.visualAssets)];
  for (const source of assets) copies.push({ source, file: at('public/' + posix.relative(paths.prototype, source)) });
  const files = [...copies.map(item => item.file), adapter];
  for (const file of files) {
    assert(ownership.frontend.some(value => {
      const dir = value.trim().replace(/^\.\//, '').replace(/\/\*\*$/, '').replace(/\/+$/, '');
      return file === dir || file.startsWith(dir + '/');
    }),
      'Include the approved React files and public assets in frontend ownership: ' + file);
  }
  for (const entry of architecture.uiSurfaces.filter(entry => entry.platform === 'web')) {
    assert(!files.includes(entry.entryFile), 'Use an application entry outside the approved views.');
    assert(entry.tokenSource === theme, 'Use the supplied React tokenSource: ' + theme);
  }
  return { workspace, pages, theme, adapter, copies, files };
}

export async function readReactHandoff(cwd, ownership) {
  const architecture = await readJSON(cwd, '.appfoundry/architecture.json');
  return planReactHandoff(cwd, architecture, await readJSON(cwd, paths.pages), ownership);
}

// Create each directory individually so a pre-existing symlink cannot direct
// a recursive mkdir outside the stage tree. Only replace a former export
// when it still matches the original approved blob in the imported commit.
export async function seedReactFrontend(cwd, plan, baseCommit, revisions = []) {
  const visited = new Set();
  for (const { source, file } of [...plan.copies, { file: plan.adapter }]) {
    let dir = '';
    for (const part of posix.dirname(file).split('/')) {
      dir = posix.join(dir, part);
      if (visited.has(dir)) continue;
      await mkdir(posix.join(cwd, dir)).catch(error => { if (error.code !== 'EEXIST') throw error; });
      await within(cwd, dir, { directory: true });
      visited.add(dir);
    }
    const bytes = source ? await readFile(await within(cwd, source, { maxBytes: Infinity })) : Buffer.from(localeRoot);
    if (!await fileExists(cwd, file)) {
      await writeFile(posix.join(cwd, file), bytes, { flag: 'wx' });
      continue;
    }
    const path = await within(cwd, file, { maxBytes: Infinity });
    const previous = await readFile(path);
    if (previous.equals(bytes)) continue;
    const revision = baseCommit && source && revisions.find(page => page.file === file && page.source === source &&
      plan.pages.some(item => item.file === file && item.id === page.id));
    const expected = baseCommit && source && await committedBlob(cwd, baseCommit, revision ? file : source);
    const actual = createHash(expected?.length === 64 ? 'sha256' : 'sha1')
      .update('blob ' + previous.length + '\0').update(previous).digest('hex');
    assert(expected === actual, 'Refusing to overwrite a customized React file: ' + file);
    // Leave the reviewed production version in place. A new design delta
    // must be integrated explicitly and compared to the updated reference.
    if (revision) {
      assert(createHash('sha256').update(previous).digest('hex') === revision.shipping,
        'Refusing to overwrite a customized React file: ' + file);
      continue;
    }
    const temp = path + '.' + randomUUID();
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, path);
  }
}

export async function verifyReactCopies(cwd, plan, run) {
  const hashes = await fingerprint(cwd, plan.copies.flatMap(({ source, file }) => [source, file]));
  const revisions = [];
  const pages = new Map(plan.pages.map(page => [page.file, page.id]));
  for (const { source, file } of plan.copies) {
    const approved = hashes.get(source);
    const shipping = hashes.get(file);
    const id = pages.get(file);
    const changed = approved !== shipping;
    if (id) revisions.push({ id, source, file, approved, shipping, changed });
    if (!changed) continue;
    assert(id && run && usesWebTasks(run), 'Shipping source differs from approved React prototype: ' + file);
    await within(cwd, file, { maxBytes: 1_000_000 });
  }
  assert(await readFile(await within(cwd, plan.adapter), 'utf8') === localeRoot, 'The approved React locale adapter changed.');
  if (run) await bindVisualRepairs(cwd, run, revisions, plan.pages);
  return revisions;
}
