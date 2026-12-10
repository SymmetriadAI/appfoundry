import { runWorker, settings } from '../lib/runtime.mjs';

const config = settings();
const abort = new AbortController();
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => abort.abort());
process.stderr.write(`AppFoundry worker · ${config.home}\n`);
await runWorker(config, abort.signal);
