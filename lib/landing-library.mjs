import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import catalog from '../docs/design-guidelines/landing-references/catalog.json' with { type: 'json' };
import { assert } from './stage-files.mjs';

export { catalog };

export function searchLandingReferences(query = '') {
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  return catalog.cases.map(entry => {
    const words = [entry.id, entry.name, entry.provider, entry.style, ...entry.tags, entry.question].join(' ').toLowerCase();
    const score = terms.filter(term => words.includes(term)).length;
    return { entry, score };
  }).filter(({ score }) => !terms.length || score > 0)
    .sort((a, b) => b.score - a.score).map(({ entry }) => entry);
}

export function selectedReferences(ids) {
  assert(Array.isArray(ids) && ids.length >= 2 && ids.length <= 3 && new Set(ids).size === ids.length,
    'Select two or three distinct landing reference IDs.');
  const entries = ids.map(id => catalog.cases.find(entry => entry.id === id));
  assert(entries.every(Boolean), 'Unknown landing reference ID.');
  assert(entries.some(entry => entry.images.mobile && entry.images.desktop),
    'Include a complementary reference with full desktop and mobile evidence.');
  return entries;
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maxBytes = 16 * 1024 * 1024;

function checkImage(bytes, extension, checksum) {
  const valid = extension === '.jpg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : extension === '.webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  assert(bytes.length > 100 && bytes.length <= maxBytes && valid && (!checksum || hash(bytes) === checksum),
    'Reference capture has invalid image bytes or checksum.');
}

// Only the bundled, editorially reviewed catalog supplies network targets.
export async function loadReferenceImages(entry, { signal, online = process.env.APPFOUNDRY_CODEX_NETWORK === '1',
  cache = join(process.env.APPFOUNDRY_HOME || join(homedir(), '.appfoundry'), 'reference-cache') } = {}) {
  assert(catalog.cases.includes(entry), 'Reference must come from the bundled catalog.');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const images = [];
  for (const [view, source] of Object.entries(entry.images)) {
    signal?.throwIfAborted();
    const url = new URL(source);
    assert(url.protocol === 'https:' && ['raw.githubusercontent.com', 'www.sqrap.com'].includes(url.host),
      'Unexpected reference image origin.');
    const extension = extname(url.pathname);
    const file = join(cache, hash(source) + extension);
    const checksum = entry.checksums[view];
    try {
      checkImage(await readFile(file), extension, checksum);
    } catch (error) {
      if (error.code !== 'ENOENT' && !online) throw error;
      assert(online, `Reference cache missing for ${entry.id}/${view}. Preload with npm run references -- --cache ${entry.id} or enable APPFOUNDRY_CODEX_NETWORK=1.`);
      const timeout = AbortSignal.timeout(25_000);
      const response = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      assert(response.ok, `Reference ${entry.id}/${view} returned HTTP ${response.status}.`);
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        assert(size <= maxBytes, 'Reference image exceeds the size limit.');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      checkImage(bytes, extension, checksum);
      const temp = file + '.' + randomUUID();
      try {
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    }
    images.push({ view, source, file });
  }
  return images;
}
