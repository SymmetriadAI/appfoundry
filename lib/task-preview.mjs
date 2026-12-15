import { readFile } from 'node:fs/promises';
import { matchesRoute } from './feature-probe.mjs';
import { forPage } from './product-slices.mjs';
import { openPreviewRecords } from './preview-records.mjs';
import { bundleViews, reactPage } from './react-prototype.mjs';
import { assert, within } from './stage-files.mjs';
import { reachTrialPage } from './web-trial-runner.mjs';

export const previewGuide = [
  'The supplied trials are the initial-data and accessibility contract for both widths. Each Page({locale,setLocale,runtime}) receives an isolated host. Use one real page root data-af-page="<pageId>". Preserve signed journeys and every exact accessible role, name and named ancestor, including on narrow screens. A text-only target needs its own exact visible text node. No invisible copies or test selectors.',
  'The host does not parse setup or supply records for record:null. Implement the described initial data as overridable sample defaults in the model, including the exact item labels, counts and states, replacing conflicting illustrative copy. Share the same defaults across related pages. Keep each actor isolated. Derive outcomes from real actions and maintain state across locale changes. Never embed trial operations, IDs or expected answers.',
  'runtime.actor is the current actor. runtime.navigate(pageId, concreteRelativePath) switches pages in this actor’s group and updates browser history. Use runtime.draft (initially {}) and runtime.setDraft(newObject) to carry serializable form state, selected IDs and return positions across navigation and reload. Preserve state when switching locale. Never read or write browser storage directly.',
  'For keyed tasks render the runtime.records array of {key,label,state,version}. Call await runtime.commit(key,version,nextState) for the actual selected record (null state deletes it). The host refreshes records and returns a numeric status 200, 400, 403 or 409. Show failures and handle stale revisions. runtime.refresh() reloads the collection. Bind by identity, never by position. Keep the same named operations available when the initial records arrive in a different order. When no record challenge is active, runtime.records is empty. Implement product-specific interactions with local state and the shared draft until the real service adapter is connected.',
  'Design clear, usable behavior with any valid input. Never branch on a trial, hardcode a result, reveal private examples in public views or couple shipping code to the preview origin. The shipping application supplies its own runtime using real routing, data and operations.',
].join(' ');

export async function readViews(cwd, pages) {
  return new Map(await Promise.all(pages.filter(p => p.platform === 'web').map(async page =>
    [page.id, await readFile(await within(cwd, reactPage(page.id), { maxBytes: 1_000_000 }), 'utf8')])));
}

// This trusted host runs only in Chromium. The page bundle gets initial
// product data and operations. All trial assertions stay in the worker.
function mount(React, createRoot, LocaleRoot, pages, matches, config) {
  const { location, history, document, sessionStorage } = globalThis;
  const { useEffect, useState, createElement } = React;
  const { actor, start, keyed } = config;
  const current = () => {
    const candidates = pages.filter(page => matches(page.route, location.href));
    const chosen = candidates.find(page => page.id === history.state?.view) ??
      candidates.find(page => page.id === start) ?? candidates[0];
    if (!chosen) throw new Error('Unknown task route.');
    return chosen;
  };
  const endpoint = '/.appfoundry/records';
  const query = async command => {
    const response = await fetch(endpoint, command ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
    } : {});
    return response.json();
  };
  function Host({ initial }) {
    const [page, change] = useState(current);
    const [records, store] = useState(initial);
    const [draft, save] = useState(() => JSON.parse(sessionStorage.getItem('draft') ?? '{}'));
    useEffect(() => {
      function follow() { change(current()); }
      globalThis.addEventListener('popstate', follow);
      globalThis.addEventListener('hashchange', follow);
      return () => {
        globalThis.removeEventListener('popstate', follow);
        globalThis.removeEventListener('hashchange', follow);
      };
    }, []);
    async function request(command) {
      if (!keyed) return 403;
      const result = await query(command);
      if (result.records) store(result.records);
      return result.status;
    }
    const runtime = {
      actor, records, draft, refresh: () => request(),
      commit: (key, version, state) => request({ key, version, state }),
      setDraft(value) {
        sessionStorage.setItem('draft', JSON.stringify(value));
        save(value);
      },
      navigate(id, path) {
        const next = pages.find(item => item.id === id);
        const url = new URL(path, location.origin);
        if (!next || url.origin !== location.origin || !matches(next.route, url.href)) throw new Error('Invalid task destination.');
        history.pushState({ view: id }, '', url);
        change(next);
      },
    };
    return createElement(LocaleRoot, { page: page.View, runtime });
  }
  async function boot() {
    const initial = keyed ? (await query()).records : [];
    if (!Array.isArray(initial)) throw new Error('Task setup denied.');
    const root = createRoot(document.getElementById('root'));
    root.render(createElement(Host, { initial }));
  }
  void boot();
}

