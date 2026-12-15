const $ = selector => document.querySelector(selector);
const root = document.documentElement;
const translate = (zh, en) => root.lang === 'en' ? en : zh;
const storage = {
  read(key) {
    try { return JSON.parse(localStorage.getItem('af-direct-' + key)); }
    catch { return null; }
  },
  save(key, value) {
    try { localStorage.setItem('af-direct-' + key, JSON.stringify(value)); return true; }
    catch { return false; }
  },
};

const tabs = [...document.querySelectorAll('.steps a')].filter(item => item instanceof HTMLAnchorElement);
const activate = tab => {
  const next = tabs.indexOf(tab);
  const previous = tabs.findIndex(item => item.getAttribute('aria-selected') === 'true');
  $('.steps').style.setProperty('--tab-x', next * 100 + '%');
  $('.panels').style.setProperty('--offset', previous > next ? '-12px' : '12px');
  for (const item of tabs) {
    const active = item === tab;
    item.setAttribute('aria-selected', String(active));
    item.tabIndex = active ? 0 : -1;
    $(item.hash).hidden = !active;
  }
};
function syncTab() {
  const target = tabs.find(item => item.hash === location.hash);
  if (target && $(target.hash).hidden) {
    activate(target);
    $('#workflow').scrollIntoView({ behavior: 'instant' });
  }
}
$('.steps').setAttribute('role', 'tablist');
for (const [index, tab] of tabs.entries()) {
  tab.id = 'tab-' + index;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', tab.hash.slice(1));
  const article = $(tab.hash);
  article.setAttribute('role', 'tabpanel');
  article.setAttribute('aria-labelledby', tab.id);
  article.tabIndex = 0;
  tab.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    activate(tab);
    history.replaceState(null, '', tab.hash);
  });
  tab.addEventListener('keydown', event => {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    target.focus();
    target.click();
  });
}
activate(tabs[0]);
window.addEventListener('hashchange', syncTab);
$('.shelf-footer a').addEventListener('click', event => {
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    activate(tabs.find(tab => tab.hash === event.currentTarget.hash));
  }
});

function normalize(raw) {
  try {
    const url = new URL(raw);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { return null; }
  return null;
}
const stored = storage.read('links');
const links = new Set(Array.isArray(stored) ? stored.map(normalize).filter(Boolean) : []);
function showLinks() {
  const list = $('#items');
  list.replaceChildren();
  for (const url of links) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = url;
    link.textContent = url;
    link.rel = 'noreferrer';
    link.target = '_blank';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = translate('删除', 'Remove');
    remove.setAttribute('aria-label', remove.textContent + ' ' + url);
    remove.addEventListener('click', () => {
      links.delete(url);
      updateList(translate('已删除链接。', 'Link removed.'));
      $('#url').focus();
    });
    item.append(link, remove);
    list.append(item);
  }
}
function updateList(message) {
  showLinks();
  $('#saved').textContent = storage.save('links', [...links]) ? message :
    translate('本地存储不可用，本次更改仅在当前页面有效。', 'Storage unavailable. Changes last only until reload.');
  syncBookmarks($('#saved').textContent === message ? message : translate('仅本页有效', 'This page only'));
}
$('#reading').hidden = false;
$('#reading').addEventListener('submit', event => {
  event.preventDefault();
  const url = normalize($('#url').value);
  if (!url) {
    $('#saved').textContent = translate('请输入不含登录信息的 HTTP 或 HTTPS 链接。', 'Enter an HTTP or HTTPS link without credentials.');
  } else if (links.has(url)) {
    $('#saved').textContent = translate('清单里已经有这条链接。', 'Already in your list.');
  } else {
    links.add(url);
    updateList(translate('链接已保存在本机。', 'Link saved locally.'));
  }
});

const bookmarks = [...document.querySelectorAll('button[data-book]')];
$('.live').hidden = false;
function toggleLink(url) {
  const saved = links.has(url);
  if (saved) links.delete(url);
  else links.add(url);
  return !saved;
}

function syncBookmarks(message) {
  for (const button of bookmarks) {
    const title = button.closest('.book').querySelector('strong').textContent;
    button.setAttribute('aria-label', translate('收藏 ', 'Bookmark ') + title);
    button.setAttribute('aria-pressed', String(links.has(button.getAttribute('data-book'))));
  }
  $('#book-status').textContent = message || translate('点击书签试试', 'Try a bookmark');
}

