const html = document.documentElement;
const english = html.lang === 'en';
const languageLink = document.querySelector('.language');
const localeKey = 'appfoundry.site.locale';
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
const narrow = matchMedia('(max-width: 49.99rem)');
const settings = getComputedStyle(html);
const duration = token => Number.parseFloat(settings.getPropertyValue(token));
const easing = settings.getPropertyValue('--ease').trim();

function preferredLanguage() {
  try {
    const saved = localStorage.getItem(localeKey);
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch { /* Direct links work without storage. */ }
  for (const tag of navigator.languages ?? [navigator.language]) {
    const language = tag.toLowerCase().split('-')[0];
    if (language === 'en' || language === 'zh') return language;
  }
  return 'zh-CN';
}

if (!english && location.protocol === 'file:') languageLink.href += 'index.html';
languageLink.search = location.search;
languageLink.hash = location.hash;
if (!english && location.pathname.endsWith('/') && preferredLanguage() === 'en') {
  location.replace(languageLink.href);
}
window.addEventListener('hashchange', () => { languageLink.hash = location.hash; });
languageLink.addEventListener('click', () => {
  try { localStorage.setItem(localeKey, languageLink.hreflang); } catch { /* Optional. */ }
});

const menu = document.querySelector('.menu-toggle');
const nav = menu.closest('nav');
function closeMenu() {
  menu.setAttribute('aria-expanded', 'false');
}
menu.hidden = false;
menu.addEventListener('click', () => {
  menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
});
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) closeMenu();
});
nav.addEventListener('focusout', event => {
  if (event.relatedTarget && !nav.contains(event.relatedTarget)) closeMenu();
});
nav.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    closeMenu();
    menu.focus();
  }
});
narrow.addEventListener('change', closeMenu);
html.classList.add('enhanced');
if (!CSS.supports('animation-timeline: view()') && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) entry.target.classList.toggle('revealed', entry.isIntersecting);
  });
  document.querySelectorAll('.chapter').forEach(chapter => observer.observe(chapter));
}

const device = document.querySelector('.device');
const machine = device.querySelector('.machine');
const hint = device.querySelector('.handle span');
const assemble = hint.textContent;
device.disabled = false;
device.addEventListener('click', () => {
  const joined = device.getAttribute('aria-pressed') === 'false';
  device.setAttribute('aria-pressed', String(joined));
  hint.textContent = joined ? (english ? 'Explode view' : '点击拆分') : assemble;
});
function centerDevice() {
  machine.style.removeProperty('--yaw');
  machine.style.removeProperty('--pitch');
}
device.addEventListener('pointermove', event => {
  if (!motion.matches || event.pointerType !== 'mouse') return;
  const rect = device.getBoundingClientRect();
  machine.style.setProperty('--yaw', ((event.clientX - rect.left) / rect.width - .5) * 15 + 'deg');
  machine.style.setProperty('--pitch', (.5 - (event.clientY - rect.top) / rect.height) * 13 + 'deg');
});
device.addEventListener('pointerleave', centerDevice);
motion.addEventListener('change', centerDevice);

