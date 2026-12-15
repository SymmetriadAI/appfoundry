// Copied verbatim into the frozen workspace. No browser library dependency.
// Only declared IDs and tags leave the page, never concrete URLs or user data.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export function matchesRoute(route, actual) {
  const target = new URL(route, 'https://app.invalid');
  const url = new URL(actual);
  if (!['http:', 'https:', 'file:'].includes(url.protocol) || target.origin !== 'https://app.invalid') return false;
  const match = (pattern, value) => /^:[a-zA-Z][\w-]*$/.test(pattern) ? Boolean(value) : pattern === value;
  const segments = value => value.replace(/\/$/, '').split('/');
  const expected = segments(target.pathname);
  // A local file build may use index.html as its root.
  const observed = segments(url.protocol === 'file:' && url.pathname.endsWith('/index.html') ? '/' : url.pathname);
  return expected.length === observed.length && expected.every((part, i) => match(part, observed[i])) &&
    [...target.searchParams].every(([key, value]) => match(value, url.searchParams.get(key))) &&
    (!target.hash || url.hash === target.hash);
}

function named(scope, { role, name }) {
  return scope.getByRole(role, name ? { name, exact: true } : {});
}

export async function uniqueVisible(locator, label) {
  const count = await locator.count();
  if (count !== 1) throw Object.assign(new Error(label + ' expected one match, found ' + count),
    { observation: count ? 'ambiguous' : 'not-found' });
  if (!await locator.isVisible() ||
      !await locator.evaluate(node => !node.checkVisibility || node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) {
    throw Object.assign(new Error(label + ' must be visible'), { observation: 'hidden' });
  }
}

async function readField(root, field, label) {
  const locator = named(root, field);
  await uniqueVisible(locator, label);
  const value = await locator.evaluate((node, read) => {
    if (node.matches('input[type=password]')) return null;
    return read === 'text' ? node.innerText : node.value;
  }, field.read);
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' has no observable value');
  return value.trim().replace(/\s+/gu, ' ');
}

export async function followEntry(page, contract, { scopes, control, bindings }) {
  const { id, transfer, destination } = contract;
  const before = new Map();
  for (const { key, from } of transfer.carry) {
    const value = await readField(scopes[from.depth ?? scopes.length - 1], from, id + ' source ' + key);
    if (bindings.has(key) && bindings.get(key) !== value) throw new Error(id + ' selected record mismatch: ' + key);
    before.set(key, value);
  }
  const origin = new URL(page.url()).origin;
  await control.click({ timeout: 5000 });
  const arrived = url => url.origin === origin && matchesRoute(destination.route, url.href);
  await page.waitForURL(arrived, { timeout: 5000, waitUntil: 'commit' }).catch(() => {
    throw new Error(id + ' wrong destination route');
  });
  // IDs are validated slugs. Scope observations to the newly visible feature,
  // so a stale copy elsewhere on the page cannot satisfy a transfer.
  const result = page.locator('[data-af-feature="' + transfer.feature + '"][data-af-state="' + transfer.state + '"]:visible');
  await result.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {
    throw new Error(id + ' missing or ambiguous destination feature');
  });
  await uniqueVisible(result, id + ' destination');
  const belongs = () => result.evaluate((node, pageId) =>
    node.closest('[data-af-page]')?.getAttribute('data-af-page') === pageId, destination.pageId);
  if (!await belongs()) throw new Error(id + ' wrong destination page');
  for (const { key, to } of transfer.carry) {
    const value = await readField(result, to, id + ' destination ' + key);
    if (before.get(key) !== value) throw Object.assign(new Error(id + ' changed field: ' + key),
      { observation: 'transfer-mismatch' });
  }
  if (!arrived(new URL(page.url())) || !await belongs()) throw new Error(id + ' destination changed during observation');
}

// Resolve each accessibility scope independently. The named control must be
// the exact node carrying the observed state. Never persist field values.
export function localizeEntry(contract, locale) {
  const translate = item => item.names?.[locale] ? { ...item, name: item.names[locale] } : item;
  const result = { ...translate(contract) };
  if (contract.absent) result.absent = contract.absent.map(control => localizeEntry(control, locale));
  if (contract.within) result.within = [contract.within].flat().map(translate);
  if (contract.transfer) result.transfer = { ...contract.transfer, carry: contract.transfer.carry.map(field =>
    ({ ...field, from: translate(field.from), to: translate(field.to) })) };
  return result;
}

async function resolveEntry(page, contract, parameters, wait) {
  const { id, within, transfer } = contract;
  const bindings = new Map();
  function bind(item) {
    if (!transfer || !item.name) return item;
    const name = item.name.replace(/\$\{([a-z0-9-]+)\}/g, (_, key) => {
      const value = Object.hasOwn(parameters, key) && parameters[key];
      if (typeof value !== 'string' || !value.trim() || !transfer.carry.some(f => f.key === key)) {
        throw new Error(id + ' invalid record parameter: ' + key);
      }
      bindings.set(key, value);
      return value;
    });
    return { role: item.role, name };
  }
  const scopes = [page];
  for (const region of [within ?? []].flat()) {
    const scope = named(scopes.at(-1), bind(region));
    if (wait) await scope.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    await uniqueVisible(scope, id + ' scope ' + scopes.length);
    scopes.push(scope);
  }
  const control = named(scopes.at(-1), bind(contract));
  return { scopes, control, bindings };
}

