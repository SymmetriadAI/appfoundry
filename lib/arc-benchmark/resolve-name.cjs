// Copied alongside a diagnostic suite. This module only reads Playwright locators.
const assert = require('node:assert/strict');

const visible = locator => locator.filter({ visible: true });

async function resolveName(rules, info, { scope, container, name, original, lookup }) {
  const rule = rules.find(item => item.scope === scope && item.name === name);
  if (!rule) return name;
  const primary = visible(original);
  if (await primary.count()) return name;

  const target = visible(container.getByRole(rule.role, { name: rule.alias, exact: true }));
  // Wait for hydration. Multiple candidates stay a strict locator failure.
  await primary.or(target).waitFor({ state: 'visible' });
  if (await primary.count()) return name;
  assert.equal(await visible(container).count(), 1, 'Ambiguous alias scope: ' + rule.id);
  assert.equal(await target.count(), 1, 'Ambiguous alias target: ' + rule.id);
  const effective = lookup(rule.alias);
  assert.equal(await effective.count(), 1, 'Ambiguous upstream locator: ' + rule.id);
  assert.equal(await target.and(effective).count(), 1, 'Alias resolves to a different control: ' + rule.id);
  info.annotations.push({ type: 'appfoundry-name', description: rule.id });
  return rule.alias;
}

// One selected calendar day, local to this page. Never infer a date from
// a row, choose the latest when several are possible, or edit the DOM.
function historyLookup(rule, action, region, info) {
  const dates = new WeakMap(), scopes = new WeakSet();
  const formatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    remember(page, iso) {
      const day = new Date(iso + 'T00:00:00Z');
      assert(/^\d{4}-\d\d-\d\d$/.test(iso) && Number.isFinite(day.getTime()) &&
        day.toISOString().slice(0, 10) === iso, 'Invalid selected calendar date');
      dates.set(page, !dates.has(page) || dates.get(page) === iso ? iso : null);
    },
    region(scope, name) {
      const area = region(scope, name);
      if (name === rule.scope) scopes.add(area);
      return area;
    },
    action(area, name) {
      const original = action(area, name);
      if (!scopes.has(area) || typeof name !== 'string' || !name.trim()) return original;
      const page = area.page();
      const iso = dates.get(page);
      if (!iso) return original;
      const day = formatter.format(new Date(iso + 'T00:00:00Z'));
      const full = name + ' ' + day;
      const text = new RegExp('^\\s*' + escape(name) + '\\s*' + escape(day) + '\\s*$');
      // Evaluate the guards on each lookup so hydration cannot leave a
      // stale choice. Multiple full matches remain a strict failure.
      const guard = page.locator('body').filter({ hasNot: area.nth(1) }).filter({ hasNot: original });
      const scope = guard.getByRole('region', { name: rule.scope, exact: true }).and(area);
      const stamp = page.locator('time[datetime="' + iso + '"]').filter({ visible: true })
        .and(page.getByText(day, { exact: true }));
      const alternative = scope.getByRole('listitem').getByRole(rule.role, { name: full, exact: true })
        .filter({ visible: true, has: stamp, hasNot: page.locator('time').nth(1), hasText: text });
      info().annotations.push({ type: 'appfoundry-lookup', description: rule.id });
      return original.or(alternative);
    },
  };
}

module.exports = { resolveName, historyLookup };
