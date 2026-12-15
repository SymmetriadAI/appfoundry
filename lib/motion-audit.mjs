// Browser-serializable motion verification probe for Playwright E2E and eval runs.
// Checks live animation hygiene, scroll-reveal visibility, transition-all usage, and reduced-motion parity.
export function auditMotionSnapshot({
  reducedMotion = false,
  maxDurationMs = 700,
  checkSettledVisibility = true,
  checkScrollReveal = false,
} = {}) {
  const findings = [];
  const seen = new Set();
  const add = (severity, code, element, detail) => {
    const label = element
      ? (element.tagName?.toLowerCase() + (element.id ? `#${element.id}` : '')
        + (element.textContent ? ` "${element.textContent.trim().replace(/\s+/g, ' ').slice(0, 48)}"` : ''))
      : undefined;
    const key = [code, label, detail].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ severity, code, ...(label && { element: label }), detail });
  };

  const layoutProps = new Set([
    'width', 'height', 'inlineSize', 'blockSize', 'top', 'left', 'right', 'bottom',
    'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
    'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'fontSize', 'borderWidth', 'gap',
  ]);
  const isVisibleBox = (el) => {
    if (!el || el.closest('[hidden],[aria-hidden="true"],.sr-only,template,script,style')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 8 && rect.height > 8;
  };

  // 1. Inspect active Web Animations / CSS transitions & keyframes.
  const animations = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
  const activeAnimations = [];
  for (const anim of animations) {
    const effect = anim.effect;
    const target = effect && 'target' in effect ? effect.target : null;
    const timing = effect?.getComputedTiming?.() ?? {};
    const duration = typeof timing.duration === 'number' ? timing.duration : 0;
    const iterations = timing.iterations ?? 1;
    const keyframes = typeof effect?.getKeyframes === 'function' ? effect.getKeyframes() : [];
    const animatedProps = new Set();
    for (const frame of keyframes) {
      for (const prop of Object.keys(frame)) {
        if (!['offset', 'computedOffset', 'easing', 'composite'].includes(prop)) animatedProps.add(prop);
      }
    }
    if (anim.playState === 'running' && (duration > 0 || typeof timing.duration === 'object')) {
      activeAnimations.push({
        playState: anim.playState,
        duration,
        iterations,
        properties: [...animatedProps],
      });
    }
    if (reducedMotion && anim.playState === 'running' && (duration > 0 || typeof timing.duration === 'object')) {
      add('error', 'reduced-motion-active-animation', target,
        `Active animation (${Math.round(duration)}ms, props: ${[...animatedProps].join(', ') || 'unknown'}) runs under prefers-reduced-motion: reduce.`);
    }
    const isolatedDisclosure = Boolean(target?.closest?.('[data-isolated-disclosure], details'));
    for (const prop of animatedProps) {
      if (layoutProps.has(prop) && !isolatedDisclosure) {
        add('error', 'layout-animation', target, `Animates layout-triggering property "${prop}". Prefer transform or opacity.`);
      }
    }
    if (!reducedMotion && Number.isFinite(iterations) && iterations <= 1 && duration > maxDurationMs) {
      add('warning', 'slow-transition', target, `One-shot animation lasts ${Math.round(duration)}ms (> ${maxDurationMs}ms budget).`);
    }
  }

  // 2. Inspect interactive elements for transition-property: all.
  const interactive = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [role="tab"], [role="button"]')];
  for (const el of interactive) {
    if (!isVisibleBox(el)) continue;
    const cs = getComputedStyle(el);
    const props = cs.transitionProperty.split(',').map((p) => p.trim());
    const durations = cs.transitionDuration.split(',').map((d) => Number.parseFloat(d) || 0);
    if (props.some((p, i) => p === 'all' && (durations[i] ?? durations[0] ?? 0) > 0)) {
      add('warning', 'transition-all', el, 'Uses "transition: all". Specify explicit composited/color properties.');
    }
  }

  // 3. Check primary action & main heading are immediately visible and interactive after settle.
  if (checkSettledVisibility) {
    const h1 = document.querySelector('h1');
    if (h1 && isVisibleBox(h1)) {
      const opacity = Number.parseFloat(getComputedStyle(h1).opacity);
      if (opacity < 0.95) {
        add('error', 'dim-heading', h1, `Primary heading opacity is ${opacity.toFixed(2)} (< 0.95).`);
      }
    }
    const primary = document.querySelector('[data-primary-action]');
    if (primary && isVisibleBox(primary)) {
      const cs = getComputedStyle(primary);
      const opacity = Number.parseFloat(cs.opacity);
      if (opacity < 0.95 || cs.pointerEvents === 'none') {
        add('error', 'blocked-primary-action', primary, `Primary action is not fully interactive (opacity=${opacity.toFixed(2)}, pointer-events=${cs.pointerEvents}).`);
      }
    }
  }

  // 4. After scrolling, ensure zero content sections/headings/paragraphs are stuck below full opacity.
  let stuckOpacityCount = 0;
  if (checkScrollReveal) {
    // A CSS tab panel can retain its layout box while another step is selected.
    // Only exempt hidden, explicitly controlled panels with a visible active peer.
    const visibility = { checkOpacity: true, checkVisibilityCSS: true };
    const groups = new Map();
    const selected = new Set();
    const inactive = new Set();
    for (const control of document.querySelectorAll('input[type="radio"][aria-controls], [role="tab"][aria-controls][aria-selected]')) {
      const radio = control.matches('input[type="radio"]');
      const owner = radio ? control.form ?? document : control.closest('[role="tablist"]');
      if (!owner || (radio && !control.name)) continue;
      if (!groups.has(owner)) groups.set(owner, new Map());
      const byName = groups.get(owner);
      const key = radio ? control.name : null;
      if (!byName.has(key)) byName.set(key, { active: [], other: [] });
      const group = byName.get(key);
      const active = radio ? control.checked : control.getAttribute('aria-selected') === 'true';
      for (const id of control.getAttribute('aria-controls').trim().split(/\s+/)) {
        const panel = document.getElementById(id);
        if (!panel || panel.contains(control)) continue;
        if (active) selected.add(panel);
        (active ? group.active : group.other).push(panel);
      }
    }
    for (const byName of groups.values()) {
      for (const { active, other } of byName.values()) {
        if (!active.some(panel => isVisibleBox(panel) && panel.checkVisibility(visibility))) continue;
        for (const panel of other) {
          if (!selected.has(panel) && !panel.checkVisibility(visibility)) inactive.add(panel);
        }
      }
    }
    const contentNodes = [...document.querySelectorAll('main section, main article, main h1, main h2, main h3, main p, [data-reveal], .story-group')];
    for (const el of contentNodes) {
      if (!isVisibleBox(el)) continue;
      const cs = getComputedStyle(el);
      const opacity = Number.parseFloat(cs.opacity);
      if (cs.visibility === 'hidden' || !el.checkVisibility(visibility) || opacity < 0.9) {
        // Chromium can report layout boxes for a collapsed disclosure's body.
        // Keep checking its summary, open panels and unreachable disclosures.
        const disclosure = el.closest('details:not([open])');
        const summary = disclosure?.querySelector(':scope > summary');
        if (disclosure && el !== disclosure && isVisibleBox(summary) && summary.checkVisibility(visibility)
          && !summary.contains(el) && !el.checkVisibility(visibility)) continue;
        let ancestor = el;
        while (ancestor && !inactive.has(ancestor)) ancestor = ancestor.parentElement;
        if (ancestor) continue;
        stuckOpacityCount++;
        add('error', 'stuck-scroll-reveal', el, `Content stayed hidden or dim after scrolling (visibility=${cs.visibility}, opacity=${opacity.toFixed(2)}).`);
      }
    }
  }

  const errors = findings.filter((item) => item.severity === 'error');
  return {
    reducedMotion,
    activeAnimationCount: activeAnimations.length,
    stuckOpacityCount,
    errors: errors.length,
    warnings: findings.length - errors.length,
    findings: [...errors, ...findings.filter((item) => item.severity === 'warning')].slice(0, 32),
  };
}