// Only the selected panel is interactive. The old one stays painted for its
// exit, even when the user reverses direction before the animation ends.
const query = new URLSearchParams(location.search);
function switcher(root) {
  const key = root.dataset.deck;
  const tabs = [...root.querySelectorAll('[role=tab]')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const track = root.querySelector('.tabs');
  const marker = root.querySelector('.indicator');
  const stage = root.querySelector('.stage');
  const running = new Map();
  let current = -1;
  track.hidden = false;

  function align() {
    const tab = tabs[current];
    marker.style.transform = 'translateX(' + tab.offsetLeft + 'px) scaleX(' + tab.offsetWidth + ')';
  }
  function finish() {
    for (const [panel, animation] of running) {
      animation.cancel();
      panel.classList.remove('leaving');
    }
    running.clear();
  }
  function move(panel, frames, time) {
    const animation = panel.animate(frames, { duration: time, easing: 'cubic-bezier(.32,.04,.23,1)' });
    running.set(panel, animation);
    animation.onfinish = () => {
      if (running.get(panel) !== animation) return;
      panel.classList.remove('leaving');
      running.delete(panel);
    };
  }
  function select(index, focus = false) {
    if (focus) tabs[index].focus({ preventScroll: true });
    if (current === index) return;
    const old = panels[current];
    const target = panels[index];
    const forward = index > current ? 1 : -1;
    const start = panel => ({ transform: getComputedStyle(panel).transform });
    const outgoing = old && start(old);
    const incoming = running.has(target) && start(target);
    finish();
    current = index;
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
      panels[i].inert = i !== index;
    });
    align();
    const next = new URL(languageLink.href);
    if (index) next.searchParams.set(key, index + 1);
    else next.searchParams.delete(key);
    languageLink.href = next.href;
    if (old) {
      const address = new URL(location.href);
      address.search = next.search;
      try { history.replaceState(history.state, '', address); } catch { /* file: can disallow URL changes. */ }
    }
    if (!old || !motion.matches || !target.animate) return;
    const time = duration('--panel');
    // Slide the two surfaces edge to edge. Cross-fading them would print two
    // paragraphs on top of one another in the middle of a transition.
    const shift = sign => ({ transform: (key === 'step' ? 'translateX(' : 'translateY(') + sign * 106 + '%)' });
    old.classList.add('leaving');
    move(old, [outgoing, shift(-forward)], time);
    move(target, [incoming || shift(forward), { transform: 'none' }], time);
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', event => {
      const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1 }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      select(next, true);
    });
  });
  for (const button of stage.querySelectorAll('[data-go]')) {
    button.hidden = false;
    button.addEventListener('click', () => {
      const index = Number(button.dataset.go);
      select(index);
      panels[index].focus({ preventScroll: true });
    });
  }
  // Horizontal touch gestures leave vertical scrolling to the browser.
  let touch;
  stage.addEventListener('touchstart', event => {
    touch = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  stage.addEventListener('touchend', event => {
    if (!touch) return;
    const dx = event.changedTouches[0].clientX - touch.clientX;
    const dy = event.changedTouches[0].clientY - touch.clientY;
    touch = null;
    const next = current - Math.sign(dx);
    if (Math.abs(dx) > Math.max(48, 1.6 * Math.abs(dy)) && panels[next]) select(next);
  }, { passive: true });
  motion.addEventListener('change', finish);
  const requested = Number(query.get(key)) - 1;
  select(tabs[requested] ? requested : 0);
  new ResizeObserver(align).observe(track);
  return select;
}
const showStep = switcher(document.querySelector('#workflow'));
switcher(document.querySelector('#evidence'));
document.querySelector('[data-try]').addEventListener('click', () => showStep(1));

const links = [...document.querySelectorAll('#links a')];
function highlightSection() {
  const active = links.findLast(link => document.querySelector(link.hash).getBoundingClientRect().top < innerHeight * .45);
  const atBottom = scrollY + innerHeight >= html.scrollHeight - 4;
  for (const link of links) {
    if (link === (atBottom ? links.at(-1) : active)) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
let scheduled = false;
function scheduleHighlight() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; highlightSection(); });
}
window.addEventListener('scroll', scheduleHighlight, { passive: true });
window.addEventListener('resize', scheduleHighlight);
highlightSection();

// The public Xiange example has one batch and one reversible deduction.
// Keep its local state separate from the linked app and the private workbench.
const inventoryKey = 'appfoundry.site.xiange.strawberries';
const quantity = document.getElementById('quantity');
const consume = document.getElementById('consume');
const outcome = document.getElementById('outcome');
const useLabel = consume.textContent;
let deducted = false;
try { deducted = localStorage.getItem(inventoryKey) === '1'; } catch { /* In-memory mode. */ }
consume.hidden = false;
outcome.hidden = false;
function showBatch() {
  quantity.textContent = deducted ? '1' : '2';
  consume.textContent = deducted ? (english ? 'Undo' : '撤销') : useLabel;
  outcome.textContent = deducted ? (english ? 'Used one portion' : '已用掉一份草莓') : (english ? 'Restored to two' : '已恢复到两份');
}
if (deducted) showBatch();
motion.addEventListener('change', () => quantity.getAnimations().forEach(animation => animation.cancel()));
consume.addEventListener('click', () => {
  deducted = !deducted;
  showBatch();
  try { localStorage.setItem(inventoryKey, quantity.textContent); } catch { /* In-memory mode. */ }
  if (motion.matches && quantity.animate) {
    quantity.getAnimations().forEach(animation => animation.cancel());
    quantity.animate([{ transform: 'translateY(' + (deducted ? '-.5em' : '.5em') + ')', opacity: .35 },
      { transform: 'none', opacity: 1 }], { duration: duration('--track'), easing });
  }
});

const copyStatus = document.querySelector('#copy-status');
for (const button of document.querySelectorAll('[data-copy]')) {
  const code = document.getElementById(button.dataset.copy);
  const label = button.querySelector('span');
  const initialLabel = label.textContent;
  let resetTimer;
  button.hidden = false;
  button.addEventListener('click', async () => {
    clearTimeout(resetTimer);
    copyStatus.textContent = '';
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = english ? 'Copied' : '已复制';
      copyStatus.textContent = label.textContent + ' ' + code.parentElement.getAttribute('aria-label');
    } catch {
      code.parentElement.focus();
      window.getSelection().selectAllChildren(code);
      label.textContent = english ? 'Copy manually' : '请手动复制';
      copyStatus.textContent = english
        ? 'Clipboard unavailable. The command is selected for manual copying.'
        : '无法访问剪贴板。命令已选中，请手动复制。';
    }
    resetTimer = setTimeout(() => { label.textContent = initialLabel; }, 2400);
  });
}
