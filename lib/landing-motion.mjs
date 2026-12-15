// Frozen beside motion-audit.mjs. Use the same probe on an isolated preview and on the built UI.
import { captureMotionFrames } from './motion-audit.mjs';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Runs in Chromium. Start on the actual trigger, ignore animations already in progress,
// and require changing, painted properties on the intended content.
function watch(scene, { region, trigger }) {
  const { document, performance, requestAnimationFrame, cancelAnimationFrame, innerHeight, innerWidth,
    getComputedStyle, PerformanceObserver } = globalThis;
  const prior = new Set(document.getAnimations());
  const observers = [], intervals = [], times = [], changes = [];
  const previous = new Map();
  const timing = { longTasks: null, longestTaskMs: null, shift: null, unexpectedShift: null };
  let origin, raf, active = false, spatial = false, fade = false;
  function handle(entries) {
    for (const entry of entries) {
      if (entry.startTime < origin || origin == null) continue;
      if (entry.entryType === 'longtask') {
        timing.longTasks++;
        timing.longestTaskMs = Math.max(timing.longestTaskMs, Math.round(entry.duration));
      } else {
        timing.shift += entry.value;
        if (!entry.hadRecentInput) timing.unexpectedShift += entry.value;
      }
    }
  }
  for (const type of ['longtask', 'layout-shift']) {
    if (!PerformanceObserver?.supportedEntryTypes?.includes(type)) continue;
    if (type === 'longtask') timing.longTasks = timing.longestTaskMs = 0;
    else timing.shift = timing.unexpectedShift = 0;
    const observer = new PerformanceObserver(list => handle(list.getEntries()));
    observer.observe({ type });
    observers.push(observer);
  }
  const visible = el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1 && rect.bottom > 0 && rect.right > 0 &&
      rect.top < innerHeight && rect.left < innerWidth && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  function sample() {
    const now = Math.round(performance.now() - origin);
    if (times.length) intervals.push(now - times.at(-1));
    times.push(now);
    active = false;
    for (const node of [scene, ...scene.querySelectorAll('[data-af-motion="' + region + '"]')]) {
      const painted = visible(node);
      for (const animation of node.getAnimations()) {
        const linked = trigger === 'scroll' && animation.timeline !== document.timeline;
        if ((!linked && prior.has(animation)) || animation.playState !== 'running') continue;
        const { progress, endTime } = animation.effect.getComputedTiming();
        if (!linked && !Number.isFinite(endTime)) continue;
        active ||= !linked && endTime > 0;
        if (!painted || !(progress > 0 && progress < 1)) continue;
        const css = getComputedStyle(node);
        const pose = [css.transform, css.translate, css.scale, css.rotate].join(' ');
        const last = previous.get(animation);
        if (last && last.progress !== progress && (pose !== last.pose || css.opacity !== last.opacity)) {
          spatial ||= pose !== last.pose;
          fade ||= css.opacity !== last.opacity;
          if (changes.length === 0) changes.push(last.now);
          if (now > changes.at(-1)) changes.push(now);
        }
        previous.set(animation, { now, pose, opacity: css.opacity, progress });
      }
    }
    if (times.length < 600) raf = requestAnimationFrame(sample);
  }
  const event = trigger === 'scroll' ? 'scroll' : 'click';
  function start(input) {
    if (origin != null || !input.isTrusted) return;
    if (trigger === 'switch' && !input.target.closest('[data-af-next="' + region + '"],[data-af-back="' + region + '"]')) return;
    origin = performance.now();
    raf = requestAnimationFrame(sample);
  }
  document.addEventListener(event, start, true);
  return () => {
    document.removeEventListener(event, start, true);
    cancelAnimationFrame(raf);
    for (const observer of observers) {
      handle(observer.takeRecords());
      observer.disconnect();
    }
    return { count: times.length, origin: performance.timeOrigin + origin,
      visible: scene.isConnected && visible(scene), active, spatial, fade, changes,
      timing: { ...timing, intervals, firstFrameMs: times[0], firstChangeMs: changes[0] ?? null } };
  };
}

