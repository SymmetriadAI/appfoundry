import { assert, within } from './stage-files.mjs';

// The offline trial takes its first runnable snapshot at the integration commit.
// It still needs to pass the same registered checks and independent review for delivery.
export function staticCheckpoint({ run, stage }) {
  assert(stage === 'integration' && run.planDigest && run.mode === 'new'
    && run.platforms.length === 1 && run.platforms[0] === 'web', 'Static trials require a frozen Web plan at integration.');
  return 'Produce a self-contained build of the implemented Web app in site/ including site/index.html and local assets. ' +
    'Serve it offline from a static HTTP server at /. Preserve working behavior if resuming a partial build. ' +
    'Use the approved terminology and sample records in the specification. Document local setup in README.md.';
}

export async function validateStaticCheckpoint(cwd) {
  await within(cwd, 'site/index.html');
  await within(cwd, 'README.md');
}
