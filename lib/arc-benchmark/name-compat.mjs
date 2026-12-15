import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import profile from '../../benchmarks/arc/ctrip/names.json' with { type: 'json' };
import { revision, upstream } from './catalog.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Adapt name resolution only in the pinned diagnostic driver. Neither the
// candidate nor the upstream checkout is a destination for generated code.
function adapt(source) {
  assert.equal(sha(source), profile.helpersSha256, 'Unreviewed ARC-Bench helper');
  function replace(before, after) {
    assert.equal(source.split(before).length, 2, 'Expected exactly one driver binding: ' + before);
    source = source.replace(before, () => after);
  }
  replace("const menu = field(page, 'Sort by')", `const sortName = await resolveName(rules, test.info(), {
    scope: 'Flight results', container: page.getByRole('region', named('Flight results')),
    name: 'Sort by', original: field(page, 'Sort by').or(action(page, option)),
    lookup: label => field(page, label),
  });
  const menu = field(page, sortName)`);
  replace("selectChoice(page, 'Sort by', option)", 'selectChoice(page, sortName, option)');
  replace('export function popularAirport(', 'export async function popularAirport(');
  replace("return localizedAction(region(page, 'Popular airports'), name, popularAirportLabels[name]);",
    `const container = region(page, 'Popular airports');
  const alternate = popularAirportLabels[name];
  const controls = action(container, /.+/);
  const label = await resolveName(rules, test.info(), {
    scope: 'Popular airports', container, name, lookup: value => action(container, value),
    original: action(container, name).or(action(container, alternate))
      .or(controls.and(container.getByText(name, { exact: true }))).or(controls.filter({ hasText: alternate })),
  });
  const link = await localizedAction(container, label, alternate);
  return label === name ? link : link.and(container.getByRole('link', named(label)));`);
  // The helper exports synchronous Locators. Keep that API for every
  // caller, including visibility and zero-count assertions after clearing.
  replace('export { action, action as button, checkbox,', 'export { action as button, checkbox,');
  replace('recordCheckbox, region, selectChoice,', 'recordCheckbox, selectChoice,');
  replace('  await day.click();', `  await day.click();
  if (label === history.field) historyNames.remember(page, date);`);
  replace('    await control.fill(date);', `    await control.fill(date);
    historyNames.remember(page, date);`);
  return `const { resolveName, historyLookup } = require('./resolve-name.cjs');
const { rules, history } = require('./names.json');
` + source + `
const historyNames = historyLookup(history, action, region, () => test.info());
const historyAction = historyNames.action, historyRegion = historyNames.region;
export { historyAction as action, historyRegion as region };
`;
}

export async function prepareNameDiagnostic(folder, tree) {
  assert.equal(revision, profile.revision, 'Review the name rules for this ARC-Bench revision');
  const directory = join(folder, 'tests');
  const prefix = 'arc-bench/ctrip/tests/';
  const helper = prefix + 'helpers.ts';
  assert(tree.has(helper), 'Missing ARC-Bench helper');
  const adapted = adapt(await readFile(join(upstream, helper), 'utf8'));
  const resolver = await readFile(new URL('./resolve-name.cjs', import.meta.url));
  await mkdir(directory);
  // Keep the pinned package's CommonJS mode. Playwright loads the same
  // dependencies via NODE_PATH as the original checkout.
  await copyFile(join(upstream, 'package.json'), join(folder, 'package.json'));
  for (const path of tree) {
    if (!path.startsWith(prefix) || path === helper) continue;
    const dest = join(directory, path.slice(prefix.length));
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(upstream, path), dest);
  }
  await writeFile(join(directory, 'helpers.ts'), adapted);
  await writeFile(join(directory, 'resolve-name.cjs'), resolver);
  await writeFile(join(directory, 'names.json'), JSON.stringify(profile, null, 2));
  return { directory, metadata: { ...profile, adaptedSha256: sha(adapted), resolverSha256: sha(resolver) } };
}
