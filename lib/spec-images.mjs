import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { assert, replaceWorkerOutput, within, work } from './stage-files.mjs';

export const referenceManifest = z.array(z.strictObject({
  name: z.string().max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  features: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)).min(1).max(512).optional(),
})).min(1).max(256).refine(images => new Set(images.map(i => i.name.toLowerCase())).size === images.length,
  'Duplicate reference image');

const folder = work + '/reference';

// The trusted worker chooses the input directory. A request can never supply a host path.
async function checkImages(root, images, copyTo) {
  let total = 0;
  for (const { name, sha256 } of referenceManifest.parse(images)) {
    const path = copyTo ? name : folder + '/' + name;
    const bytes = await readFile(await within(root, path, { maxBytes: 16 * 1024 * 1024 }));
    total += bytes.length;
    assert(total <= 128 * 1024 * 1024, 'Reference images exceed 128 MiB.');
    assert(createHash('sha256').update(bytes).digest('hex') === sha256, 'Changed reference image: ' + name);
    if (copyTo) await replaceWorkerOutput(copyTo, folder + '/' + name, bytes);
  }
}

export async function importSpecImages(root, cwd, images) {
  assert(root, 'This specification requires a worker with a local reference directory.');
  await mkdir(resolve(cwd, folder));
  await checkImages(root, images, cwd);
}

export const verifySpecImages = (cwd, images) => checkImages(cwd, images);

// Design studies only have a small attachment budget. Prefer source images
// used by multiple features in the selected flow, then general references.
export async function flowReferences(cwd, images, flow) {
  if (!images?.length) return [];
  await verifySpecImages(cwd, images);
  const features = new Set(flow.features?.map(f => f.id));
  const score = image => image.features?.length ?? 0.5;
  return images.map(({ name, features: scope }) => ({
    id: 'reference/' + name, preview: resolve(cwd, folder, name),
    ...(scope && { features: scope.filter(id => features.has(id)) }),
  })).filter(image => score(image) > 0).sort((a, b) => score(b) - score(a)).slice(0, 3);
}
