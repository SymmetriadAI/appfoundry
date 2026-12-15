// Shared by the editor build, the control API and the worker. A review covers
// the actual sample and both translations. One edited case must not invalidate
// other tasks from the same brand.
const { createHash } = require('node:crypto');
const { readFileSync, lstatSync } = require('node:fs');
const { join } = require('node:path');

function read(path) {
  if (!lstatSync(path).isFile()) throw new Error('Design review source must be a regular file.');
  return readFileSync(path);
}

// Read once per request or recommendation pass. The local worker may outlive
// a library rebuild, so Node's JSON module cache cannot be used as evidence.
function designReviewContent({ verifyCaptures = false } = {}) {
  const styles = JSON.parse(read(require.resolve('../docs/design-guidelines/style-library/catalog.json')));
  const { benchmarks } = JSON.parse(read(require.resolve('../docs/design-guidelines/reference-library.json')));
  const summaries = JSON.parse(read(require.resolve('../web/src/design-library/summaries.en.json')));
  const tasks = JSON.parse(read(require.resolve('../web/src/design-library/tasks.en.json')));
  const hashes = new Map();
  const digest = value => createHash('sha256').update(value).digest('base64url');
  function register(id, data) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || hashes.has(id)) throw new Error('Invalid or duplicate design ID: ' + id);
    hashes.set(id, digest(JSON.stringify(data())));
  }
  for (const style of styles) {
    register(style.id, () => [style, summaries[style.id],
      digest(read(join(__dirname, '../docs/design-guidelines/style-library/images', style.id + '.webp')))]);
  }
  for (const { cases, ...brand } of benchmarks) {
    for (const entry of cases) register(entry.id, () => {
      // Verify the archive at build time. The API and worker only need its signed-off
      // digest in the catalog, without reading large screenshots on each review.
      if (verifyCaptures) {
        if (!['product', 'landing'].includes(entry.surface)) throw new Error('Unknown case surface: ' + entry.id);
        const path = join(__dirname, '../docs/design-guidelines/case-images', entry.surface, entry.id);
        const hash = createHash('sha256').update(read(path + '.webp')).update(read(path + '-thumb.webp')).digest('hex');
        if (entry.capture?.sha256 !== hash) throw new Error('Case image digest mismatch: ' + entry.id);
      }
      return [brand, entry, tasks[entry.id]];
    });
  }
  return { hashes, version: digest(JSON.stringify([...hashes])) };
}

module.exports = designReviewContent;
