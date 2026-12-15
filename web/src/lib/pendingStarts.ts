import { efforts, markets, type Start } from './control';

type PendingStart = Start & { requestId: string };
const storageKey = 'appfoundry.pending-starts.v1';

export function startKey(request: Start) {
  const models = Object.entries(request.models).sort(([a], [b]) => a.localeCompare(b))
    .map(([id, value]) => [id, value.model, value.effort]);
  return JSON.stringify([request.mode, request.title, request.idea, [...request.platforms].sort(),
    request.repoPath, request.maxRepairs, models, request.reviewGates?.slice().sort(), request.market]);
}

function isPendingStart(value: Partial<PendingStart> | null): value is PendingStart {
  return value?.action === 'start' && typeof value.requestId === 'string' &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value.requestId) &&
    (value.mode === 'new' || value.mode === 'incremental') &&
    (value.market === undefined || markets.includes(value.market)) &&
    !('workflow' in value) && !('directBuild' in value) &&
    typeof value.title === 'string' && typeof value.idea === 'string' &&
    (value.repoPath === undefined || typeof value.repoPath === 'string') &&
    (value.maxRepairs === undefined || Number.isInteger(value.maxRepairs)) &&
    Array.isArray(value.platforms) && value.platforms.length > 0 &&
    value.platforms.every(platform => platform === 'web' || platform === 'mobile') &&
    (value.reviewGates === undefined || (Array.isArray(value.reviewGates) && value.reviewGates.length > 0 &&
      new Set(value.reviewGates).size === value.reviewGates.length &&
      value.reviewGates.every(gate => gate === 'prototype' || (gate === 'direction' && value.mode === 'new' && value.platforms?.includes('web'))))) &&
    !!value.models && typeof value.models === 'object' && !Array.isArray(value.models) &&
    Object.values(value.models).every(model => typeof model?.model === 'string' && efforts.includes(model.effort));
}

export function readPendingStarts() {
  const requests = new Map<string, PendingStart>();
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(stored)) {
      for (const item of stored) if (isPendingStart(item)) requests.set(startKey(item), item);
    }
  } catch { /* A tab without session storage can still retry in memory. */ }
  return requests;
}

export function persistPendingStarts(requests: Map<string, PendingStart>) {
  try {
    if (requests.size) sessionStorage.setItem(storageKey, JSON.stringify([...requests.values()]));
    else sessionStorage.removeItem(storageKey);
    return true;
  } catch { return false; }
}
