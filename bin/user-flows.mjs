#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { flowModules, userFlows } from '../lib/user-flows.mjs';

const { values } = parseArgs({ options: {
  market: { type: 'string' }, rule: { type: 'string' }, id: { type: 'string' },
  module: { type: 'string' }, app: { type: 'string' },
  actor: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('npm run --silent flows -- [--market tob|toc|shared] [--module ' + flowModules.join('|') +
    '] [--app name] [--rule industry-id] [--id flow-id] [--actor audience-id]');
} else {
  const flows = userFlows(values);
  console.log(JSON.stringify({ version: 1, flows }, null, 2));
  if (!flows.length) process.exitCode = 1;
}
