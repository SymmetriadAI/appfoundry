import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { CURRENT_PROTOCOL_VERSION } from '../../lib/catalog.mjs';
import { createController } from '../../lib/engine.mjs';
import { exercise } from '../../lib/scenario-runner.mjs';
import { searchPlan, searchSpec } from './search-spec.mjs';

// Reuse this check in the full browser suite without opening a second browser.
export async function exerciseSearchHistory(page, brand, task) {
  const rows = page.locator('.task-cases li');
  const search = page.getByRole('searchbox');
  const modal = page.getByRole('dialog');
  const request = searchSpec();
  const review = await createController().assess_requirements(request);
  assert(review.readyForReview);
  const plan = searchPlan({ ...request, mode: 'new', protocolVersion: CURRENT_PROTOCOL_VERSION }, review.preparedBrief);
  const matches = plan.scenarios.filter(s => s.rules?.includes('flow:search-restore-context'));
  assert.equal(matches.length, 1);
  const [scenario] = matches;
  assert.equal(scenario.layer, 'web-e2e');
  const ids = () => rows.evaluateAll(items => items.map(item => item.id).sort());
  // Multi-term search includes the Raycast integration with Linear. An exact
  // brand query above and the command-palette query have different results.
  const expectedIds = ['case-' + task.id, 'case-raycast-launcher-search-actions'];
  const session = {
    async given(action) {
      if (action === 'combine-query-filter') {
        await search.fill('Linear');
        assert.equal(await rows.count(), brand.cases.length);
        await page.getByRole('link', { name: '网页设计', exact: true }).click();
        await search.fill('Linear');
        assert.deepEqual(await ids(), brand.cases.filter(item => item.surface === 'product').map(c => 'case-' + c.id).sort());
        await search.fill('Linear 命令面板');
        assert.deepEqual(await ids(), expectedIds);
      } else {
        assert.equal(action, 'open-matching-detail');
        await rows.getByRole('button', { name: new RegExp(task.task) }).press('Enter');
        await modal.waitFor();
        const params = new URL(page.url()).searchParams;
        assert.equal(params.get('surface'), 'product');
        assert.equal(params.get('case'), task.id);
      }
      return true;
    },
    async step({ event }) {
      assert.equal(event, 'reload-search-detail');
      await page.reload();
      await modal.waitFor();
      const params = new URL(page.url()).searchParams;
      const visible = await ids();
      return { locator: modal, outcome: 'accept', effects: {}, facts: {
        'query-restored': await page.locator('#style-search').inputValue() === 'Linear 命令面板',
        'filter-restored': params.get('surface') === 'product',
        'same-detail': params.get('case') === task.id && await modal.locator('.review-question').innerText() === task.reviewCheck,
        'exact-results': visible.length === expectedIds.length && visible.every((id, i) => id === expectedIds[i]),
      } };
    },
    // The surrounding localized checks continue in the same page and own teardown.
    close() {},
  };
  await exercise({ open: () => session }, plan, scenario);
}

// Run independently after building the workbench.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { test } = await import('node:test');
  const { browserPage, serveBuild, success, workbench } = await import('../../web/tests/browser-harness.mjs');
  const { default: { benchmarks } } = await import('../../docs/design-guidelines/reference-library.json', { with: { type: 'json' } });
  test('restore the approved search history after a detail reload', async t => {
    const host = await serveBuild();
    t.after(() => host.close());
    const { page } = await browserPage(t, () => success(workbench()), { reducedMotion: 'reduce' });
    await page.goto(host.url + '/design-library.html');
    await page.getByRole('link', { name: '全部任务案例' }).press('Enter');
    const brand = benchmarks.find(item => item.id === 'linear-app');
    const task = brand.cases.find(item => item.id === 'linear-app-command-palette');
    await exerciseSearchHistory(page, brand, task);
  });
}