function middle(samples, trace) {
  if (!samples) return { status: 'unsupported' };
  const start = trace.changes[0], end = trace.changes.at(-1);
  const frames = samples.map(s => ({ ms: Math.round(s.time - trace.origin), data: s.data }))
    .filter(s => s.ms >= start && s.ms <= end);
  const distance = frame => Math.abs(frame.ms - (start + end) / 2);
  const best = frames.sort((a, b) => distance(a) - distance(b))[0];
  return best ? { status: 'captured', ms: best.ms, bytes: Buffer.from(best.data, 'base64') } : { status: 'missed' };
}

export function validateLandingTrace(step, trace, reduced) {
  const label = 'Landing motion ' + step.region + ': ';
  check(trace?.visible === true && trace.active === false && Number.isInteger(trace.count) && trace.count >= 2 &&
    trace.count <= 600 && typeof trace.spatial === 'boolean' && typeof trace.fade === 'boolean' &&
    Array.isArray(trace.timing?.intervals) && trace.timing.intervals.length === trace.count - 1 &&
    Array.isArray(trace.changes) && trace.changes.length <= trace.count &&
    trace.changes.every((n, i) => Number.isSafeInteger(n) && n >= 0 && (!i || n > trace.changes[i - 1])),
  label + 'capture real input and keep the scene visible and settled.');
  const times = new Set([trace.timing?.firstFrameMs]);
  let elapsed = trace.timing?.firstFrameMs;
  for (const interval of trace.timing.intervals) times.add(elapsed += interval);
  check(trace.timing?.firstChangeMs === (trace.changes[0] ?? null) && trace.changes.every(ms => times.has(ms)),
    label + 'mismatched frame timing.');
  if (reduced || step.pattern === 'instant') {
    check(!trace.changes.length && !trace.spatial && !trace.fade, label + 'expected immediate state change.');
  } else {
    check(trace.changes.length >= 2 && (step.pattern === 'move' ? trace.spatial : trace.fade) === true,
      label + 'no visible ' + step.pattern + ' progression on the marked content.');
  }
}

