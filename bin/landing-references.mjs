import { catalog, loadReferenceImages } from '../lib/landing-library.mjs';

import { findReferences, getReference } from '../lib/reference-retrieval.mjs';
import { collectionStatus, openReferences, referenceHome } from '../lib/reference-store.mjs';
import { parseArgs } from 'node:util';
const args = process.argv.slice(2);
if (args[0] === '--cache') {
  const ids = args.slice(1);
  const entries = ids.length
    ? ids.map((id) => {
        const entry = catalog.cases.find((item) => item.id === id);
        if (!entry) throw new Error('Unknown reference: ' + id);
        return entry;
      })
    : catalog.cases;
  for (const entry of entries) {
    const images = await loadReferenceImages(entry, { online: true });
    console.log(entry.id, images.map((image) => image.view).join(', '));
  }
} else if (args[0] === '--markdown') {
  console.log('# Landing page cases\n');
  console.log('| Site | Design question | Rendered evidence | Source |');
  console.log('| --- | --- | --- | --- |');
  for (const entry of catalog.cases) {
    const shots = Object.entries(entry.images).map(([view, url]) => `[${view}](${url})`);
    console.log(
      `| [${entry.name}](${entry.url}) | ${entry.question} | ${shots.join(' · ')} | [${catalog.providers[entry.provider].name} · ${entry.date}](${entry.source}) |`,
    );
  }
} else if (args[0] === 'sync') {
  const { values } = parseArgs({
    args: args.slice(1),
    options: { source: { type: 'string' }, pages: { type: 'string', default: '1' } },
  });
  const providers = values.source ? [values.source] : undefined,
    pages = Number(values.pages);
  if (providers && !Object.hasOwn(catalog.providers, providers[0])) throw Error('Unknown capture source');
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > 20) throw Error('--pages must be 1–20');
  const { syncReferences } = await import('../lib/reference-sync.mjs');
  const result = await syncReferences({
    providers,
    pages,
    report: (source, n) =>
      console.error(source, n.added + ' added,', n.updated + ' updated,', n.errors.length + ' errors'),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
} else if (args[0] === 'status') {
  const db = openReferences();
  try {
    console.log(
      JSON.stringify({ home: referenceHome(), ...(db ? collectionStatus(db) : { sites: 0 }) }, null, 2),
    );
  } finally {
    db?.close();
  }
} else if (args[0] === 'show') {
  const card = getReference(args[1]);
  if (!card) throw Error('Unknown reference: ' + args[1]);
  console.log(JSON.stringify(card, null, 2));
} else {
  const { values, positionals } = parseArgs({
    args: args[0] === 'search' ? args.slice(1) : args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      limit: { type: 'string', default: '12' },
      source: { type: 'string' },
      paired: { type: 'boolean' },
      story: { type: 'boolean' },
    },
  });
  const rows = findReferences(positionals.join(' '), {
    limit: Number(values.limit),
    provider: values.source,
    paired: values.paired,
    story: values.story,
  });
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else
    for (const entry of rows)
      console.log(
        entry.id +
          '  ' +
          entry.name +
          ' · ' +
          entry.style +
          '\n  ' +
          (entry.story && values.story ? entry.story.thesis : entry.question || entry.design?.purpose || '') +
          '\n  ' +
          entry.source +
          '\n  ' +
          entry.url,
      );
}
