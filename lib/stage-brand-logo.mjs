import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MAX_ARTIFACT_BYTES } from './store.mjs';
import { assert, describes, isRecord, paths, replaceWorkerOutput, within, work } from './stage-files.mjs';

export const brandLogoReference = 'brand/logo.png';
export const brandLogoPath = `${paths.prototype}/${brandLogoReference}`;

function validImageSize(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width >= 64 && height >= 64 && width <= 4096 && height <= 4096
    && width * height <= 8_388_608;
}

export function brandLogoFiles(logo) {
  if (logo === undefined) return [];
  assert(isRecord(logo) && describes(logo.runId) && logo.path === brandLogoPath
    && validImageSize(logo.width, logo.height), 'Invalid brand logo entry in the prototype index.');
  return [brandLogoPath];
}

export async function readGeneratedLogo(threadId) {
  const missing = 'Codex did not produce a built-in ImageGen PNG for this logo. Use a Codex CLI and ChatGPT sign-in with built-in image generation enabled, then retry the prototype.';
  assert(typeof threadId === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(threadId), missing);
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const relative = `generated_images/${threadId}`;
  const entry = await lstat(join(codexHome, relative)).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  assert(entry?.isDirectory(), missing);
  const directory = await within(codexHome, relative, { directory: true });
  const generated = (await readdir(directory, { withFileTypes: true }))
    .filter((file) => file.isFile() && /^[\w-]+\.png$/i.test(file.name));
  assert(generated.length > 0, missing);
  assert(generated.length === 1, 'The prototype must generate exactly one built-in ImageGen PNG for the brand logo.');
  const source = await within(codexHome, `${relative}/${generated[0].name}`, { maxBytes: MAX_ARTIFACT_BYTES });
  return readFile(source);
}

export async function publishBrandLogo(cwd, page, bytes, runId, signal) {
  const signature = '89504e470d0a1a0a';
  assert(bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === signature
    && bytes.subarray(12, 16).toString('ascii') === 'IHDR',
  'Built-in ImageGen must return a PNG for the brand logo.');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert(validImageSize(width, height), 'Brand logo PNG has unsupported image dimensions.');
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
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] === 0) transparent++;
      if (data[offset] >= 128) visible++;
    }
    return { transparent, visible };
  }, logoDataUrl(bytes));
  const pixels = width * height;
  assert(alpha.transparent >= pixels * 0.05 && alpha.visible >= pixels * 0.01,
    'Brand logo needs a genuinely transparent background and a visible mark. Retry ImageGen with transparent_background enabled.');
  signal?.throwIfAborted();

  await within(cwd, work, { directory: true });
  await mkdir(join(cwd, paths.prototype, 'brand'), { recursive: true });
  await replaceWorkerOutput(cwd, brandLogoPath, bytes);
  return { runId, path: brandLogoPath, width, height };
}

export function logoDataUrl(bytes) {
  return 'data:image/png;base64,' + bytes.toString('base64');
}
