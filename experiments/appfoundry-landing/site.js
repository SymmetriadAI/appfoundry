import { FALLBACK_LOCALE, MESSAGES, SUPPORTED_LOCALES, matchBrowserLocale, resolveMessage } from './messages.js';

const STORAGE_KEY = 'appfoundry.landing.locale';
const GATE_ORDER = ['spec', 'parallel', 'verify', 'delivery'];

let activeLocale = document.documentElement.lang === 'en' ? 'en' : FALLBACK_LOCALE;
let activeGate = 'verify';
let replayTimer = null;

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage restrictions.
  }
}

function normalizeLocale(value) {
  if (!value) return null;
  const lower = String(value).trim().toLowerCase();
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh-CN';
  return SUPPORTED_LOCALES.includes(value) ? value : null;
}

function detectInitialLocale() {
  const params = new URLSearchParams(window.location.search);
  const queryLocale = normalizeLocale(params.get('lang'));
  if (queryLocale) {
    safeStorageSet(STORAGE_KEY, queryLocale);
    return queryLocale;
  }
  const saved = normalizeLocale(safeStorageGet(STORAGE_KEY));
  if (saved) return saved;
  if (document.documentElement.dataset.localeEntry === 'en') return 'en';
  const browserList = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language];
  return matchBrowserLocale(browserList);
}

function renderGate(gateKey, { animate = false } = {}) {
  activeGate = GATE_ORDER.includes(gateKey) ? gateKey : 'spec';
  const bundle = MESSAGES[activeLocale].simulator;
  const gate = bundle.gates[activeGate];
  const index = GATE_ORDER.indexOf(activeGate);

  for (const btn of document.querySelectorAll('[data-gate-btn]')) {
    const key = btn.dataset.gateBtn;
    const pos = GATE_ORDER.indexOf(key);
    btn.setAttribute('aria-pressed', String(key === activeGate));
    btn.dataset.state = key === activeGate ? 'active' : pos < index ? 'done' : 'pending';
  }

  for (const node of document.querySelectorAll('[data-svg-node]')) {
    const pos = GATE_ORDER.indexOf(node.dataset.svgNode);
    node.dataset.state = pos === index ? 'active' : pos < index ? 'done' : 'pending';
  }

  const progress = document.querySelector('#conduit-progress');
  if (progress) {
    const widths = [110, 320, 530, 740];
    progress.setAttribute('width', String(widths[index] ?? 110));
  }

  const panel = document.querySelector('#sim-detail-panel');
  const badge = document.querySelector('#sim-badge');
  const title = document.querySelector('#sim-title');
  const summary = document.querySelector('#sim-summary');
  const fileLabel = document.querySelector('#sim-file-label');
  const modeLabel = document.querySelector('#sim-mode-label');
  const log = document.querySelector('#sim-log');
  const guardrail = document.querySelector('#sim-guardrail');

  if (badge) {
    badge.textContent = gate.badge;
    badge.dataset.tone = gate.tone;
  }
  if (title) title.textContent = gate.title;
  if (summary) summary.textContent = gate.summary;
  if (fileLabel) fileLabel.textContent = gate.fileLabel;
  if (modeLabel && gate.modeLabel) modeLabel.textContent = gate.modeLabel;
  if (log) log.textContent = gate.lines.join('\n');
  if (guardrail) guardrail.textContent = gate.guardrail;

  if (panel && animate && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
    panel.classList.remove('panel-animate');
    void panel.offsetWidth;
    panel.classList.add('panel-animate');
  }
}

function stopReplay() {
  if (replayTimer) {
    clearTimeout(replayTimer);
    replayTimer = null;
  }
  const btn = document.querySelector('#replay-run');
  if (btn) {
    btn.dataset.playing = 'false';
    btn.textContent = MESSAGES[activeLocale].simulator.replayBtn;
  }
}

function startReplay() {
  stopReplay();
  const btn = document.querySelector('#replay-run');
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const stepDelay = reduced ? 600 : 1250;
  let step = 0;

  if (btn) {
    btn.dataset.playing = 'true';
    btn.textContent = MESSAGES[activeLocale].simulator.replayingBtn;
  }

  const tick = () => {
    renderGate(GATE_ORDER[step], { animate: true });
    step += 1;
    if (step < GATE_ORDER.length) {
      replayTimer = setTimeout(tick, stepDelay);
    } else {
      replayTimer = setTimeout(() => stopReplay(), 900);
    }
  };
  tick();
}

const copyTimers = new WeakMap();
function resetCopyButtons() {
  const label = MESSAGES[activeLocale].setup.copyButton;
  for (const button of document.querySelectorAll('[data-copy]')) {
    clearTimeout(copyTimers.get(button));
    button.textContent = label;
  }
}

