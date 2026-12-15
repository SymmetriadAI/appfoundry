// Evaluator-only translation of the first round's home-screen answers.
// Hold the previous candidate fixed. Do not pass this file into discovery.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchChromium } from '../../../../lib/browser-host.mjs';
import { checkEntry } from '../../../../lib/feature-probe.mjs';
import { entryCases } from '../../../../lib/domain-scope.mjs';
import { inspectRequirements } from '../../../../lib/requirements.mjs';
import { regroup } from './regroup.mjs';

async function checkControls(page, controls) {
  const results = [];
  for (const contract of controls) {
    try {
      await checkEntry(page, contract);
      results.push({ ...contract, passed: true });
    } catch (error) {
      if (!error.message.startsWith(contract.id + ' ')) throw error;
      results.push({ ...contract, passed: false, error: error.message });
    }
  }
  return results;
}

export async function controls({ candidate, sandbox, url }) {
  const within = { role: 'navigation' };
  const cases = entryCases([{ id: 'signed-out-home', actor: 'guest', page: {
    id: 'home', route: new URL(url).pathname, controls: [
      { role: 'link', name: 'Log in', within },
      { role: 'link', name: 'Register', within },
      { role: 'combobox', name: 'Origin' },
      { role: 'combobox', name: 'Destination' },
      { role: 'button', name: 'Search flights' },
    ].map(c => ({ ...c, state: 'ready' })),
  } }]);
  const json = async file => JSON.parse(await readFile(new URL(file, import.meta.url)));
  const { run } = await json('result.json');
  const draft = inspectRequirements(regroup(await json('brief.json')), run);
  const exact = cases.map(c => {
    const matches = draft.entryCases.filter(e => e.pageId === 'flight-home' && ['default', 'signed-out'].includes(e.state)
      && e.name === c.name && e.role === c.role);
    if (matches.length !== 1) throw new Error('Ambiguous home entry ' + c.name);
    return matches[0];
  });
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.goto(new URL(exact[0].route, url).href);
    await page.getByRole('navigation').waitFor();
    const observedRoute = new URL(page.url()).pathname;
    const draftChecks = await checkControls(page, exact);
    // Keep the original, simpler diagnostic on the historical route separate.
    await page.goto(url);
    await page.getByRole('navigation').waitFor();
    const results = await checkControls(page, cases);
    const outside = await page.getByRole('link', { name: 'Log in', exact: true }).count();
    const from = await page.getByRole('combobox', { name: 'From', exact: true }).count();
    const to = await page.getByRole('combobox', { name: 'To', exact: true }).count();
    const evidence = { track: 'controls-on-previous-candidate', candidate, observedRoute, draftChecks, results,
      observed: { unscopedLogin: outside, from, to } };
    await writeFile(join(sandbox, 'controls.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log('Evidence', sandbox);
    console.table(results.map(({ name, passed }) => ({ name, passed })));
    if ([...draftChecks, ...results].some(r => !r.passed)) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
