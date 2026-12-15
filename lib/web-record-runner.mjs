// Executed by the frozen worker. Values, rendered names and URLs are local
// to this replay. Never substitute application IDs, array offsets or CSS.
import { assertAbsent, localizeEntry, uniqueVisible } from './feature-probe.mjs';
import { readValue } from './web-observations.mjs';

const timeout = 5000;
const clean = text => text.trim().replace(/\s+/gu, ' ');

function fail(observation) {
  throw Object.assign(new Error('Record check failed'), { observation });
}

function caption(iso, format, locale) {
  if (format === 'iso') return iso;
  const options = format === 'short-weekday' ? { month: 'short', weekday: 'short' } : { month: format };
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale,
    { ...options, year: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
}

function resolveItem({ id, role, name, dateDescription }, captures, locale) {
  let day;
  const key = [];
  const label = clean(name.map(part => {
    if (typeof part === 'string') return part;
    const value = captures.get(part.capture);
    if (typeof value !== 'string' || !value.trim()) fail('unreadable');
    key.push(clean(value));
    if (part.label) {
      // The row may omit a picker code. The source must prove its exact
      // label and the destination comparison still uses the complete value.
      const match = /^(.+) \([A-Za-z0-9-]{1,16}\)$/.exec(value);
      if (!match || match[1] !== part.label) fail('mismatch');
      return part.label;
    }
    if (!part.format) return value;
    day = value;
    return caption(day, part.format, locale);
  }).join(''));
  let description;
  if (dateDescription) {
    const iso = captures.get(dateDescription.capture);
    if (!/^\d{4}-\d\d-\d\d$/.test(iso)) fail('unreadable');
    key.push(iso);
    description = { iso, text: caption(iso, dateDescription.format, locale) };
  }
  return { id, role, label, day, description, key: JSON.stringify(key) };
}

// A visible date next to a short action name can identify a row only
// when it is also that action's own accessible description. A matching
// date elsewhere, a broken ID reference or a hidden copy cannot qualify.
async function verifyDescription(row, action, expected, locale) {
  if (await readValue(row, { read: 'date' }, locale) !== expected.iso) fail('mismatch');
  const valid = await action.evaluate((node, text) => {
    const id = node.getAttribute('aria-describedby')?.trim();
    if (!id || /\s/u.test(id)) return false;
    const stamp = node.ownerDocument.getElementById(id);
    const scope = 'li, [role="listitem"]';
    return stamp?.matches('time') && stamp.closest(scope) === node.closest(scope) && !node.contains(stamp) &&
      !stamp.closest('[aria-hidden="true"]') &&
      node.ownerDocument.querySelectorAll('#' + globalThis.CSS.escape(id)).length === 1 &&
      stamp.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && stamp.getClientRects().length > 0 &&
      stamp.innerText.trim().replace(/\s+/gu, ' ') === text;
  }, clean(expected.text), { timeout });
  if (!valid) fail('mismatch');
}

// A collection is a named, visible scope with semantic list items. Match
// inside each item and verify both its accessible and displayed identity.
// Re-resolve the full collection before acting to catch changes since read.
async function inspect(control, snapshot, captures, locale, selected) {
  const { items, match, empty } = snapshot;
  const page = control.page();
  const rows = control.getByRole('listitem');
  const visible = role => control.getByRole(role, { includeHidden: true }).filter({ visible: true });
  const count = () => rows.or(visible('listitem')).count();
  if (!items.length) {
    const message = control.getByText(empty, { exact: true });
    await message.first().waitFor({ timeout }).catch(() => {});
    if (await count() || await visible('button').or(visible('link')).count()) fail('unexpected-visible');
    if (!await message.count()) fail('empty-message');
    await uniqueVisible(message, 'empty message');
    if (await readValue(message, { read: 'text' }, locale) !== clean(empty)) fail('empty-message');
    return;
  }
  const values = items.map(item => resolveItem(item, captures, locale));
  if (snapshot.differBy) {
    const [left, right] = items;
    const parts = item => item.dateDescription ? [...item.name, item.dateDescription] : item.name;
    const rightParts = parts(right);
    for (const [i, part] of parts(left).entries()) {
      if (typeof part === 'string') continue;
      const other = rightParts[i].capture;
      const changed = captures.get(part.capture) !== captures.get(other);
      if (changed !== (part.capture === snapshot.differBy[0] && other === snapshot.differBy[1])) {
        fail('record-difference');
      }
    }
  }
  if (new Set(values.map(v => v.key)).size !== items.length ||
      new Set(values.map(v => JSON.stringify([v.label, v.description?.iso]))).size !== items.length) fail('ambiguous');
  let found, namedRows;
  for (const [index, { id, role, label, day, description }] of values.entries()) {
    const byName = { name: label, exact: true };
    const dated = list => description
      ? list.filter({ has: page.locator('time[datetime="' + description.iso + '"]').filter({ visible: true }) }) : list;
    const row = dated(rows).filter({ has: page.getByRole(role, byName) });
    await row.first().waitFor({ timeout }).catch(() => {});
    await uniqueVisible(row, 'record');
    const action = row.getByRole(role, byName);
    await uniqueVisible(action, 'record action');
    const scope = description ? dated(visible('listitem')) : control;
    const visibleCopies = scope.getByRole(role, { ...byName, includeHidden: true }).filter({ visible: true });
    if (await action.or(visibleCopies).count() !== 1) fail('ambiguous');
    if (!await action.isEnabled()) fail('disabled');
    if (await readValue(action, { read: 'text' }, locale) !== label ||
        day && await readValue(action, { read: 'date' }, locale) !== day) fail('mismatch');
    if (description) await verifyDescription(row, action, description, locale);
    namedRows = namedRows ? namedRows.or(row) : row;
    // Position checks never select the action. Two expected identities
    // cannot be supplied by two actions inside the same record.
    if (match === 'ordered' && !await rows.nth(index).and(row).count()) fail('record-order');
    if (id === selected) found = { row, action };
  }
  if (await namedRows.count() !== items.length) fail('ambiguous');
  if (match !== 'contains' && await count() !== items.length) fail('record-set');
  return found;
}

export async function checkRecords(control, step, previous, captures, locale) {
  if (step.action === 'records') return inspect(control, step, captures, locale);
  const { row, action } = await inspect(control, previous, captures, locale, step.record);
  if (step.action === 'removeRecord') {
    const remove = row.getByRole('button', { name: step.button, exact: true });
    await uniqueVisible(remove, 'remove action');
    if (await remove.and(action).count()) fail('ambiguous');
    if (!await remove.isEnabled()) fail('disabled');
    await remove.click({ timeout });
    return;
  }
  if (step.fresh) await assertAbsent(control.page(), localizeEntry(step.fresh, locale));
  await action.click({ timeout });
}

export async function reloadDocument(page) {
  const url = page.url();
  try {
    const response = await page.reload({ timeout, waitUntil: 'domcontentloaded' });
    if (response?.ok() && !response.request().redirectedFrom() && page.url() === url &&
      await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type === 'reload')) return url;
  } catch {
    // Navigation exceptions may contain a URL or a response body.
  }
  fail('reload-failed');
}
