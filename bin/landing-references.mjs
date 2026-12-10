import { catalog, loadReferenceImages, searchLandingReferences } from '../lib/landing-library.mjs';

const args = process.argv.slice(2);
if (args[0] === '--cache') {
  const ids = args.slice(1);
  const entries = ids.length ? ids.map(id => {
    const entry = catalog.cases.find(item => item.id === id);
    if (!entry) throw new Error('Unknown reference: ' + id);
    return entry;
  }) : catalog.cases;
  for (const entry of entries) {
    const images = await loadReferenceImages(entry, { online: true });
    console.log(entry.id, images.map(image => image.view).join(', '));
  }
} else if (args[0] === '--markdown') {
  console.log('# Landing page cases\n');
  console.log('| Site | Design question | Rendered evidence | Source |');
  console.log('| --- | --- | --- | --- |');
  for (const entry of catalog.cases) {
    const shots = Object.entries(entry.images).map(([view, url]) => `[${view}](${url})`);
    console.log(`| [${entry.name}](${entry.url}) | ${entry.question} | ${shots.join(' · ')} | [${catalog.providers[entry.provider].name} · ${entry.date}](${entry.source}) |`);
  }
} else {
  for (const entry of searchLandingReferences(args.join(' '))) {
    console.log(`${entry.id}  ${entry.name} · ${entry.style}\n  ${entry.tags.join(' / ')} · ${entry.question}\n  ${entry.source}\n  ${entry.url}`);
  }
}
