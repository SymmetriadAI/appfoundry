// The worker copies this module and feature-probe into the frozen project.
// Only the session setup is supplied by the app. Never log field values.
import { followEntry, localizeEntry, locateEntry, matchesRoute, uniqueVisible } from './feature-probe.mjs';

const timeout = 5000;

// Playwright evaluates "has" relative to each candidate. Starting its
// locator at an outer region would require that region inside every row.
// Keep the result lazy and strict so duplicates remain observable.
export function rowWithText(rows, label) {
  if (typeof label !== 'string' || !label.trim()) throw new Error('Expected a nonempty row label');
  return rows.filter({ has: rows.page().getByText(label, { exact: true }) });
}

// For app-authored boundary tests. Frozen journeys never install a route.
// Claim one matching request before any await, including under concurrent
// retries. Removing the handler before settling the route can let a write
// through to the server instead of returning the intended failure.
export async function withWebRequest(page, { method, path, query = {}, failure, whilePending, timeoutMs = timeout }, trigger) {
  const origin = new URL(page.url()).origin;
  if (!/^https?:\/\//.test(origin) || typeof method !== 'string' || !/^[A-Z]+$/.test(method) || typeof path !== 'string' ||
      !/^\/(?!\/)[^?#]*$/.test(path) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      typeof trigger !== 'function') throw new Error('Expected an HTTP page, method, pathname, deadline and trigger');
  const simulateFailure = failure !== undefined && whilePending === undefined &&
    Number.isInteger(failure?.status) && failure.status >= 400 && failure.status <= 599;
  const delayRequest = failure === undefined && typeof whilePending === 'function';
  if (!simulateFailure && !delayRequest) throw new Error('Provide one HTTP failure or a whilePending action');
  const params = Object.entries(query);
  const match = url => url.origin === origin && url.pathname === path &&
    params.every(([key, value]) => url.searchParams.get(key) === value);
  const done = Promise.withResolvers();
  let claimed = false;
  let timer;
  const handler = async route => {
    if (!timer || claimed || route.request().method() !== method) return route.fallback();
    claimed = true;
    clearTimeout(timer);
    try {
      if (simulateFailure) await route.fulfill({ status: failure.status, json: failure.json });
      else {
        await whilePending();
        await route.fallback();
      }
      done.resolve();
    } catch (error) {
      await route.abort().catch(() => {});
      done.reject(error);
    }
  };
  await page.route(match, handler);
  try {
    timer = setTimeout(() => done.reject(new Error('Expected browser request was not observed')), timeoutMs);
    const [value] = await Promise.all([Promise.resolve().then(trigger), done.promise]);
    return value;
  } finally {
    clearTimeout(timer);
    timer = undefined;
    if (claimed) await done.promise.catch(() => {});
    await page.unroute(match, handler);
  }
}

export function dateNames(date, locale, instant) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: date.timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(instant);
  const { year, month, day } = Object.fromEntries(parts.map(p => [p.type, Number(p.value)]));
  const selected = new Date(Date.UTC(year, month - 1, day + date.daysFromToday));
  return date.formats.map(format => {
    if (format === 'iso') return selected.toISOString().slice(0, 10);
    const options = format === 'long' ? { month: 'long' } : { month: 'short', weekday: 'short' };
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale,
      { ...options, timeZone: 'UTC', day: 'numeric', year: 'numeric' }).format(selected);
  });
}

async function chooseDate(page, control, date, locale, now) {
  const labels = dateNames(date, locale, now).map(name => name.replace(/[.*+?^$()|[\]\\]/g, '\\$&'));
  const name = new RegExp('^(?:' + labels.join('|') + ')(?=$|[\\s,])');
  await control.click({ timeout });
  const dialog = page.getByRole('dialog').filter({ visible: true });
  await dialog.first().waitFor({ timeout });
  await uniqueVisible(dialog, 'date dialog');
  const day = dialog.getByRole('button', { name }).or(dialog.getByRole('gridcell', { name })).filter({ visible: true });
  await day.first().waitFor({ timeout }).catch(() => {});
  await uniqueVisible(day, 'calendar date');
  if (!await day.isEnabled()) throw new Error('calendar date is disabled');
  await day.click({ timeout });
  await dialog.waitFor({ state: 'hidden', timeout });
  const [iso] = dateNames({ ...date, formats: ['iso'] }, locale, now);
  const displayed = await control.evaluate(node => ({
    text: node.innerText, date: node.querySelector('time')?.dateTime ?? node.getAttribute('datetime'),
  }), undefined, { timeout });
  if (displayed.date !== iso && ![iso, ...dateNames(date, locale, now)].some(s => displayed.text.includes(s))) {
    throw new Error('selected date mismatch');
  }
}