export async function locateEntry(page, contract, parameters = {}, wait = false, clicked) {
  const { id } = contract;
  const found = await resolveEntry(page, contract, parameters, wait);
  const { control } = found;
  if (wait) await control.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  await uniqueVisible(control, id + ' ' + contract.role);
  if (!await control.isEnabled()) throw Object.assign(new Error(id + ' entry must be enabled'), { observation: 'disabled' });
  for (const [index, other] of (contract.absent ?? []).entries()) {
    await assertAbsent(page, other, id + ' absence ' + (index + 1), Boolean(clicked) && clicked === other.id);
  }
  return found;
}

export async function assertAbsent(page, other, label = 'destination', disappearing = false) {
  const absent = await resolveEntry(page, other, {}, false);
  // aria-hidden can remove a visible result from the accessibility tree.
  // Check both projections of this exact role/name in the verified scope.
  const visible = absent.scopes.at(-1).getByRole(other.role,
    { name: other.name, exact: true, includeHidden: true }).filter({ visible: true });
  const matches = absent.control.or(visible);
  // A clicked control may disappear only after an asynchronous write.
  // Never wait away a stale initial state or a pre-existing destination.
  if (disappearing) await matches.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  const count = await matches.count();
  if (count) {
    const failure = new Error(label + ' expected zero matches, found ' + count);
    failure.absent = other.key;
    failure.observation = 'unexpected-visible';
    throw failure;
  }
}

export async function checkEntry(page, contract, marker, parameters = {}) {
  const { id, transfer } = contract;
  if (!matchesRoute(contract.route, page.url())) throw new Error(id + ' wrong entry route');
  if (contract.names || [contract.within ?? []].flat().some(a => a.names) || transfer?.carry.some(f => f.from.names || f.to.names)) {
    const lang = await page.locator('html').getAttribute('lang') ?? '';
    contract = localizeEntry(contract, /^zh\b/i.test(lang) ? 'zh-CN' : 'en');
  }
  const found = await locateEntry(page, contract, parameters);
  const { control } = found;
  if (marker && await marker.and(control).count() !== 1) throw new Error(id + ' marker is not the agreed control');
  if (transfer) await followEntry(page, contract, found);
  return id;
}

export async function observeFeature(rows, caseId, locator, entryCases = [], parameters = {}) {
  await locator.waitFor({ state: 'visible' });
  const observed = await locator.evaluate(async node => {
    const visible = element => element.isConnected && element.getClientRects().length > 0 &&
      (!element.checkVisibility || element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    // Playwright considers an element at opacity zero visible during its entry transition.
    const view = node.ownerDocument.defaultView;
    if (!visible(node)) {
      await new Promise(resolve => {
        const timer = view.setTimeout(finish, 2000);
        let frame = view.requestAnimationFrame(check);
        function finish() {
          view.cancelAnimationFrame(frame);
          view.clearTimeout(timer);
          resolve();
        }
        function check() {
          if (!node.isConnected || visible(node)) finish();
          else frame = view.requestAnimationFrame(check);
        }
      });
    }
    const feature = element => ({
      pageId: element.closest('[data-af-page]')?.getAttribute('data-af-page'),
      id: element.getAttribute('data-af-feature'), state: element.getAttribute('data-af-state'),
    });
    return {
      ...feature(node), url: node.ownerDocument.location.href, tag: node.localName, visible: visible(node),
      markers: [...node.ownerDocument.querySelectorAll('[data-af-feature]')].filter(visible).map(feature),
    };
  });
  const { id, state, pageId, tag } = observed;
  const row = rows.find(r => r.platform === 'web' && r.id === id && r.caseIds.includes(caseId));
  if (!observed.visible) throw new Error('Feature remained invisible in ' + caseId);
  if (!row?.page || row.page.id !== pageId || !row.page.states.includes(state) ||
    !matchesRoute(row.page.route, observed.url) || !/^[a-z][a-z0-9-]{0,63}$/.test(tag)) {
    throw new Error('Expected a visible feature on the agreed route, page and state for ' + caseId);
  }
  const web = new Map(rows.filter(r => r.platform === 'web').map(r => [r.id, r.page]));
  for (const marker of observed.markers) {
    const page = web.get(marker.id);
    if (!page || marker.pageId !== page.id || !page.states.includes(marker.state) || !matchesRoute(page.route, observed.url)) {
      throw new Error('Unmapped visible feature, page or state while checking ' + caseId);
    }
  }
  const entries = entryCases.filter(entry => entry.feature === id && entry.state === state);
  // Companion controls must be checked before leaving the source page.
  for (const entry of entries.filter(e => !e.transfer)) {
    await checkEntry(locator.page(), entry, entry.companion ? undefined : locator);
  }
  for (const entry of entries.filter(e => e.transfer)) await checkEntry(locator.page(), entry, locator, parameters);
  const entryIds = entries.map(entry => entry.id);
  return { caseId, id, state, pageId, tag, route: row.page.route, ...(entryIds.length && { entryIds }) };
}

export async function recordFeature(caseId, locator, parameters) {
  const { rows, entryCases } = JSON.parse(await readFile(new URL('requirements.json', import.meta.url), 'utf8'));
  const observation = await observeFeature(rows, caseId, locator, entryCases, parameters);
  const directory = new URL('../test-results/appfoundry/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('feature-' + observation.id + '.' + observation.state + '.json', directory),
    JSON.stringify(observation));
}