export async function measureLandingMotion(page, step, { capture = false, onFrames } = {}) {
  const { region, trigger, durationMs } = step;
  check(/^[a-z0-9][a-z0-9-]{0,47}$/.test(region), 'Invalid scene identifier.');
  const scene = page.locator('[data-af-scene="' + region + '"]');
  const control = name => page.locator('[data-af-' + name + '="' + region + '"]:visible');
  const press = name => control(name).click({ timeout: 1600 });
  const reduced = await page.evaluate(() => globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const wait = reduced || !durationMs ? 180 : durationMs + 220;
  const switching = trigger === 'switch';
  const read = () => scene.evaluate(el => ({ view: el.dataset.afView, text: el.innerText.trim() }), undefined, { timeout: 1300 });
  check(await scene.count() === 1, 'Mark exactly one persistent data-af-scene="' + region + '".');
  if (switching) await scene.scrollIntoViewIfNeeded({ timeout: 1600 });
  const before = await read();
  const run = async (action, film = false) => {
    const initial = film && onFrames ? await page.screenshot({ timeout: 3000 }) : null;
    const stop = film ? await captureMotionFrames(page) : null;
    let handle, trace, samples;
    try {
      handle = await scene.evaluateHandle(watch, { region, trigger }, { timeout: 1600 });
      await action();
      await page.waitForTimeout(wait);
      trace = await handle.evaluate(finish => finish());
    } finally {
      await handle?.dispose().catch(() => {});
      if (stop) samples = await stop();
    }
    validateLandingTrace(step, trace, reduced);
    let bytes;
    if (film) {
      const shot = middle(samples, trace);
      bytes = shot.bytes;
      trace.midpoint = { status: shot.status, ...(bytes && { ms: shot.ms }) };
      if (bytes && onFrames) onFrames([initial, bytes, await page.screenshot({ timeout: 3000 })]);
    }
    delete trace.origin;
    return { trace, bytes };
  };
  const scroll = () => scene.evaluate(async el => {
    const { innerHeight, scrollY, requestAnimationFrame } = globalThis;
    const top = el.getBoundingClientRect().top;
    if (top < innerHeight) throw Error('Place the scroll scene below the initial fold.');
    const distance = Math.min(top - innerHeight * .23,
      globalThis.document.documentElement.scrollHeight - innerHeight - scrollY);
    if (distance < 10) throw Error('Place the scroll scene below the initial fold.');
    for (let n = 1; n <= 14; n++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      globalThis.scrollTo({ top: scrollY + distance * n / 14, behavior: 'instant' });
    }
  });
  const { trace, bytes } = await run(switching ? () => press('next') : scroll,
    capture && !reduced && step.pattern !== 'instant');
  const result = { id: step.id, caseId: step.caseId, region, reduced, width: page.viewportSize()?.width, trace };
  if (switching) {
    const after = await read();
    check(before.view && after.view && before.view !== after.view && before.text && after.text && before.text !== after.text,
      region + ': switching must change data-af-view and visible content.');
    result.changed = true;
    const verifyReturn = async () => {
      const current = await read();
      check(current.view === before.view && current.text === before.text, region + ': return lost the initial scene.');
    };
    result.back = (await run(() => press('back'))).trace;
    await verifyReturn();
    // Bypass Playwright's stability wait on the second click. A disabled or
    // obscured control cannot count as a successful interruption.
    const burst = await scene.evaluateHandle((el, region) => {
      const times = [];
      function record(event) {
        const name = times.length ? 'back' : 'next';
        if (event.isTrusted && event.target.closest('[data-af-' + name + '="' + region + '"]')) {
          times.push({ ms: event.timeStamp, view: el.dataset.afView });
        }
      }
      globalThis.document.addEventListener('click', record, true);
      return () => {
        globalThis.document.removeEventListener('click', record, true);
        return times;
      };
    }, region);
    let events;
    try {
      await press('next');
      const back = control('back');
      const rect = await back.boundingBox({ timeout: 1000 });
      check(rect && await back.isEnabled(), region + ': missing or disabled reverse control.');
      await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    } finally {
      events = await burst.evaluate(finish => finish());
      await burst.dispose();
    }
    check(events.length === 2 && events[0].view === before.view && events[1].view === after.view,
      region + ': rapid reversal did not reach both controls and states.');
    result.reversalMs = Math.round(events[1].ms - events[0].ms);
    check(result.reversalMs < (reduced || !durationMs ? 250 : durationMs), region + ': replay the reversal faster.');
    await page.waitForTimeout(wait);
    await verifyReturn();
    result.reversed = true;
  }
  return { result, bytes };
}

export async function recordLandingMotion(page, id) {
  const { readFile, mkdir, writeFile } = await import('node:fs/promises');
  const { interactions } = JSON.parse(await readFile(new URL('./acceptance.json', import.meta.url), 'utf8'));
  const step = interactions.find(s => s.kind === 'landing' && s.id === id);
  check(step && page.viewportSize()?.width === step.width, 'Unknown landing probe or incorrect width for ' + id);
  const { result, bytes } = await measureLandingMotion(page, step, { capture: step.frameAudit === 'capture' });
  const root = new URL('../test-results/appfoundry/', import.meta.url);
  await mkdir(root, { recursive: true });
  if (bytes) await writeFile(new URL('mid-' + id + '.png', root), bytes);
  await writeFile(new URL('interaction-' + id + '-' + (result.reduced ? 'reduced' : 'normal') + '.json', root), JSON.stringify(result));
  return result;
}