function applyLocale(locale, { persist = false } = {}) {
  const next = SUPPORTED_LOCALES.includes(locale) ? locale : FALLBACK_LOCALE;
  activeLocale = next;
  if (persist) safeStorageSet(STORAGE_KEY, next);

  document.documentElement.lang = next;
  const bundle = MESSAGES[next];
  document.title = bundle.meta.title;
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute('content', bundle.meta.description);

  for (const el of document.querySelectorAll('[data-i18n]')) {
    const val = resolveMessage(next, el.dataset.i18n);
    if (typeof val === 'string') el.textContent = val;
  }
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    const val = resolveMessage(next, el.dataset.i18nAria);
    if (typeof val === 'string') el.setAttribute('aria-label', val);
  }
  for (const link of document.querySelectorAll('[data-locale-link]')) {
    const target = link.dataset.localeLink;
    if (target === next) {
      link.setAttribute('aria-current', 'page');
      link.setAttribute('aria-pressed', 'true');
    } else {
      link.removeAttribute('aria-current');
      link.setAttribute('aria-pressed', 'false');
    }
  }
  const footerLang = document.querySelector('[data-footer-lang]');
  if (footerLang) {
    const other = next === 'en' ? 'zh-CN' : 'en';
    footerLang.dataset.localeSwitch = other;
    footerLang.lang = other;
    footerLang.textContent = bundle.footer.otherLangLabel;
  }

  const replayBtn = document.querySelector('#replay-run');
  if (replayBtn) {
    replayBtn.textContent = replayBtn.dataset.playing === 'true'
      ? bundle.simulator.replayingBtn
      : bundle.simulator.replayBtn;
  }

  renderGate(activeGate, { animate: false });
  resetCopyButtons();
}

function setupLanguageSwitchers() {
  for (const link of document.querySelectorAll('[data-locale-link], [data-footer-lang]')) {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const target = link.dataset.localeLink ?? link.dataset.localeSwitch;
      if (target) applyLocale(target, { persist: true });
    });
  }
}

function setupSimulator() {
  for (const btn of document.querySelectorAll('[data-gate-btn]')) {
    btn.addEventListener('click', () => {
      stopReplay();
      renderGate(btn.dataset.gateBtn, { animate: true });
    });
  }
  const replay = document.querySelector('#replay-run');
  if (replay) {
    replay.hidden = false;
    replay.addEventListener('click', () => {
      if (replay.dataset.playing === 'true') stopReplay();
      else startReplay();
    });
  }
}

function setupCopyButtons() {
  const status = document.querySelector('#copy-status');
  for (const button of document.querySelectorAll('[data-copy]')) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      const source = document.getElementById(button.dataset.copy);
      const bundle = MESSAGES[activeLocale].setup;
      let copied = false;
      if (source && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(source.textContent.trim());
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (copied) {
        button.textContent = bundle.copiedButton;
        if (status) {
          status.textContent = button.dataset.copy === 'mcp-command'
            ? bundle.copiedMcpStatus
            : bundle.copiedWorkbenchStatus;
        }
      } else {
        button.textContent = bundle.copyFallbackButton;
        if (status) status.textContent = bundle.copyErrorStatus;
      }
      clearTimeout(copyTimers.get(button));
      copyTimers.set(button, setTimeout(() => {
        button.textContent = MESSAGES[activeLocale].setup.copyButton;
      }, 2200));
    });
  }
}

function setupSurfaceHighlights() {
  if (!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
  for (const card of document.querySelectorAll('.surface-lit')) {
    let frame = 0;
    card.addEventListener('pointermove', (event) => {
      if (frame) return;
      const { clientX, clientY } = event;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--px', `${Math.round(clientX - rect.left)}px`);
        card.style.setProperty('--py', `${Math.round(clientY - rect.top)}px`);
      });
    }, { passive: true });
  }
}

function setupNavAndScrollReveal() {
  if (typeof IntersectionObserver !== 'function') return;

  const navLinks = [...document.querySelectorAll('.site-nav a[href^="#"]')];
  const sections = navLinks.map((link) => document.querySelector(link.getAttribute('href'))).filter(Boolean);
  if (sections.length) {
    const navObserver = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (!visible[0]) return;
      const activeId = `#${visible[0].target.id}`;
      for (const link of navLinks) {
        if (link.getAttribute('href') === activeId) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }, { rootMargin: '-25% 0px -55% 0px', threshold: 0.05 });
    for (const section of sections) navObserver.observe(section);
  }

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const supportsViewTimeline = typeof CSS !== 'undefined' && CSS.supports?.('animation-timeline', 'view()');
  if (!reduced && !supportsViewTimeline) {
    const groups = [...document.querySelectorAll('.reveal-group')];
    const observer = new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.remove('reveal-fallback-pending');
        entry.target.classList.add('reveal-fallback-visible');
        obs.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    for (const group of groups) {
      if (group.getBoundingClientRect().top > window.innerHeight * 0.92) {
        group.classList.add('reveal-fallback-pending');
        observer.observe(group);
      }
    }
  }
}

const initialLocale = detectInitialLocale();
applyLocale(initialLocale, { persist: false });
setupLanguageSwitchers();
setupSimulator();
setupCopyButtons();
setupSurfaceHighlights();
setupNavAndScrollReveal();
