import assert from 'node:assert/strict';
import test from 'node:test';
import { materializeBrief, normalizeConfirmedSpec } from '../lib/confirmed-spec.mjs';

const user = { id: 'reader', name: 'Reader', needs: ['Find orders'] };
const web = {
  id: 'lookup-web', platform: 'web', audienceId: user.id,
  trigger: 'Open the dashboard', steps: ['Search by number'],
  success: 'The matching order is visible', edgeCases: ['No match'],
};
const mobile = { ...web, id: 'lookup-app', platform: 'mobile', steps: ['Tap order history'] };
const mobileSearch = { ...mobile, id: 'search-app' };
const productMarkdown = '# Product\n\nConfirm searchable orders on mobile.\n';
const original = { version: 1, audiences: [user], flows: [web, mobile] };
const webRun = { mode: 'new', platforms: ['web'] };
const incremental = { mode: 'incremental', platforms: ['mobile'] };
const delta = {
  version: 1, audiences: [], flows: [mobileSearch], changedFlowIds: ['search-app'],
};

test('confirmed new-project specifications retain Markdown and canonicalize the brief', () => {
  const input = {
    productMarkdown,
    brief: { ...original, flows: [{ ...web, ignored: true }], ignored: true },
  };
  const accepted = normalizeConfirmedSpec(input, webRun);
  assert.deepEqual(accepted, {
    revision: 1, productMarkdown, brief: { version: 1, audiences: [user], flows: [web] },
  });
  assert.equal(normalizeConfirmedSpec({ ...input, revision: 3 }, webRun).revision, 3);
  assert.throws(() => normalizeConfirmedSpec({ ...input, revision: 0 }, webRun), /修订号/);
  assert.throws(() => normalizeConfirmedSpec({ ...input, productMarkdown: ' ' }, webRun), /Markdown/);
  assert.throws(() => normalizeConfirmedSpec(input, { ...webRun, platforms: ['web', 'mobile'] }), /mobile user flow/);
});

test('confirmed spec limits apply to UTF-8 bytes for each document', () => {
  const brief = { version: 1, audiences: [user], flows: [web] };
  assert.throws(() => normalizeConfirmedSpec({ brief, productMarkdown: '你'.repeat(14_000) }, webRun), /正文不能超过 40 KiB/);
  const largeBrief = { ...brief, flows: [{ ...web, success: '你'.repeat(14_000) }] };
  assert.throws(() => normalizeConfirmedSpec({ brief: largeBrief, productMarkdown }, webRun), /结构化产品规格不能超过 40 KiB/);
});

test('an incremental specification can supply only affected flows and reuse existing audiences', () => {
  const normalized = normalizeConfirmedSpec({ productMarkdown, brief: delta }, incremental);
  const baseBrief = { ...original, flows: [{ ...web, existingAnnotation: 'keep' }, mobile] };
  assert.deepEqual(materializeBrief(normalized.brief, baseBrief, incremental), {
    ...baseBrief,
    flows: [...baseBrief.flows, mobileSearch],
    changedFlowIds: ['search-app'],
  });
  assert.throws(() => materializeBrief(normalized.brief, null, incremental), /Audiences must be a non-empty array/);
  const styleOnly = { ...delta, flows: [], changedFlowIds: [] };
  assert.deepEqual(materializeBrief(
    normalizeConfirmedSpec({ productMarkdown, brief: styleOnly }, incremental).brief,
    original,
    incremental,
  ), { ...original, changedFlowIds: [] });
});

test('incremental materialization rejects hidden changes to flows and shared audiences', () => {
  const hiddenFlow = { ...delta, flows: [{ ...web, steps: ['Remove search'] }, ...delta.flows] };
  const hiddenAddition = { ...delta, flows: [mobileSearch, { ...mobile, id: 'unlisted-app' }] };
  const orgChanged = { ...delta, audiences: [{ ...user, needs: ['Close orders'] }] };
  for (const brief of [hiddenFlow, hiddenAddition]) {
    const normalized = normalizeConfirmedSpec({ productMarkdown, brief }, incremental);
    assert.throws(() => materializeBrief(normalized.brief, original, incremental), /changedFlowIds/);
  }
  const normalized = normalizeConfirmedSpec({ productMarkdown, brief: orgChanged }, incremental);
  assert.throws(() => materializeBrief(normalized.brief, original, incremental), /本次变更的专用范围/);

  const moved = { ...delta, flows: [{ ...mobile, id: web.id }], changedFlowIds: [web.id] };
  const movedSpec = normalizeConfirmedSpec({ productMarkdown, brief: moved }, incremental);
  assert.throws(() => materializeBrief(movedSpec.brief, original, incremental), /平台不能变更/);
});