export async function runMotionAudit(page, {
  reducedMotion = false,
  maxDurationMs = 700,
  stage,
  scrollSteps = 4,
  settleMs = 520,
  exercise,
  onEntrance,
} = {}) {
  // Sample early while short entrance animations are still active so layout/reduced-motion violations are caught.
  await page.waitForTimeout(40);
  const early = await page.evaluate(auditMotionSnapshot, {
    reducedMotion,
    maxDurationMs,
    checkSettledVisibility: false,
    checkScrollReveal: false,
  });

  const remainingSettle = Math.max(0, (reducedMotion ? Math.min(settleMs, 60) : settleMs) - 40);
  const [entrance] = await Promise.all([
    onEntrance && !reducedMotion ? captureEntranceFrame(page) : undefined,
    remainingSettle > 0 && page.waitForTimeout(remainingSettle),
  ]);
  if (entrance?.bytes) {
    onEntrance(entrance.bytes);
    delete entrance.bytes;
  }
  const initial = await page.evaluate(auditMotionSnapshot, {
    reducedMotion,
    maxDurationMs,
    checkSettledVisibility: true,
    checkScrollReveal: false,
  });

  const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const innerHeight = await page.evaluate(() => window.innerHeight);
  if (scrollHeight > innerHeight + 20) {
    const steps = Math.max(1, scrollSteps);
    for (let step = 1; step <= steps; step++) {
      const targetY = Math.round(((scrollHeight - innerHeight) * step) / steps);
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), targetY);
      await page.waitForTimeout(reducedMotion ? 50 : 180);
    }
    await page.waitForTimeout(reducedMotion ? 50 : 320);
  }

  const afterScroll = await page.evaluate(auditMotionSnapshot, {
    reducedMotion,
    maxDurationMs,
    checkSettledVisibility: true,
    checkScrollReveal: true,
  });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

  const samples = [early, initial, afterScroll];
  if (exercise) {
    await exercise();
    samples.push(await page.evaluate(auditMotionSnapshot, { reducedMotion, maxDurationMs, checkSettledVisibility: false }));
    await page.waitForTimeout(reducedMotion ? 60 : settleMs);
    samples.push(await page.evaluate(auditMotionSnapshot, { reducedMotion, maxDurationMs }));
  }

  const findings = [];
  const seen = new Set();
  for (const phase of samples) {
    for (const item of phase.findings) {
      const key = `${item.code}|${item.element ?? ''}|${item.detail}`;
      if (!seen.has(key)) {
        seen.add(key);
        // Prototype feedback allows composition experiments. Shipped interactions still run the full motion audit.
        const advisory = stage === 'prototype' && ['layout-animation', 'dim-heading'].includes(item.code);
        findings.push(advisory ? { ...item, severity: 'warning' } : item);
      }
    }
  }
  const errors = findings.filter((f) => f.severity === 'error').length;
  return {
    reducedMotion,
    errors,
    warnings: findings.length - errors,
    stuckOpacityCount: afterScroll.stuckOpacityCount,
    activeAnimationCount: Math.max(...samples.map(sample => sample.activeAnimationCount)),
    ...(entrance && { entrance }),
    findings: findings.slice(0, 32),
  };
}

