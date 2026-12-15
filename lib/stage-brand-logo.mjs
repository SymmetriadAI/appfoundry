import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MAX_STAGE_IMAGE_BYTES, assert, describes, isRecord, isSlug, paths, replaceWorkerOutput, within, work } from './stage-files.mjs';

export class BrandLogoError extends Error {}

export const brandLogoReference = 'brand/logo.png';
export const brandLogoPath = `${paths.prototype}/${brandLogoReference}`;
export const visualAssetReference = (id) => `visuals/${id}.png`;
export const visualAssetPath = (id) => `${paths.prototype}/${visualAssetReference(id)}`;

const pngSignature = '89504e470d0a1a0a';
const safeGeneratedFile = /^[\w-][\w.-]*\.png$/i;

function validImageSize(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width >= 64 && height >= 64 && width <= 4096 && height <= 4096
    && width * height <= 8_388_608;
}

function parsePngDimensions(bytes, label) {
  assert(bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === pngSignature
    && bytes.subarray(12, 16).toString('ascii') === 'IHDR',
  `Built-in ImageGen must return a PNG for ${label}.`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert(validImageSize(width, height), `${label} PNG has unsupported image dimensions.`);
  return { width, height };
}

export function brandLogoFiles(logo) {
  if (logo === undefined) return [];
  assert(isRecord(logo) && describes(logo.runId) && logo.path === brandLogoPath
    && validImageSize(logo.width, logo.height), 'Invalid brand logo entry in the prototype index.');
  return [brandLogoPath];
}

export function visualAssetFiles(assets) {
  if (assets === undefined) return [];
  assert(Array.isArray(assets), 'Invalid visual assets list in the prototype index.');
  const seen = new Set();
  const files = [];
  for (const asset of assets) {
    assert(isRecord(asset) && isSlug(asset.id) && !seen.has(asset.id)
      && describes(asset.runId) && describes(asset.label)
      && asset.path === visualAssetPath(asset.id) && validImageSize(asset.width, asset.height),
    'Invalid visual asset entry in the prototype index.');
    seen.add(asset.id);
    files.push(asset.path);
  }
  return files;
}

async function listGeneratedPngs(threadId, missingMessage) {
  assert(typeof threadId === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(threadId), missingMessage);
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const relative = `generated_images/${threadId}`;
  const entry = await lstat(join(codexHome, relative)).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  assert(entry?.isDirectory(), missingMessage);
  const directory = await within(codexHome, relative, { directory: true });
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((file) => file.isFile() && safeGeneratedFile.test(file.name))
    .map((file) => file.name);
  const entries = await Promise.all(names.map(async (name) => {
    const source = await within(codexHome, `${relative}/${name}`, { maxBytes: Infinity });
    const info = await lstat(source);
    const createdAt = Number.isFinite(info.birthtimeMs) && info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
    return { name, source, createdAt, size: info.size };
  }));
  entries.sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
  return entries;
}

function readGeneratedPng({ name, source, size }) {
  assert(size <= MAX_STAGE_IMAGE_BYTES, `Generated PNG ${name} exceeds the ${MAX_STAGE_IMAGE_BYTES / 1024 ** 2} MiB stage image limit.`);
  return readFile(source);
}

export async function readConceptImage(threadId) {
  const files = await listGeneratedPngs(threadId, 'The visual concept stage must return its ImageGen thread.');
  assert(files.length === 1, 'Each visual reference request must produce one PNG.');
  const bytes = await readGeneratedPng(files[0]);
  return { bytes, source: files[0].source, ...parsePngDimensions(bytes, 'a visual reference') };
}

export async function readGeneratedLogo(threadId) {
  const missing = 'Codex did not produce a built-in ImageGen PNG for this logo. Use a Codex CLI and ChatGPT sign-in with built-in image generation enabled, then retry the prototype.';
  const generated = await listGeneratedPngs(threadId, missing);
  assert(generated.length > 0, missing);
  assert(generated.length === 1, 'The prototype must generate exactly one built-in ImageGen PNG for the brand logo.');
  return readGeneratedPng(generated[0]);
}

export async function readGeneratedVisuals(threadId, { logoRequested = false, visualAssets = [] } = {}) {
  assert(Array.isArray(visualAssets), 'Prototype visualAssets must be an array.');
  const declared = new Set();
  for (const item of visualAssets) {
    assert(isRecord(item) && isSlug(item.id) && !declared.has(item.id) && describes(item.label)
      && (item.sourceFile === undefined || typeof item.sourceFile === 'string'),
    'Each prototype visualAsset needs a distinct lower-kebab-case id and a label.');
    declared.add(item.id);
  }
  if (!logoRequested && visualAssets.length === 0) return { logo: undefined, visuals: [] };

  const missing = 'Codex did not produce the requested built-in ImageGen PNG files. Use a Codex CLI and ChatGPT sign-in with built-in image generation enabled, then retry the prototype.';
  const generated = await listGeneratedPngs(threadId, missing);
  assert(generated.length > 0, missing);

  const byName = new Map(generated.map((entry) => [entry.name, entry]));
  // Match only paths already enumerated and validated for this thread.
  const namesBySource = new Map(generated.map((entry) => [entry.source, entry.name]));
  const claimed = new Set();
  const explicitMatches = new Map();
  for (const item of visualAssets) {
    const source = item.sourceFile?.trim();
    if (!source) continue;
    const file = namesBySource.get(source) ?? source;
    assert(safeGeneratedFile.test(file), `Invalid generated visual sourceFile for ${item.id}: ${file}.`);
    const found = byName.get(file);
    assert(found && !claimed.has(found.name), `Missing or duplicate generated visual PNG "${file}" for ${item.id}.`);
    claimed.add(found.name);
    explicitMatches.set(item.id, found);
  }

  const remaining = generated.filter((entry) => !claimed.has(entry.name));
  const positionalVisuals = visualAssets.filter((item) => !explicitMatches.has(item.id));
  const needed = (logoRequested ? 1 : 0) + positionalVisuals.length;
  assert(remaining.length >= needed,
    `Expected at least ${needed} generated PNG(s) in this prototype run, found ${remaining.length}.`);
  if (positionalVisuals.length > 0 || (logoRequested && explicitMatches.size === 0)) {
    assert(remaining.length === needed,
      `Generated ${remaining.length} unmatched PNG(s), but declared ${needed} positional asset(s). List every generated visual in visualAssets or specify sourceFile for each.`);
  }

  let cursor = 0;
  const logo = logoRequested ? await readGeneratedPng(positionalVisuals.length ? remaining[cursor++] : remaining.at(-1)) : undefined;
  const visuals = [];
  for (const item of visualAssets) {
    const entry = explicitMatches.get(item.id) ?? remaining[cursor++];
    visuals.push({ id: item.id, label: item.label.trim(), bytes: await readGeneratedPng(entry) });
  }
  return { logo, visuals };
}

export async function publishBrandLogo(cwd, page, bytes, runId, signal) {
  const { width, height } = parsePngDimensions(bytes, 'the brand logo');
  const alpha = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let transparent = 0;
    let visible = 0;
    let nonCornerTransparency = 0;
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] <= 8) {
        transparent++;
        const pixel = (offset - 3) / 4;
        const x = (pixel % canvas.width + 0.5) / canvas.width;
        const y = (Math.floor(pixel / canvas.width) + 0.5) / canvas.height;
        if ((x > 0.25 && x < 0.75) || (y > 0.25 && y < 0.75)) nonCornerTransparency++;
      }
      if (data[offset] >= 128) visible++;
    }
    return { transparent, visible, nonCornerTransparency };
  }, logoDataUrl(bytes));
  const pixels = width * height;
  if (alpha.transparent < pixels * 0.05 || alpha.visible < pixels * 0.01 ||
      (alpha.nonCornerTransparency === 0 && alpha.visible > pixels * 0.90)) {
    throw new BrandLogoError('Brand logo needs a genuinely transparent background and a visible mark. Retry ImageGen with transparent_background enabled.');
  }
  signal?.throwIfAborted();

  await within(cwd, work, { directory: true });
  await mkdir(join(cwd, paths.prototype, 'brand'), { recursive: true });
  await replaceWorkerOutput(cwd, brandLogoPath, bytes);
  return { runId, path: brandLogoPath, width, height };
}

export async function publishVisualAsset(cwd, bytes, { id, label }, runId, signal) {
  assert(isSlug(id) && describes(label), 'Visual asset needs a lower-kebab-case id and description.');
  const { width, height } = parsePngDimensions(bytes, `visual asset "${id}"`);
  signal?.throwIfAborted();

  await within(cwd, work, { directory: true });
  await mkdir(join(cwd, paths.prototype, 'visuals'), { recursive: true });
  const path = visualAssetPath(id);
  await replaceWorkerOutput(cwd, path, bytes);
  return { id, label: label.trim(), runId, path, width, height };
}

export function logoDataUrl(bytes) {
  return 'data:image/png;base64,' + bytes.toString('base64');
}