export async function preparePreview({ plan, catalog, trial, views, slices = [], components, pageId, route }) {
  const { actor, record, owner } = trial;
  const group = plan.groups.find(g => g.id === owner);
  const allowed = new Set(plan.tasks.filter(t => group.taskIds.includes(t.id) && t.actor === actor).flatMap(t => t.pageIds));
  const targets = catalog.pages.filter(p => p.platform === 'web' && allowed.has(p.id));
  const start = pageId ?? trial.steps[0].pageId;
  const path = route ?? trial.route;
  const accepts = url => targets.some(p => matchesRoute(p.route, url.href));
  assert(targets.some(p => p.id === start && matchesRoute(p.route, 'https://preview.invalid' + path)),
    'Missing initial task page ' + start);
  const contract = record && plan.contracts.find(c => c.id === record.feature);
  assert(!record || (contract?.access?.[actor] === 'allow' && plan.tasks.some(t =>
    t.id === trial.id && t.actor === actor && t.featureIds.includes(contract.id))), 'Unauthorized preview record binding.');
  const modules = targets.map(({ id }, i) => {
    assert(views.has(id), 'Missing task view ' + id);
    return { key: 'approved:page' + i, name: reactPage(id), jsx: views.get(id), slices: forPage(slices, id) };
  });
  const config = { actor, start, keyed: Boolean(record) };
  const entry = `
    import * as React from 'react';
    import { createRoot } from 'react-dom/client';
    import LocaleRoot from 'approved:locale';
    ${modules.map(({ key }, i) => 'import View' + i + ' from ' + JSON.stringify(key) + ';').join('\n')}
    const pages = [${targets.map(({ id, route }, i) =>
      '{...'+ JSON.stringify({ id, route }) + ',View:View' + i + '}').join(',')}];
    (${mount.toString()})(React, createRoot, LocaleRoot, pages, ${matchesRoute.toString()}, ${JSON.stringify(config)});
  `;
  const bundle = await bundleViews(modules, entry, components);
  return { bundle, app: { route: path, actor, allows: accepts,
    ...(record && { openRecords: () => openPreviewRecords(record, contract) }) } };
}

export function pageTrial(plan, trials, pageId) {
  // Screens without a task still use the original single-page preview.
  const owned = trial => plan.tasks.some(task => task.id === trial.id && task.pageIds.includes(pageId));
  return trials.find(t => t.steps[0].pageId === pageId) ??
    trials.find(t => t.steps.some(step => step.pageId === pageId)) ?? trials.find(owned);
}

function initialRoute(trial, page) {
  if (trial.steps[0].pageId === page.id) return trial.route;
  return trial.steps.find(s => s.pageId === page.id && s.action === 'location')?.value ??
    page.route.replace(/([/=]):[a-zA-Z][\w-]*/g, (_, prefix) => prefix + (trial.record?.items[0].key ?? 'sample'));
}

export async function prepareJourneyPreview(options, trials, path) {
  const pageId = path.steps[0].target.pageId;
  const page = options.catalog.pages.find(p => p.id === pageId);
  const eligible = trials.filter(t => t.actor === path.actor && path.flowIds.includes(t.id));
  const trial = eligible.find(t => t.steps[0].pageId === pageId) ?? eligible[0];
  assert(trial && page, 'Missing preview for signed journey ' + path.id);
  return preparePreview({ ...options, trial, pageId, route: initialRoute(trial, page) });
}

function routeWithoutLanguage(page) {
  const url = new URL(page.url());
  url.searchParams.delete('lang');
  return url.href;
}

export async function preparePagePreview(options, target) {
  const { trial } = options;
  const routed = trial.steps.findIndex(step => step.pageId === target.id) > 0;
  const preview = await preparePreview(routed ? options : {
    ...options, pageId: target.id, route: initialRoute(trial, target),
  });
  // Use the locale of the recorded accessible names for navigation. Only
  // the worker knows the path. Never put operations in the browser bundle.
  if (routed) preview.app.entryLocale = trial.locale;
  if (routed || new URL(preview.app.route, 'https://preview.invalid').searchParams.has('lang')) {
    preview.app.enter = async (page, locale) => {
      if (routed) await reachTrialPage(page, trial, target.id);
      if (await page.locator('html').getAttribute('lang') === locale) return;
      const before = routeWithoutLanguage(page);
      const control = page.locator('[data-locale-switcher]').getByText(locale === 'en' ? 'English' : '中文', { exact: true });
      await control.click({ timeout: 5000 });
      await page.locator('html[lang="' + locale + '"]').waitFor({ timeout: 5000 });
      await page.locator('[data-af-page="' + target.id + '"]').waitFor({ state: 'visible', timeout: 5000 });
      assert(before === routeWithoutLanguage(page), 'Locale switch changed task destination ' + target.id);
    };
  }
  return preview;
}