// Resolve evidence from the frozen module so nested packages use the same root.
export async function recordMotion(page, exercise) {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const report = await runMotionAudit(page, { reducedMotion, exercise });
  const directory = new URL('../test-results/appfoundry/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const path = new URL(reducedMotion ? 'motion-reduced.json' : 'motion-normal.json', directory);
  await writeFile(path, JSON.stringify({ ...report, exercised: Boolean(exercise) }));
  return report;
}

// Runs inside the browser. Only region IDs leave the page. A pair is a
// review cue, never a pass/fail test based on text or on visual similarity.
export function inspectRegions(ids) {
  const missing = [], repeated = [], seen = new Map();
  // Only send bounded semantic identifiers from the rendered regions to review.
  ids ??= [...new Set([...document.querySelectorAll('[data-af-region]')].map(n => n.dataset.afRegion)
    .filter(id => /^[a-z0-9][a-z0-9-]{0,79}$/.test(id)))].slice(0, 64);
  for (const id of ids) {
    const node = document.querySelector('[data-af-region="' + id + '"]');
    if (!node) { missing.push(id); continue; }
    if (!node.getClientRects().length || node.closest('[aria-hidden="true"],[hidden],.sr-only,.visually-hidden') ||
        !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const content = node.innerText.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (content.length < 12) continue;
    if (seen.has(content)) repeated.push([seen.get(content), id]);
    else seen.set(content, id);
  }
  return { missing, repeated };
}

async function proof(name, value) {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const root = new URL('../test-results/appfoundry/', import.meta.url);
  await mkdir(root, { recursive: true });
  await writeFile(new URL(name + '.json', root), JSON.stringify(value));
}

async function actions() {
  const { readFile } = await import('node:fs/promises');
  const { interactions } = JSON.parse(await readFile(new URL('./acceptance.json', import.meta.url), 'utf8'));
  return interactions;
}

// Start BEFORE the input. Observe the exact content region or its named
// moving child, never an unrelated animation elsewhere in the document.
function startTrace(step) {
  const key = Symbol.for('appfoundry.trace');
  window[key]?.cancel();
  const unique = selector => {
    const nodes = document.querySelectorAll(selector);
    return nodes.length === 1 ? nodes[0] : null;
  };
  const find = id => unique('[data-af-region="' + id + '"]');
  const visible = el => {
    if (!el?.isConnected || !el.getClientRects().length) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight &&
      rect.left < innerWidth && rect.right > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const sidebar = '[data-af-sidebar="' + step.workspace + '"]';
  const rail = step.workspace && unique(sidebar);
  const { from = 'selected', to = 'selected' } = step.selection ?? {};
  const current = () => {
    const selected = rail?.querySelectorAll('[data-af-object][aria-current]:not([aria-current="false"])');
    // null means no record is selected. Hidden or duplicate current links
    // are invalid in both states and must not be mistaken for an index.
    if (selected?.length === 0) return null;
    return selected?.length === 1 && visible(selected[0]) ? selected[0].dataset.afObject : undefined;
  };
  const object = () => find(step.region)?.dataset.afObject;
  const matches = mode => mode === 'none' ? object() === undefined && current() === null :
    Boolean(object() && current() === object());
  const initial = object();
  const railLeft = rail?.getBoundingClientRect().left;
  const anchor = rail && { scroll: rail.scrollTop, fields: [...rail.querySelectorAll('input,select')].map(n => n.value) };
  const kept = step.preserve.map(id => [id, find(id)]);
  const started = new Set(document.getAnimations());
  const region = find(step.region);
  if (!visible(region)) throw Error('Show the changing region before input: ' + step.region);
  if (step.workspace && (!visible(rail) || !matches(from) || innerWidth < 1024)) {
    throw Error(from === 'none' ? 'Start with a visible desktop sidebar and no selected record.' :
      'Start with the selected desktop sidebar object matching the visible region.');
  }
  const state = el => JSON.stringify([el.innerText, ...[...el.querySelectorAll('input,select,textarea,details,[aria-selected],[aria-pressed],[aria-expanded]')]
    .map(n => [n.value, n.checked, n.open, n.ariaSelected, n.ariaPressed, n.ariaExpanded])]);
  const before = state(region);
  const initialFocus = document.activeElement;
  const values = new Map();
  const frames = [];
  let frame, input, t0, chosen, blocked = false, stable = true, count = 0, active = false, movement = false;
  const intervals = [], observers = [];
  let last, firstFrameMs, firstChangeMs, longTasks = 0, longestTaskMs = 0, shift = 0, unexpectedShift = 0;
  const supported = globalThis.PerformanceObserver?.supportedEntryTypes ?? [];
  function consume(entries) {
    for (const entry of entries) {
      if (t0 == null || entry.startTime < t0) continue;
      if (entry.entryType === 'longtask') {
        longTasks++;
        longestTaskMs = Math.max(longestTaskMs, Math.round(entry.duration));
      } else {
        shift += entry.value;
        if (!entry.hadRecentInput) unexpectedShift += entry.value;
      }
    }
  }
  if (step.frameAudit) {
    for (const type of ['longtask', 'layout-shift']) {
      if (!supported.includes(type)) continue;
      const observer = new PerformanceObserver(list => consume(list.getEntries()));
      observer.observe({ type });
      observers.push(observer);
    }
  }
  const events = ['pointerdown', 'keydown', 'click'];
  function matchesDestination() {
    if (!step.workspace) return true;
    if (!matches(to)) return false;
    if (to === 'none') return true;
    return step.kind === 'object' || from === 'none' ?
      chosen === object() && object() !== initial : object() === initial;
  }
  const observe = event => {
    if (input || !event.isTrusted || event.type === 'keydown' && ['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    const link = event.target.closest?.('[data-af-object]');
    if (rail && link && (rail.contains(link) || (from === 'none' && region.contains(link)))) chosen = link.dataset.afObject;
    input = event.type;
    t0 = performance.now();
  };
  for (const name of events) window.addEventListener(name, observe, true);
  const sample = () => {
    frame = requestAnimationFrame(sample);
    if (!input) return;
    count++;
    const now = performance.now();
    if (step.frameAudit) {
      firstFrameMs ??= Math.round(now - t0);
      if (last !== undefined && intervals.length < 600) intervals.push(Math.round(now - last));
      last = now;
    }
    active = false;
    const node = find(step.region);
    if (kept.some(([id, el]) => !visible(el) || el !== find(id))) stable = false;
    if (rail && (!visible(rail) || rail !== unique(sidebar) ||
        Math.abs(rail.getBoundingClientRect().left - railLeft) > 2 || railLeft > innerWidth / 4)) stable = false;
    if (!node) return;
    if (getComputedStyle(node).pointerEvents === 'none' || node.closest('[inert]')) blocked = true;
    const target = node.querySelector('[data-af-motion="' + step.id + '"]') ?? node;
    if (!visible(target)) return;
    if (step.frameAudit && firstChangeMs == null && (node !== region || state(node) !== before || object() !== initial)) {
      firstChangeMs = Math.round(performance.now() - t0);
    }
    for (const anim of target.getAnimations()) {
      const fx = anim.effect;
      const timing = fx?.getComputedTiming();
      if (started.has(anim) || anim.playState !== 'running' || !timing || !Number.isFinite(timing.endTime) ||
          timing.progress == null || timing.progress <= 0 || timing.progress >= 1) continue;
      const properties = ['opacity', 'transform', 'translate', 'scale', 'rotate', 'clipPath', 'filter', 'backgroundColor', 'color'];
      const changed = properties.filter(prop => {
        const values = fx.getKeyframes().map(f => f[prop]).filter(v => v != null);
        return values.length && (values.length === 1 || new Set(values).size > 1);
      });
      if (!changed.length) continue;
      active = true;
      if (changed.some(p => !['opacity','color','backgroundColor'].includes(p))) movement = true;
      const style = getComputedStyle(target);
      const propertiesNow = changed.filter(prop => {
        const value = style[prop];
        const different = values.get(prop) !== value;
        values.set(prop, value);
        return different;
      });
      if (propertiesNow.length && frames.length < 16) frames.push({ ms: Math.round(performance.now() - t0),
        progress: Math.round(timing.progress * 1000), properties: propertiesNow });
    }
  };
  sample();
  const cancel = () => {
    cancelAnimationFrame(frame);
    for (const observer of observers) {
      consume(observer.takeRecords());
      observer.disconnect();
    }
    for (const name of events) window.removeEventListener(name, observe, true);
    delete window[key];
  };
  window[key] = { cancel, get active() { return active; }, finish() {
    cancel();
    const node = find(step.region);
    const sameContext = !rail || (Math.abs(rail.scrollTop - anchor.scroll) <= 2 &&
      JSON.stringify(anchor.fields) === JSON.stringify([...rail.querySelectorAll('input,select')].map(n => n.value)));
    const timing = step.frameAudit && {
      firstFrameMs, firstChangeMs: firstChangeMs ?? null, intervals,
      longTasks: supported.includes('longtask') ? longTasks : null,
      longestTaskMs: supported.includes('longtask') ? longestTaskMs : null,
      shift: supported.includes('layout-shift') ? shift : null,
      unexpectedShift: supported.includes('layout-shift') ? unexpectedShift : null,
    };
    return { ...(timing && { timing, inputTime: performance.timeOrigin + t0 }),
      input, count, frames, stable, blocked, movement, settled: !active && visible(node),
      focusVisible: document.activeElement === document.body ? input !== 'keydown' && initialFocus === document.body : visible(document.activeElement),
      changed: node !== region || state(node) !== before || object() !== initial,
      objectMatches: matchesDestination(),
      sameContext, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches };
  } };
}

// State stays in the browser. The report stores equality only, never names,
// filter values, drafts, selection text or object identifiers.
function objectContext(region, { workspace }) {
  const bar = document.querySelector('[data-af-sidebar="' + workspace + '"]');
  const fields = root => [...root.querySelectorAll('input,textarea,select,details,[aria-selected],[aria-expanded]')]
    .map(el => [el.value, el.checked, el.open, el.ariaSelected, el.ariaExpanded]);
  const snapshot = el => JSON.stringify([scrollX, scrollY, el.scrollLeft, el.scrollTop, fields(el), fields(bar), bar.scrollTop]);
  const initial = snapshot(region);
  return el => bar.isConnected && snapshot(el) === initial;
}

async function reverseSelection(page, step, original, next, context) {
  const bar = page.locator('[data-af-sidebar="' + step.workspace + '"]');
  const links = bar.locator('[data-af-object]');
  const region = page.locator('[data-af-region="' + step.region + '"]');
  const choose = async value => {
    const index = await links.evaluateAll((nodes, id) => nodes.findIndex(n => n.dataset.afObject === id), value);
    if (index < 0) throw Error('Allow direct selection of both objects without a Back detour.');
    await links.nth(index).click({ timeout: 1500 });
  };
  if (step.frameAudit) await page.evaluate(() => {
    const delays = [];
    function start(event) {
      if (!event.isTrusted) return;
      const now = performance.now();
      requestAnimationFrame(() => delays.push(Math.round(performance.now() - now)));
    }
    window.addEventListener('click', start, true);
    window[Symbol.for('appfoundry.burst')] = () => {
      window.removeEventListener('click', start, true);
      delete window[Symbol.for('appfoundry.burst')];
      return delays;
    };
  });
  let burst;
  try {
    await choose(next);
    await choose(original);
    if (step.frameAudit) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  } finally {
    if (step.frameAudit) burst = await page.evaluate(() => window[Symbol.for('appfoundry.burst')]?.()).catch(() => undefined);
  }
  // Give an obsolete request or queued animation time to overwrite the choice.
  // The product-specific test also controls completion order for remote data.
  await page.waitForFunction(({ id, original }) => {
    const el = document.querySelector('[data-af-region="' + id + '"]');
    return el?.dataset.afObject === original && !el.getAnimations().some(a =>
      a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
  }, { id: step.region, original }, { timeout: 3000 });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  const selected = bar.locator('[data-af-object][aria-current]:not([aria-current="false"])');
  const reversed = await region.getAttribute('data-af-object') === original && await selected.count() === 1 &&
    await selected.getAttribute('data-af-object') === original && await region.evaluate((el, same) => same(el), context) &&
    routeMatches(step.route, page.url());
  return { reversed, burst };
}

function routeMatches(pattern, actual) {
  if (!pattern) return true;
  const expected = new URL(pattern, 'http://local.invalid');
  const url = new URL(actual);
  const parts = text => text.replace(/\/$/, '').split('/');
  const match = (a, b) => /^:[\w-]+$/.test(a) ? Boolean(b) : a === b;
  const path = parts(url.pathname);
  return path.length === parts(expected.pathname).length && parts(expected.pathname).every((s, i) => match(s, path[i])) &&
    [...expected.searchParams].every(([k, v]) => match(v, url.searchParams.get(k))) && (!expected.hash || expected.hash === url.hash);
}

// Keep a small rolling buffer of compositor frames. Never replay a potentially
// destructive action to obtain a picture, or pass a settled screenshot off as motion.
export async function captureMotionFrames(page) {
  const session = await page.context().newCDPSession(page).catch(() => null);
  if (!session) return null;
  const samples = [];
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (metadata.timestamp && data.length < 4000000) {
      samples.push({ time: metadata.timestamp * 1000, data });
      if (samples.length > 32) samples.shift();
    }
  });
  try {
    await session.send('Page.startScreencast', { format: 'png', maxWidth: 960, maxHeight: 768 });
  } catch {
    await session.detach().catch(() => {});
    return null;
  }
  return async () => {
    await session.send('Page.stopScreencast').catch(() => {});
    await session.detach().catch(() => {});
    return samples;
  };
}

function midpoint(samples, origin, first, last) {
  const frames = samples.map(({ time, data }) => ({ ms: Math.round(time - origin), data }))
    .filter(({ ms }) => ms >= first && ms <= last && first < last);
  const distance = ({ ms }) => Math.abs(ms - (first + last) / 2);
  return frames.sort((a, b) => distance(a) - distance(b))[0];
}

// Observe a single, visible, finite entrance during the existing settle window.
// Never seek, pause or restart it. A gap between two animations is not a frame.
async function captureEntranceFrame(page) {
  const stop = await captureMotionFrames(page);
  if (!stop) return { status: 'unsupported' };
  let windowInfo, samples;
  try {
    windowInfo = await page.evaluate(() => new Promise(resolve => {
      const spans = new Map();
      let raf, longest;
      const sample = () => {
        const now = Math.round(performance.now());
        const visible = new Set();
        for (const animation of document.getAnimations()) {
          const target = animation.effect?.target;
          if (!target || animation.playState !== 'running') continue;
          const { progress, endTime } = animation.effect.getComputedTiming();
          if (!(progress > 0 && progress < 1 && Number.isFinite(endTime))) continue;
          const box = target.getBoundingClientRect();
          if (!box.width || !box.height || box.right <= 0 || box.bottom <= 0 ||
              box.left >= innerWidth || box.top >= innerHeight ||
              !target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          visible.add(animation);
          const first = spans.get(animation) ?? now;
          spans.set(animation, first);
          if (now - first > (longest?.span ?? 0)) longest = { first, last: now, span: now - first };
        }
        for (const key of spans.keys()) if (!visible.has(key)) spans.delete(key);
        raf = requestAnimationFrame(sample);
      };
      raf = requestAnimationFrame(sample);
      setTimeout(() => {
        cancelAnimationFrame(raf);
        resolve({ origin: performance.timeOrigin, ...longest });
      }, 460);
    }));
  } finally {
    samples = await stop();
  }
  const { origin, first, last } = windowInfo;
  if (first == null) return { status: 'unobserved' };
  const best = midpoint(samples, origin, first, last);
  return best ? { status: 'captured', first, last, ms: best.ms, bytes: Buffer.from(best.data, 'base64') }
    : { status: 'missed', first, last };
}

async function saveMidpoint(id, samples, trace) {
  if (!samples) return { status: 'unsupported' };
  const best = midpoint(samples, trace.inputTime, trace.frames[0]?.ms, trace.frames.at(-1)?.ms);
  if (!best) return { status: 'missed' };
  const { mkdir, writeFile } = await import('node:fs/promises');
  const directory = new URL('../test-results/appfoundry/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('mid-' + id + '.png', directory), Buffer.from(best.data, 'base64'));
  return { status: 'captured', ms: best.ms };
}

export async function recordInteraction(page, id, exercise, returnToA) {
  const step = (await actions()).find(item => item.id === id);
  if (!step || typeof exercise !== 'function') throw Error('Unknown or missing interaction: ' + id);
  const origin = new URL(page.url()).origin;
  const atSource = () => new URL(page.url()).origin === origin && routeMatches(step.route, page.url());
  if (!atSource()) throw Error('Wrong starting route for ' + id);
  const region = page.locator('[data-af-region="' + step.region + '"]');
  // A persistent header can be ready while the route is still loading.
  // Wait only before recording. Never retry a real input or its result.
  try {
    await region.waitFor({ state: 'visible', timeout: 5000 });
  } catch (error) {
    if (page.isClosed()) throw error;
    throw Error('Expected one visible changing region before input: ' + step.region);
  }
  if (!atSource()) throw Error('Wrong starting route for ' + id);
  const isSwitch = step.kind === 'object';
  const initial = isSwitch && await region.getAttribute('data-af-object');
  async function measure(action, capture = false) {
    const stop = capture && await captureMotionFrames(page);
    let trace;
    try {
      await page.evaluate(startTrace, step);
      await action();
      // Wait for paint even when the callback resolves on pointerup.
      await page.evaluate(async () => {
        const trace = window[Symbol.for('appfoundry.trace')];
        if (!trace) throw Error('Lost the shared page during the interaction.');
        const start = performance.now();
        do { await new Promise(resolve => requestAnimationFrame(resolve)); }
        while (performance.now() - start < 100 || (trace.active && performance.now() - start < 2000));
      });
      trace = await page.evaluate(() => window[Symbol.for('appfoundry.trace')].finish());
    } finally {
      const samples = stop ? await stop() : null;
      await page.evaluate(() => window[Symbol.for('appfoundry.trace')]?.cancel()).catch(() => {});
      if (trace && capture) trace.midpoint = await saveMidpoint(id, samples, trace);
    }
    delete trace.inputTime;
    return trace;
  }
  const context = isSwitch && await region.evaluateHandle(objectContext, step);
  try {
    const capture = step.frameAudit === 'capture' && await page.evaluate(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
    const trace = await measure(exercise, capture);
    if (!routeMatches(step.destination, page.url())) throw Error('Wrong interaction destination: ' + id);
    const { repeated } = await page.evaluate(inspectRegions);
    if (isSwitch && typeof returnToA !== 'function') throw Error('A → B → A requires a return action.');
    const next = isSwitch && await region.getAttribute('data-af-object');
    const back = isSwitch ? await measure(returnToA) : undefined;
    const restored = !isSwitch || (initial && initial === await region.getAttribute('data-af-object') &&
      routeMatches(step.route, page.url()) && await region.evaluate((el, same) => same(el), context));
    const { reversed = false, burst } = isSwitch && restored && trace.objectMatches && back.objectMatches
      ? await reverseSelection(page, step, initial, next, context) : {};
    const result = { id, caseId: step.caseId, region: step.region, trace, back, restored, repeated, ...(isSwitch && { reversed, burst }) };
    await proof('interaction-' + id + (trace.reduced ? '-reduced' : '-normal'), result);
    return result;
  } finally {
    if (context) await context.dispose();
  }
}

// Exercise the shipping controls. State attributes alone cannot prove that
// the panel is visible, narrows, leaves the content still or restores focus.
export async function recordNavigation(page, workspace) {
  const step = (await actions()).find(item => item.workspace === workspace && item.kind === 'object');
  if (!step) throw Error('Unknown workspace: ' + workspace);
  const selector = '[data-af-sidebar="' + workspace + '"]';
  const bar = page.locator(selector);
  const toggle = page.locator('[data-af-sidebar-toggle="' + workspace + '"]:visible');
  const region = page.locator('[data-af-region="' + step.region + '"]');
  const width = await page.evaluate(() => innerWidth);
  const mobile = width <= 480;
  if (!mobile && width < 1024) throw Error('Use desktop or narrow viewport for the sidebar check.');
  const samples = [];
  const moveAway = () => page.mouse.move(width - 8, 8);
  async function observe(state) {
    await page.waitForFunction(({ selector, state }) => {
      const el = document.querySelector(selector);
      if (state === 'closed' && !el) return true;
      return el?.dataset.afNav === state && !el.getAnimations().some(a =>
        a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
    }, { selector, state }, { timeout: 3500 });
    const rect = await bar.count() ? await bar.boundingBox() : null;
    const box = await region.boundingBox({ timeout: 3000 });
    const visible = Boolean(rect && rect.x + rect.width > 0 && rect.width > 0 && rect.height > 0 &&
      await bar.evaluate(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })));
    if (!box || state === 'closed' && visible || state !== 'closed' && (!visible || rect.x < -2 || rect.x > width / 4)) {
      throw Error('Expected a usable left navigation state: ' + state);
    }
    samples.push({ state, width: Math.round(rect?.width ?? 0), x: Math.round(box.x), content: Math.round(box.width) });
  }
  if (mobile) {
    await observe('closed');
    const opener = await toggle.boundingBox({ timeout: 3000 });
    if (!opener || opener.x > width / 3 || opener.y > 120) throw Error('Keep a visible top-left drawer opener.');
    await toggle.tap({ timeout: 3000 });
    await observe('open');
    await page.keyboard.press('Escape');
    await observe('closed');
    if (!await toggle.evaluate(el => el === document.activeElement)) throw Error('Return focus to the drawer opener.');
  } else {
    await observe('expanded');
    await toggle.click({ timeout: 3000 });
    await moveAway();
    await observe('collapsed');
    await page.reload();
    await observe('collapsed');
    await bar.hover({ timeout: 3000 });
    await observe('peek');
    const peek = await bar.boundingBox();
    await page.mouse.move(peek.x + peek.width - 8, peek.y + peek.height / 2);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (await bar.getAttribute('data-af-nav') !== 'peek') throw Error('Allow pointer entry into the temporary sidebar.');
    await moveAway();
    await observe('collapsed');
    await bar.hover({ timeout: 3000 });
    await observe('peek');
    await page.keyboard.press('Escape');
    await observe('collapsed');
    await moveAway();
    await toggle.press('Enter', { timeout: 3000 });
    await observe('expanded');
  }
  const result = { workspace, width, samples };
  await proof('navigation-' + workspace + (mobile ? '-narrow' : '-desktop'), result);
  return result;
}