async function act(page, step, found, locale, now, captures) {
  const { control } = found;
  const { action, target } = step;
  switch (action) {
    case 'observe': return;
    case 'capture':
    case 'assert': {
      const { observeWeb } = await import('./web-observations.mjs');
      return observeWeb(control, step, captures, locale);
    }
    case 'click':
      if (target.transfer) return followEntry(page, target, found);
      await control.click({ timeout });
      return;
    case 'fill':
    case 'value':
      if (await control.evaluate(node => node.matches('input[type=password]'))) throw new Error('unsupported field');
      if (action === 'fill') {
        await control.fill(step.value, { timeout });
        // Autocomplete may expand a city to its full name and airport code.
        if (!(await control.inputValue({ timeout })).trim()) throw new Error('field is empty');
      } else if (await control.inputValue({ timeout }) !== step.value) throw new Error('field value mismatch');
      return;
    case 'uncheck':
    case 'check': {
      const expected = action === 'check';
      if (await control.isChecked({ timeout }) !== expected) await control.click({ timeout });
      else if (step.transition || step.toggle) throw new Error('transition was already selected');
      if (await control.isChecked({ timeout }) !== expected) throw new Error(expected ? 'control is not checked' : 'control is still checked');
      return;
    }
    case 'selectDate': return chooseDate(page, control, step.date, locale, now);
    default: throw new Error('unsupported action');
  }
}

