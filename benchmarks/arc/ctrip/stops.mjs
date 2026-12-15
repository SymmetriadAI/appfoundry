// Offline analysis only. Keep the raw traces outside the application workspace.
import { collectStops } from './auto/traces.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pairCases } from '../../../lib/arc-benchmark/runner.mjs';
import { verifyFlightStudy } from '../../../lib/arc-benchmark/flight-study.mjs';

const folder = resolve(process.argv[2]);
const study = await verifyFlightStudy();
const report = JSON.parse(await readFile(join(folder, 'ctrip.json')));
const cases = pairCases(study.cases, report);
const output = await collectStops(folder,study,report,cases);
await writeFile(join(folder, 'stops.json'), JSON.stringify(output, null, 2) + '\n');
console.table(output.stops.map(({ location, count }) => ({ location, count })));
