import { assert, describes, isRecord, isSlug, paths } from './stage-files.mjs';

export const slicePlanning = 'When both Web product and landing pages are in scope, plan the product first. On each landing page declare productSlice:{pageId,region,proof} identifying a Web product page, one of its regions and the concrete result a visitor can inspect. Prefer one useful interaction with public example data. If a slice would be inappropriate, unsafe or outside scope, use productSlice:{reason} with a specific explanation. Never invent another surface. For incremental changes preserve existing links. Add, move or remove a shared view only when changedPageIds includes all affected pages still in the catalog.';

export function productSlices(pages, requirePlan = false) {
  const products = pages.filter(p => p.platform === 'web' && p.surface === 'product');
  const slices = [];
  for (const page of pages) {
    const plan = page.productSlice;
    const landing = page.platform === 'web' && page.surface === 'landing';
    if (plan === undefined && !(requirePlan && products.length && landing)) continue;
    assert(landing && isRecord(plan) && isSlug(page.id), page.id + ' needs a landing productSlice plan or an explicit reason.');
    if (Object.hasOwn(plan, 'reason')) {
      assert(Object.keys(plan).length === 1 && describes(plan.reason), page.id + ' needs only a productSlice reason.');
      continue;
    }
    const owner = products.find(p => p.id === plan.pageId);
    assert(isSlug(plan.pageId) && isSlug(plan.region) && owner?.regions?.some(r => r.id === plan.region) && describes(plan.proof),
      page.id + ' productSlice must cite a Web product page, its actual region and the result to demonstrate.');
    const name = 'ProductSlice-' + page.id;
    slices.push({ landing: page.id, product: owner.id, region: plan.region, proof: plan.proof,
      name, source: paths.prototype + '/' + name + '.jsx', specifier: './' + name + '.jsx' });
  }
  return slices;
}

export const forPage = (slices, id) => slices.filter(s => s.landing === id || s.product === id);

// Both importers must be editable when a view moves. Unrelated changes to
// either page can keep using the approved shared file as-is.
export function checkSliceScope(previousPages, catalog) {
  const current = new Map(catalog.pages.map(p => [p.id, p]));
  const changed = new Set(catalog.changedPageIds);
  for (const id of new Set([...previousPages.keys(), ...current.keys()])) {
    const before = previousPages.get(id)?.productSlice;
    const after = current.get(id)?.productSlice;
    if (before?.pageId === after?.pageId && before?.region === after?.region) continue;
    for (const affected of [id, before?.pageId, after?.pageId]) {
      assert(!current.has(affected) || changed.has(affected),
        'Include ' + affected + ' in changedPageIds to update the shared productSlice for ' + id + '.');
    }
  }
}

export const sliceAuthoring = 'The listed shared modules are the sole exception to the page-only rule. Implement the actual product region first. Extract its reusable view into source with a default React component and import its exact specifier from BOTH listed pages. Render a single visible root with data-af-slice="<landing id>" inside the specified product region and in the public demonstration. The shared module may import only the allowed packages. Pass localized values and handlers via props. On the public page use public examples and isolated local actions only. Never import a workspace, access private storage, or connect this demonstration to live writes. Keep it functional in both languages. Use the shared stylesheet.';

export async function checkSlice(page, slice, id) {
  const selector = (id === slice.product ? '[data-af-region="' + slice.region + '"] ' : '') +
    '[data-af-slice="' + slice.landing + '"]';
  const visible = await page.locator(selector).evaluateAll((nodes, key) => {
    const [node] = nodes;
    return nodes.length === 1 && node.ownerDocument.documentElement.hasAttribute('data-mounted-' + key) &&
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0 &&
      Boolean(node.innerText?.trim() || node.querySelector('img, svg, canvas'));
  }, slice.landing);
  assert(visible, id + ' must visibly render the shared ' + slice.name + ' in ' + selector);
}