// A single-page React preview can only exercise the initial page. Check
// the navigation control there, then stop before the first real navigation.
export async function replayJourney(page, journey, { preview = false, now = new Date(), onCapture } = {}) {
  const { steps, locale } = journey;
  const captures = new Map();
  let reloaded;
  const origin = new URL(page.url()).origin;
  if (!preview && !/^https?:\/\//.test(origin)) throw new Error(journey.id + ' needs an HTTP application');
  for (const [index, step] of steps.entries()) {
    const target = localizeEntry(step.target, locale);
    const prefix = journey.id + ' step ' + (index + 1) + '/' + steps.length + ' ' + step.action + ' ' + target.id;
    let phase = 'route';
    try {
      const matches = url => url.origin === origin && matchesRoute(target.route, url.href);
      if (!preview && !matches(new URL(page.url()))) {
        await page.waitForURL(matches, { timeout, waitUntil: 'commit' });
      }
      phase = 'control';
      const previous = steps[index - 1];
      const clicked = previous?.action === 'click' ? previous.target.id : undefined;
      const found = await locateEntry(page, target, step.parameters, true, clicked);
      if (!preview && !matches(new URL(page.url()))) throw new Error('route changed');
      if (preview && steps[index + 1] && steps[index + 1].target.pageId !== target.pageId) return index + 1;
      phase = 'action';
      if (step.restoredFrom && reloaded !== page.url()) throw new Error('route changed');
      if (step.action === 'reload') {
        const { reloadDocument } = await import('./web-record-runner.mjs');
        reloaded = await reloadDocument(page);
      } else if (['records', 'openRecord', 'removeRecord'].includes(step.action)) {
        const { checkRecords } = await import('./web-record-runner.mjs');
        const before = page.url();
        await checkRecords(found.control, step, steps[index - 1], captures, locale);
        if (step.action === 'openRecord' && !step.fresh) {
          const route = steps[index + 1]?.target.route;
          phase = 'route';
          await page.waitForURL(url => url.href !== before && url.origin === origin && matchesRoute(route, url.href),
            { timeout, waitUntil: 'commit' });
          phase = 'action';
        }
      } else await act(page, { ...step, target }, found, locale, now, captures);
      if (step.action === 'capture') onCapture?.(step.as, captures.get(step.as));
      if (step.restoredFrom && reloaded !== page.url()) throw new Error('route changed');
      if (!preview && index === steps.length - 1 && !matches(new URL(page.url()))) throw new Error('route changed');
    } catch (error) {
      // Playwright errors can include live input values, DOM fragments and URLs.
      const detail = String(error.message).split('\n')[0];
      const safe = detail.match(/absence \d+ expected zero matches, found \d+$|(?:(?:scope \d+|calendar date|date dialog) )?expected one match, found \d+$|must be visible$|must be enabled$|^(?:calendar date is disabled|field is empty|field value mismatch|selected date mismatch|route changed|transition was already selected|control is not checked|control is still checked)$|changed field: [a-z0-9-]+$/);
      const failure = new Error(prefix + ' ' + phase + ' failed' + (safe ? ' — ' + safe[0] : ''));
      failure.journeyStep = index + 1;
      if (['ambiguous', 'not-found', 'hidden', 'disabled', 'transfer-mismatch'].includes(error.observation)) {
        failure.observation = error.observation;
      }
      if (['records', 'openRecord', 'removeRecord', 'reload'].includes(step.action) &&
        ['unexpected-visible', 'record-order', 'record-set', 'record-difference', 'empty-message', 'mismatch', 'unreadable', 'reload-failed'].includes(error.observation)) {
        failure.observation = error.observation;
      }
      if (phase === 'route' || detail === 'route changed') failure.observation = 'wrong-route';
      if (phase === 'control' && error.absent && target.absent?.some(item => item.key === error.absent)) {
        failure.observation = 'unexpected-visible';
        failure.absent = error.absent;
      }
      if (step.read && ['unreadable', 'mismatch'].includes(error.observation)) {
        failure.observation = error.observation;
        failure.message += ' — ' + step.read + ' ' + error.observation;
      }
      throw failure;
    }
  }
  return steps.length;
}

export async function runWebJourney(adapter, journey) {
  if (typeof adapter.openJourney !== 'function') throw new Error('web-e2e.mjs must export openJourney');
  const { route, state } = journey.steps[0].target;
  const session = await adapter.openJourney({ actor: journey.actor, locale: journey.locale, route, state });
  try {
    if (!session?.page || typeof session.close !== 'function') throw new Error('Expected isolated page and close()');
    await replayJourney(session.page, journey);
  } finally {
    await session?.close?.();
  }
}

// The application only seeds the store once. The worker opens a fresh
// browser identity for each actor, including an actor returning later.
export async function runWebHandoff(adapter, paths, { handoff, width }) {
  const { id, entity, legs } = handoff;
  const viewport = { width, height: width === 390 ? 844 : 900 };
  const seen = new Set();
  let workspace, expected, leg = 1, reason = 'session';
  try {
    try {
      workspace = await adapter.openHandoff({ id, entity, viewport: { ...viewport } });
      if (typeof workspace?.close !== 'function') throw Error();
      for (const [i, item] of legs.entries()) {
        leg = i + 1;
        reason = 'session';
        const path = paths.get(item.journey);
        if (path.actor !== item.actor || path.inactive) throw Error();
        const { route, state } = path.steps[0].target;
        const session = await workspace.openActor({ actor: path.actor, locale: path.locale, route, state, viewport: { ...viewport } });
        try {
          const page = session.page;
          const size = page.viewportSize();
          if (typeof session.close !== 'function' || size?.width !== width || size.height !== viewport.height ||
              seen.has(page.context())) throw Error();
          seen.add(page.context());
          reason = 'journey';
          let observed = false;
          await replayJourney(page, path, { onCapture(key, value) {
            if (key !== item.identity) return;
            // Reject a changed selection before a subsequent write can run.
            reason = 'identity';
            if (typeof value !== 'string' || !value.trim() || (i && value !== expected)) throw Error();
            expected = value;
            observed = true;
            reason = 'journey';
          } });
          reason = 'identity';
          if (!observed) throw Error();
          reason = 'cleanup';
        } finally {
          await session?.close?.();
        }
      }
    } finally {
      await workspace?.close?.();
    }
  } catch {
    // Browser and adapter errors may contain live records and session data.
    throw Object.assign(new Error(id + ' handoff failed at leg ' + leg + ' (' + reason + ')'), { leg, reason });
  }
}
