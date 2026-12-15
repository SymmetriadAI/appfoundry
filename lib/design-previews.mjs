import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

// The worker can reuse the same reviewed pixels across runs. A query subprocess
// instead writes under its caller's scratch directory so its results outlive it.
let cacheRoot;
const previews = new Map();
function workerCache() {
  if (!cacheRoot) {
    cacheRoot = mkdtempSync(join(tmpdir(), 'appfoundry-previews-'));
    process.once('exit', () => rmSync(cacheRoot, { recursive: true, force: true }));
  }
  return cacheRoot;
}

async function cropViews(source, bytes, hash, scratch) {
  const { default: sharp } = await import('sharp');
  const image = sharp(bytes);
  const { width, height } = await image.metadata();
  // Preserve native detail at the study viewport's aspect ratio. Never stretch
  // a 1280px archive to 1440px or crop a phone screenshot as a desktop page.
  const rows = Math.round(width * 900 / 1440);
  if (height <= rows) return { preview: source };
  const directory = await mkdtemp(join(scratch ?? workerCache(), 'viewport-'));
  const id = basename(source, '.webp');
  async function crop(top, name) {
    const pixels = await image.clone().extract({ left: 0, top, width, height: rows })
      .webp({ lossless: true, effort: 1 }).toBuffer();
    const file = join(directory, name + '.webp');
    await writeFile(file, pixels, { flag: 'wx', mode: 0o600 });
    return file;
  }
  const result = { preview: await crop(0, id), view: 'first-viewport' };
  // A standalone control server can start without the worker's design library.
  const { default: details } = await import('../docs/design-guidelines/reference-details.json', { with: { type: 'json' } });
  // Only use a curated offset on the exact screenshot it was measured against.
  const detail = details[id];
  if (detail?.sha256 === hash) result.detail = await crop(detail.top, id + '-detail');
  return result;
}

export async function casePreview(source, kind, scratch) {
  if (!source || !['full', 'section'].includes(kind)) return { preview: source };
  const bytes = await readFile(source);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (scratch) return cropViews(source, bytes, hash, scratch);
  const key = source + ':' + hash;
  if (!previews.has(key)) {
    previews.set(key, cropViews(source, bytes, hash).catch(error => {
      previews.delete(key);
      throw error;
    }));
  }
  return previews.get(key);
}
