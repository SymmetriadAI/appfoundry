import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// The host owns isolated state and credentials. Only the frozen adapter sends
// requests and derives the facts. Never return response bodies in diagnostics.
async function send(request) {
  assert(request instanceof Request && !request.bodyUsed, 'Provide an unused Request');
  const url = new URL(request.url);
  assert(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
    'Module checks require a local test server');
  return fetch(request, { redirect: 'manual', signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) });
}

async function measure(session, observers) {
  const { request, control } = session;
  assert(request instanceof Request && control instanceof Request &&
    new URL(request.url).origin === new URL(control.url).origin && request.method === control.method,
  'Use two requests to the same local application');
  const baseline = await send(control);
  await baseline.body?.cancel();
  assert(baseline.ok, 'The valid control request failed');

  const before = structuredClone(await session.snapshot());
  const response = await send(request);
  const bytes = Buffer.from(await response.arrayBuffer());
  const after = await session.snapshot();
  const outcome = response.ok ? 'accept' : [401, 403, 404, 410].includes(response.status) ? 'deny' :
    [400, 409, 422].includes(response.status) ? 'reject' : null;
  assert(outcome, 'Unexpected application status ' + response.status);
  const metadata = ['content-disposition', 'last-modified', 'etag'].some(header => response.headers.has(header)) ||
    [...response.headers.keys()].some(name => name.startsWith('x-resource-'));
  // This adapter targets empty denials. Applications returning error documents
  // should provide a custom inspector that accounts for their exact format.
  if (outcome !== 'accept') assert(!bytes.length && !metadata && !response.headers.has('set-cookie'),
    'Unexpected content, metadata or credentials on rejection');
  const facts = {};
  for (const [name, selector] of Object.entries(observers)) {
    const [kind, key] = selector.split(':');
    switch (kind) {
      case 'bytes': facts[name] = bytes.length; break;
      case 'success': facts[name] = response.ok; break;
      case 'metadata': facts[name] = metadata; break;
      case 'sha256':
        assert(/^[0-9a-f]{64}$/.test(before?.[key]), 'Missing reference resource digest');
        facts[name] = bytes.length > 0 && createHash('sha256').update(bytes).digest('hex') === before[key];
        break;
      case 'changed':
      case 'delta':
        assert([before?.[key], after?.[key]].every(value => Number.isSafeInteger(value) && value >= 0),
          'Missing persisted counter ' + key);
        facts[name] = kind === 'changed' ? before[key] !== after[key] : after[key] - before[key];
        break;
      default: throw new Error('Unknown module observation');
    }
  }
  return { outcome, effects: {}, facts };
}

export async function openHttp(adapter, context, observers) {
  const session = await adapter.openModule(context);
  return { step: () => measure(session, observers), close: () => session.close() };
}
