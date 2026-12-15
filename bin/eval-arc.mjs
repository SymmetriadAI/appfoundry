#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { flightScore, verifyFlightStudy } from '../lib/arc-benchmark/flight-study.mjs';
import { applications, install, verifyUpstream } from '../lib/arc-benchmark/catalog.mjs';
import { run } from '../lib/arc-benchmark/runner.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  url: { type: 'string' }, 'page-checks': { type: 'boolean' }, 'derive-web': { type: 'boolean' },
  'compat-names': { type: 'boolean' },
} });
const [task, app] = positionals;
const importing = ['convert', 'generate'].includes(task);
const selected = app ?? (task === 'generate' ? 'rail' : undefined);
const resuming = ['resume', 'retry'].includes(task);
const valid = resuming ? !values.url && positionals.length === 2 : importing ? !values.url && positionals.length <= 2 &&
  (['rail', ...applications].includes(selected) || (task === 'convert' && selected === 'all'))
  : positionals.length === 1 && (values.url ? ['rail', ...applications] : ['setup', 'audit', 'reference', 'negative', 'boundary']).includes(task);
if (!valid || (values['compat-names'] && !(task === 'ctrip' && values.url)) ||
    (values['page-checks'] && !(importing && selected === 'ctrip')) ||
    (values['derive-web'] && !(importing && applications.includes(selected)))) {
  console.error('Usage: npm run eval:arc -- setup|audit|reference|negative|boundary OR convert APP|all OR generate APP OR APP --url http://127.0.0.1:PORT/');
  console.error('APP = ' + [...applications, 'rail'].join('|') + ' (generate defaults to the historical rail subset)');
  console.error('Continue a run with resume RUN_DIRECTORY or retry RUN_DIRECTORY after a failed stage.');
  console.error('Use --page-checks only with convert ctrip or generate ctrip.');
  console.error('Use --derive-web with convert or generate and a single full application.');
  console.error('Use --compat-names only with ctrip --url for a separate diagnostic run.');
  process.exitCode = 2;
} else if (resuming) {
  const { resumeGeneration, generate } = await import('../lib/arc-benchmark/generate.mjs');
  if (!await generate(await resumeGeneration(app, { retry: task === 'retry' }))) process.exitCode = 1;
} else if (importing) {
  const { prepareArc, generate } = await import('../lib/arc-benchmark/generate.mjs');
  const checks = values['page-checks'] ? (await import('../benchmarks/arc/ctrip/page-checks.mjs')).ctripChecks : undefined;
  for (const name of selected === 'all' ? applications : [selected]) {
    const prepared = await prepareArc(name, checks, { deriveWeb: values['derive-web'] });
    if (task === 'generate' && !await generate(prepared)) process.exitCode = 1;
  }
} else if (task === 'setup' && !values.url) {
  install();
} else if (['reference', 'negative', 'boundary'].includes(task) && !values.url) {
  const { reference } = await import('../lib/arc-benchmark/reference.mjs');
  if (!await reference(task)) process.exitCode = 1;
} else {
  const compatNames = values['compat-names'];
  const study = task === 'ctrip' && !compatNames ? await verifyFlightStudy() : undefined;
  const { result, folder } = await run(task, values.url, { compatNames });
  if (study) {
    verifyUpstream();
    const score = flightScore(study, result);
    await writeFile(join(folder, 'flight-score.json'), JSON.stringify(score, null, 2) + '\n');
    console.table(score.groups);
  }
  if (result.url && result.applications.some(r => r.passed !== r.total)) process.exitCode = 1;
}
