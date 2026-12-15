import { renderFlights, invalidateFlightsOnLeave } from './flights.ts';
import { createDraft, renderDraft, renderLogin, renderOrder, renderOrders } from './orders.ts';
import type { Navigate } from './orders.ts';
import { api, app, icon, message } from './ui.ts';

let user: string | null = null;
let renderNumber = 0;
app.innerHTML = '<a class="skip" href="#main">Skip to content</a><header class="header"><div class="header-inner" id="navigation"></div></header><div id="view"></div>' +
  '<footer class="footer"><div><a data-route href="/flights">Ctrip Travel</a><span>Local flight booking demo · No real charges</span></div></footer>';
const navigation = document.querySelector('#navigation')!;
const view = document.querySelector('#view')!;

function header() {
  const active = location.pathname.startsWith('/orders') ? 'orders' : location.pathname === '/flights' ? 'flights' : '';
  navigation.innerHTML = '<a class="brand" data-route href="/flights"><img src="/mark.svg" width="35" height="35" alt=""><span>Ctrip <b>Travel</b></span></a>' +
    '<nav aria-label="Main navigation"><a class="nav-flights" data-route href="/flights"' + (active === 'flights' ? ' aria-current="page"' : '') + '>' + icon('plane') + ' Flights</a></nav>' +
    '<div class="header-right"><span class="language" title="English">' + icon('globe') + ' EN</span>' +
    (user ? '<a class="account" data-route href="/orders"' + (active === 'orders' ? ' aria-current="page"' : '') + '>' + icon('user') + ' My account</a><button class="sign-out" id="logout" type="button">Log out</button>'
      : '<a class="account" data-route href="/login">' + icon('user') + ' Log in</a>') + '</div>';
}
const navigate: Navigate = (path, options) => {
  if (options?.replace) history.replaceState(null, '', path);
  else if (path !== location.pathname + location.search) history.pushState(null, '', path);
  render(options?.notice, true);
};
function render(notice = '', focus = false) {
  const current = ++renderNumber;
  const path = location.pathname;
  invalidateFlightsOnLeave();
  header();
  const root = document.createElement('main');
  root.id = 'main';
  root.className = path === '/flights' ? 'flights-main' : 'inner-page';
  view.replaceChildren(root);
  if (focus) window.scrollTo(0, 0);
  if (path === '/flights') {
    document.title = 'Flights · Ctrip Travel';
    renderFlights(root, (flight, fare) => {
      createDraft(flight, fare);
      navigate('/checkout');
    }, notice);
    if (focus) {
      const title = root.querySelector('h1')!;
      title.tabIndex = -1;
      title.focus();
    }
  } else if (path === '/checkout') {
    document.title = 'Checkout · Ctrip Travel';
    void renderDraft(root, navigate, user);
  } else if (path === '/login') {
    document.title = 'Log in · Ctrip Travel';
    const fromOrders = new URLSearchParams(location.search).get('next') === 'orders';
    renderLogin(root, name => {
      user = name;
      if (current === renderNumber) navigate(fromOrders ? '/orders' : '/flights', { replace: true });
      else header();
    }, fromOrders);
  } else if (path === '/orders') {
    document.title = 'Orders · Ctrip Travel';
    const group = new URLSearchParams(location.search).get('group');
    void renderOrders(root, navigate, group === 'upcoming' || group === 'past' ? group : '');
  } else {
    const match = /^\/(checkout|orders)\/(CT-[A-F0-9]{12})(\/payment)?$/.exec(path);
    document.title = (match?.[3] ? 'Alipay' : 'Order details') + ' · Ctrip Travel';
    if (match) void renderOrder(root, navigate, match[2], '/' + match[1], !!match[3]);
    else {
      root.innerHTML = '<div class="inner-head"><h1 tabindex="-1">Page unavailable</h1><p>This page could not be found.</p></div><a class="primary" data-route href="/flights">Back to Flights</a>';
      root.querySelector('h1')!.focus();
    }
  }
}
document.addEventListener('click', async event => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest('#logout')) {
    try { await api('logout', {}); user = null; navigate('/flights'); }
    catch {
      navigation.querySelector('.header-error')?.remove();
      navigation.insertAdjacentHTML('beforeend', '<div class="header-error">' + message('Could not log out. Try again.', true) + '</div>');
    }
    return;
  }
  const link = event.target.closest<HTMLAnchorElement>('a[data-route]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.pathname + link.search);
});
window.addEventListener('popstate', () => render('', true));
if (location.pathname === '/') history.replaceState(null, '', '/flights');
render();
const initial = renderNumber;
void api<{ user: string | null }>('session').then(session => {
  if (initial !== renderNumber && user) return;
  user = session.user;
  header();
  if (initial === renderNumber && location.pathname === '/checkout' && user) render();
}).catch(() => {});
