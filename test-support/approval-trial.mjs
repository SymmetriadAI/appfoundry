import { buildTrials } from '../lib/web-trials.mjs';

export const op = (action, role, name, value = '', pageId = 'queue') => ({ action, role, name, value, pageId, within: [] });

export function approvalTrial() {
  const catalog = { version: 1, pages: [{ id: 'queue', platform: 'web', surface: 'product',
    route: '/queue', title: 'Revision queue', flowIds: ['approve'], primaryAction: 'Approve' }] };
  const task = { id: 'approve', actor: 'editor', entry: 'Review the revision', goal: 'The selected revision is approved',
    steps: ['Approve a revision'], pageIds: ['queue'], roles: ['operate'], featureIds: ['approve-photo'],
    resources: ['photo'], journeyIds: [] };
  const contract = { id: 'approve-photo', title: 'Approve a photo', kind: 'action', entity: 'photo', pageId: 'queue',
    route: '/queue', access: { editor: 'allow', viewer: 'deny' }, effects: { photo: 'write' } };
  const plan = { version: 1, inputs: '1'.repeat(64), runId: 'studio', tasks: [task], contracts: [contract],
    groups: [{ id: task.id, taskIds: [task.id], roles: task.roles, pageIds: task.pageIds, journeyIds: [] }],
    resources: [{ id: 'photo', writers: [contract.id], consumers: [task.id] }], journeys: [], transfers: [] };
  const proposal = { taskId: task.id, setup: 'Two pending revisions', locale: 'en', route: '/queue',
    record: { feature: contract.id, target: 'b', nextState: 'approved',
      items: ['A', 'B'].map(label => ({ key: label.toLowerCase(), label, state: 'pending' })) },
    steps: [op('click', 'button', 'Approve B'), op('text', 'status', 'Pending', '1')] };
  const trials = buildTrials(plan, catalog, [proposal]);
  return { catalog, plan, task, proposal, contract, trials, trial: trials.trials[0] };
}