const motion = matchMedia('(prefers-reduced-motion: no-preference)');
let pulse;
function sendSignal() {
  pulse?.cancel();
  if (motion.matches) {
    pulse = $('.cable path+path').animate([
      { strokeDashoffset: 1 }, { strokeDashoffset: 0 },
    ], { duration: 320, easing: 'ease-out' });
  }
}
motion.addEventListener('change', () => pulse?.cancel());
for (const button of bookmarks) {
  if (!(button instanceof HTMLButtonElement)) continue;
  button.hidden = false;
  button.addEventListener('click', () => {
    const saved = toggleLink(button.dataset.book);
    $('.machine').dataset.action = saved ? 'save' : 'remove';
    sendSignal();
    updateList(saved ? translate('已加入阅读清单', 'Saved to your list') : translate('已从清单移除', 'Removed from list'));
  });
}

for (const button of document.querySelectorAll('.copy')) {
  if (!(button instanceof HTMLButtonElement)) continue;
  button.hidden = false;
  let reset;
  button.addEventListener('click', async () => {
    const code = button.closest('.command').querySelector('code');
    const status = $('#copy-status');
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = translate('已复制到剪贴板。', 'Copied to clipboard.');
      button.dataset.done = 'true';
      button.querySelector('use').setAttribute('href', '#tick');
      clearTimeout(reset);
      reset = setTimeout(() => {
        delete button.dataset.done;
        button.querySelector('use').setAttribute('href', '#clip');
      }, 1500);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = translate('命令已选中，请手动复制。', 'Command selected. Copy it manually.');
    }
  });
}
const chineseTitle = document.title;
function setLanguage(language) {
  root.lang = language === 'en' ? 'en' : 'zh-CN';
  document.title = translate(chineseTitle, 'AppFoundry by Symmetriad AI · Define done. Prove it works.');
  $('.steps').setAttribute('aria-label', translate('工作流程', 'Workflow'));
  $('#copy-status').textContent = '';
  $('#saved').textContent = '';
  showLinks();
  syncBookmarks();
}
$('#language').hidden = false;
$('#language').onclick = () => {
  const boundary = $('header').getBoundingClientRect().bottom + 20;
  const section = [...document.querySelectorAll('main section')].reverse().find(node => node.getBoundingClientRect().top <= boundary);
  const before = section?.getBoundingClientRect().top;
  setLanguage(translate('en', 'zh-CN'));
  storage.save('language', root.lang);
  if (section) window.scrollBy({top: section.getBoundingClientRect().top - before, behavior: 'instant'});
};
setLanguage(storage.read('language') ?? (navigator.language.startsWith('zh') ? 'zh-CN' : 'en'));
syncTab();

if ('IntersectionObserver' in window) {
  const reveal = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      target.classList.add('arrived');
      reveal.unobserve(target);
    }
  }, { rootMargin: '0px 0px -4% 0px' });
  document.querySelectorAll('.heading, .steps, .setup>div, .command, .faq>div, .faq h2').forEach(node => reveal.observe(node));
}

const navigation = [...document.querySelectorAll('nav a')].filter(link => link instanceof HTMLAnchorElement).reverse();
let activeLink;
let frame;
function updateNavigation() {
  frame = undefined;
  const boundary = $('header').offsetHeight + 12;
  const atEnd = scrollY > 0 && scrollY + innerHeight >= root.scrollHeight - 2;
  const current = atEnd ? navigation.find(link => link.hash === location.hash && $(link.hash).getBoundingClientRect().top >= boundary - 16) ?? navigation[0]
    : navigation.find(link => $(link.hash).getBoundingClientRect().top <= boundary);
  if (current === activeLink) return;
  activeLink?.removeAttribute('aria-current');
  current?.setAttribute('aria-current', 'location');
  activeLink = current;
}
function scheduleNavigation() {
  frame ??= requestAnimationFrame(updateNavigation);
}
for (const event of ['scroll', 'resize', 'hashchange']) window.addEventListener(event, scheduleNavigation);
updateNavigation();
