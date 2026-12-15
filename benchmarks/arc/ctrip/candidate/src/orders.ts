import { city, dateLabel, money } from './model.ts';
import type { Fare, Flight, Order } from './model.ts';
import { api, codeOf, escape, icon, message } from './ui.ts';

export type Navigate = (path: string, options?: { replace?: boolean; notice?: string }) => void;
interface OrderResponse { order: Order; now: number }
interface OrderList { orders: Order[]; now: number }
interface Draft { key: string; submission: string; flight: Flight; fare: Fare; passenger: string }
const draftKey = 'travel:checkout-draft';
const refKey = (ref: string) => 'travel:checkout:' + ref;
export const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
export function createDraft(flight: Flight, fareId: string) {
  const fare = flight.fares.find(item => item.id === fareId);
  if (fare) saveDraft({ key: randomKey(), submission: randomKey(), flight, fare, passenger: '' });
}
function saveDraft(draft: Draft) { sessionStorage.setItem(draftKey, JSON.stringify(draft)); }
function getDraft(): Draft | undefined {
  const raw = sessionStorage.getItem(draftKey);
  return raw ? JSON.parse(raw) as Draft : undefined;
}
const readTitle = (root: HTMLElement) => root.querySelector<HTMLElement>('h1')?.focus();
const alertBox = (root: HTMLElement, text: string) => { root.querySelector('.error-slot')!.innerHTML = message(text, true); };
const heading = (title: string, details = '') => '<div class="inner-head"><h1 tabindex="-1">' + title + '</h1>' + details + '</div>';
const back = (path: string, name: string) => '<a class="back-link" data-route href="' + path + '">← ' + name + '</a>';
function unavailable() {
  return heading('Order unavailable', '<p>This order could not be found or is unavailable in this checkout.</p>') +
    '<a data-route class="secondary" href="/flights">Back to Flights</a>';
}
function errorView(root: HTMLElement, title: string, text: string, retry: () => void, backLink = '') {
  root.innerHTML = backLink + heading(title) + message(text, true) + '<button class="secondary" id="retry-view">Retry</button>';
  root.querySelector('#retry-view')!.addEventListener('click', retry);
  root.querySelector<HTMLElement>('#retry-view')!.focus();
}
function itinerary(flight: Flight, fare: Fare) {
  return `<div class="ticket">
    <div class="ticket-top"><span>${icon('plane')} FLIGHT ITINERARY</span><strong>${flight.number}</strong></div>
    <div class="ticket-route"><div><small>DEPARTURE</small><b>${flight.from}</b><strong>${city(flight.from)}</strong><span>${flight.depart}</span></div>
    <div class="ticket-track"><small>${flight.duration}</small><span>${icon('plane')}</span><small>Nonstop</small></div>
    <div><small>ARRIVAL</small><b>${flight.to}</b><strong>${city(flight.to)}</strong><span>${flight.arrive}</span></div></div>
    <div class="ticket-meta"><span>${icon('calendar')} ${dateLabel(flight.date)}</span><span>${flight.airline} · Local airport times</span></div>
    <div class="ticket-total"><span><strong>${fare.name}</strong><small>${fare.baggage}</small></span><span><small>Total</small><strong>${money(fare.amount)}</strong></span></div>
    </div>`;
}
function rules(fare: Fare) {
  return '<section class="surface rules"><h2>Fare rules</h2><dl><dt>Baggage</dt><dd>' + fare.baggage + '</dd><dt>Changes</dt><dd>' + fare.changes + '</dd><dt>Refunds</dt><dd>' + fare.refunds + '</dd></dl></section>';
}
function countdown(elapsed: number) {
  const seconds = Math.max(0, Math.ceil(elapsed / 1000));
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
function trackDeadlines(root: HTMLElement, now: number, refresh: () => void) {
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-deadline]')];
  if (!nodes.length) return;
  const started = performance.now();
  const tick = () => {
    if (!nodes[0].isConnected) { clearInterval(timer); return; }
    let due = false;
    for (const node of nodes) {
      const left = Number(node.dataset.deadline) - now - (performance.now() - started);
      node.textContent = countdown(left);
      if (left <= 0) due = true;
    }
    if (due) { clearInterval(timer); refresh(); }
  };
  const timer = window.setInterval(tick, 250);
  tick();
}
function deadline(order: Order, now: number) {
  return '<div class="countdown">' + icon('clock') + '<span>Time remaining</span> <time data-deadline="' + order.deadline + '">' + countdown(order.deadline - now) + '</time></div>';
}
function status(order: Order) {
  return '<span class="status ' + order.status.toLowerCase() + '">' + order.status + '</span>';
}
function closedText(order: Order) {
  return order.reason === 'expired' ? 'The payment deadline expired. This order is closed.' : 'This order was cancelled. No payment was taken.';
}

export async function renderDraft(root: HTMLElement, navigate: Navigate, user: string | null) {
  const draft = getDraft();
  if (!draft) {
    root.innerHTML = heading('Checkout', '<p>Choose a flight and fare to continue.</p>') + '<a class="primary" data-route href="/flights">Find flights</a>';
    readTitle(root);
    return;
  }
  const route = { flightId: draft.flight.id, fareId: draft.fare.id };
  root.innerHTML = back('/flights', 'Back to Flights') + heading('Checkout') + message('Checking fare availability…');
  try {
    await api('flights/check', route);
  } catch (error) {
    if (!root.isConnected) return;
    if (codeOf(error) === 'fare-unavailable') navigate('/flights', { replace: true, notice: 'That fare is no longer available. Your original search is still here.' });
    else errorView(root, 'Checkout', 'Could not check this fare. Please try again.', () => { void renderDraft(root, navigate, user); }, back('/flights', 'Back to Flights'));
    return;
  }
  if (!root.isConnected) return;
  root.innerHTML = back('/flights', 'Back to Flights') + heading('Review your flight', '<p>Check the itinerary and enter the passenger name to book.</p>') +
    '<div class="detail-grid"><div>' + itinerary(draft.flight, draft.fare) + '</div><form class="surface booking-form" novalidate>' +
    '<h2>Passenger details</h2><label><span>Passenger name</span><input name="passenger" maxlength="100" autocomplete="off" value="' + escape(draft.passenger) + '" placeholder="Full name"></label>' +
    '<p class="muted">' + (user ? 'Booking for your account · ' + escape(user) : 'Guest checkout') + '. You can use a synthetic name for this demo.</p><div class="error-slot"></div>' +
    '<button class="primary" data-primary-action>Submit order ' + icon('arrow') + '</button></form></div>';
  const form = root.querySelector('form')!;
  const passenger = form.querySelector('input')!;
  const submit = form.querySelector('button')!;
  passenger.addEventListener('input', () => { draft.passenger = passenger.value; saveDraft(draft); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!passenger.value.trim()) {
      alertBox(root, 'Enter a passenger name.');
      passenger.focus();
      return;
    }
    submit.disabled = true;
    root.querySelector('.error-slot')!.innerHTML = '';
    try {
      const { order } = await api<OrderResponse>('orders', { ...route, submission: draft.submission, passenger: passenger.value }, draft.key);
      sessionStorage.setItem(refKey(order.ref), draft.key);
      if (getDraft()?.submission === draft.submission) sessionStorage.removeItem(draftKey);
      if (root.isConnected) navigate('/checkout/' + order.ref, { replace: true });
    } catch (error) {
      if (!root.isConnected) return;
      if (codeOf(error) === 'fare-unavailable') navigate('/flights', { replace: true, notice: 'That fare is no longer available. Your original search is still here.' });
      else alertBox(root, codeOf(error) === 'invalid-passenger' ? 'Enter a valid passenger name.' : 'Could not save the order. Your details are still here. Try again.');
    } finally {
      submit.disabled = false;
      if (root.isConnected) submit.focus();
    }
  });
  readTitle(root);
}

export function renderLogin(root: HTMLElement, authenticated: (user: string) => void, fromOrders: boolean) {
  root.innerHTML = '<div class="login-layout">' + back('/flights', 'Back to Flights') + heading('Log in', '<p>Access your account bookings and itineraries.</p>') +
    (fromOrders ? message('Log in to open your Orders.') : '') +
    '<form class="surface booking-form" novalidate><label><span>Username</span><input name="username" autocomplete="username"></label>' +
    '<label><span>Password</span><input type="password" name="password" autocomplete="current-password"></label><div class="error-slot"></div>' +
    '<button class="primary" data-primary-action>Log in</button></form><details class="demo-credentials"><summary>Demo account details</summary><p>Username <code>ctrip_user</code><br>Password <code>Travel1234</code></p></details></div>';
  const form = root.querySelector('form')!;
  const submit = form.querySelector('button')!;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const fields = new FormData(form);
    submit.disabled = true;
    try {
      const { user } = await api<{ user: string }>('login', Object.fromEntries(fields));
      authenticated(user);
    } catch (error) {
      if (!root.isConnected) return;
      alertBox(root, codeOf(error) === 'invalid-credentials' ? 'Check your username and password and try again.' : 'The local sign-in service is unavailable. Try again.');
      form.querySelector('input')!.focus();
    } finally { submit.disabled = false; }
  });
  readTitle(root);
}

async function startPayment(button: HTMLButtonElement, root: HTMLElement, ref: string, prefix: string, navigate: Navigate, update: (response: OrderResponse) => void) {
  if (button.disabled) return;
  button.disabled = true;
  const guest = prefix === '/checkout' ? sessionStorage.getItem(refKey(ref)) ?? undefined : undefined;
  try {
    const response = await api<OrderResponse>('orders/' + ref + '/pay', {}, guest);
    if (!root.isConnected || !button.isConnected) return;
    if (response.order.status === 'Unpaid' && response.order.attempt) navigate(prefix + '/' + ref + '/payment');
    else update(response);
  } catch (error) {
    if (!root.isConnected || !button.isConnected) return;
    if (codeOf(error) === 'unavailable') {
      root.innerHTML = unavailable();
      readTitle(root);
    } else {
      alertBox(root, 'Could not start Alipay. Try Pay now again.');
      button.disabled = false;
      button.focus();
    }
  }
}
export async function renderOrder(root: HTMLElement, navigate: Navigate, ref: string, prefix: string, payment: boolean) {
  const orderPath = prefix + '/' + ref;
  const returnLink = prefix === '/orders' ? back('/orders', 'Back to Orders') : back('/flights', 'Back to Flights');
  const guest = prefix === '/checkout' ? sessionStorage.getItem(refKey(ref)) ?? undefined : undefined;
  const endpoint = 'orders/' + ref;
  const refresh = () => { void renderOrder(root, navigate, ref, prefix, payment); };
  root.innerHTML = returnLink + heading(payment ? 'Alipay' : 'Order details') + message('Loading order…');
  try {
    const response = await api<OrderResponse>(endpoint, undefined, guest);
    if (root.isConnected) show(response);
  } catch (error) {
    if (!root.isConnected) return;
    if (codeOf(error) === 'unavailable') {
      root.innerHTML = returnLink + unavailable();
      readTitle(root);
    } else errorView(root, payment ? 'Alipay' : 'Order details', 'Could not load the order. Try again.', refresh, returnLink);
  }
  function show({ order, now }: OrderResponse) {
    if (payment && order.status !== 'Unpaid') {
      navigate(orderPath, { replace: true });
      return;
    }
    root.innerHTML = (payment ? back(orderPath, 'Back to order') : returnLink) +
      heading(payment ? 'Alipay' : order.status === 'Paid' ? 'Your itinerary' : 'Order details',
        '<p class="order-reference">Order <strong>' + order.ref + '</strong> ' + status(order) + '</p>') +
      '<div class="detail-grid"><div>' + itinerary(order.flight, order.fare) +
      (order.status === 'Paid' ? rules(order.fare) : '') + '</div><aside class="surface order-panel">' +
      '<h2>' + (payment ? 'Simulated payment' : 'Booking summary') + '</h2><p class="passenger-line"><span>Passenger</span><strong>' + escape(order.passenger) + '</strong></p>' +
      (order.status === 'Unpaid' ? deadline(order, now) : '') + '<div class="error-slot"></div>' +
      (order.status === 'Closed' ? message(closedText(order)) : '') +
      (order.status === 'Paid' ? message('Payment received. Your flight is booked.') : '') +
      (order.status === 'Unpaid' && order.paymentFailed ? message('Payment failed. You can retry before the same deadline.', true) : '') +
      (order.status === 'Unpaid' && payment && order.attempt
        ? '<p class="muted">Choose a result to test this payment. No money will be charged.</p><div class="payment-actions"><button class="primary" data-primary-action id="approve">Simulate success</button><button class="secondary" id="decline">Simulate failure</button></div>'
        : order.status === 'Unpaid' ? '<button class="primary" data-primary-action id="pay">Pay now ' + icon('arrow') + '</button>' : '') +
      '<details class="history"><summary>Status history</summary><ol>' + order.history.map(item => '<li>' + item.event + ' <small>' + new Date(item.at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) + '</small></li>').join('') + '</ol></details></aside></div>';
    const pay = root.querySelector<HTMLButtonElement>('#pay');
    pay?.addEventListener('click', () => { void startPayment(pay, root, ref, prefix, navigate, show); });
    const approve = root.querySelector<HTMLButtonElement>('#approve');
    const decline = root.querySelector<HTMLButtonElement>('#decline');
    if (approve && decline && order.attempt) {
      const id = order.attempt;
      let pending = false;
      const outcome = async (approved: boolean) => {
        if (pending) return;
        pending = true;
        approve.disabled = decline.disabled = true;
        try {
          const response = await api<OrderResponse>(endpoint + '/outcome', { id, approved }, guest);
          if (!root.isConnected) return;
          if (response.order.status === 'Unpaid' && response.order.paymentFailed) navigate(orderPath, { replace: true });
          else show(response);
        } catch (error) {
          if (!root.isConnected) return;
          if (codeOf(error) === 'unavailable') {
            root.innerHTML = returnLink + unavailable();
            readTitle(root);
          } else {
            alertBox(root, 'Could not record the payment result. Retry the same result.');
            approve.disabled = decline.disabled = false;
            const slot = root.querySelector('.error-slot')!;
            slot.insertAdjacentHTML('beforeend', '<button class="secondary" id="retry-result">Retry result</button>');
            const retry = slot.querySelector<HTMLButtonElement>('#retry-result')!;
            retry.addEventListener('click', () => { void outcome(approved); });
            retry.focus();
          }
        } finally { pending = false; }
      };
      approve.addEventListener('click', () => { void outcome(true); });
      decline.addEventListener('click', () => { void outcome(false); });
    }
    readTitle(root);
    trackDeadlines(root, now, refresh);
  }
}

export async function renderOrders(root: HTMLElement, navigate: Navigate, group: string, focusRef = '', notice = '') {
  const filters = `<nav class="order-filters" aria-label="Booking views">${[['', 'All orders'], ['upcoming', 'Not traveled'], ['past', 'Pending review']].map(([id, name]) => '<a data-route ' + (id === group ? 'aria-current="page" ' : '') + 'href="/orders' + (id ? '?group=' + id : '') + '">' + name + '</a>').join('')}</nav>`;
  const top = heading('Orders', '<p>Manage your bookings and view your paid itineraries.</p>') + filters;
  const refresh = (ref = '', info = '') => { void renderOrders(root, navigate, group, ref, info); };
  root.innerHTML = top + message('Loading ' + (group ? 'itineraries' : 'orders') + '…');
  try {
    const { orders, now } = await api<OrderList>('orders' + (group ? '?group=' + group : ''));
    if (!root.isConnected) return;
    root.innerHTML = top + '<div class="error-slot">' + (notice ? message(notice, true) : '') + '</div>' +
      (orders.length ? '<div class="order-list">' + orders.map(order => `<article class="order-card" data-ref="${order.ref}">
      <div class="order-card-top"><a class="order-ref" data-route href="/orders/${order.ref}">${order.ref}</a>${status(order)}</div>
      <div class="order-card-main"><div><h2>${city(order.flight.from)} → ${city(order.flight.to)}</h2><p>${dateLabel(order.flight.date)} · ${order.flight.number} · ${order.fare.name}</p></div><strong>${money(order.fare.amount)}</strong></div>
      ${order.status === 'Closed' ? '<p class="closed-note">' + closedText(order) + '</p>' : ''}
      ${order.status === 'Unpaid' ? '<div class="order-card-actions">' + deadline(order, now) + '<button type="button" class="text-button" data-cancel="' + order.ref + '">Cancel order</button><button type="button" class="primary" data-pay="' + order.ref + '">Pay now</button></div>' : ''}
      ${order.status === 'Paid' ? '<a data-route class="link" href="/orders/' + order.ref + '">View itinerary ' + icon('arrow') + '</a>' : ''}
      </article>`).join('') + '</div>' :
      '<section class="surface empty-orders"><h2>' + (group === 'upcoming' ? 'No upcoming paid trips' : group === 'past' ? 'No past paid trips' : 'No orders yet') + '</h2><p>' +
      (group ? 'Paid trips appear here according to their scheduled departure.' : 'Your account bookings will appear here.') +
      '</p><a class="primary" data-route href="/flights">Find flights</a></section>');
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-pay]')) {
      button.addEventListener('click', () => { void startPayment(button, root, button.dataset.pay!, '/orders', navigate, ({ order }) => refresh(order.ref)); });
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-cancel]')) {
      button.addEventListener('click', () => { void cancellation(root, button, refresh); });
    }
    if (focusRef) root.querySelector<HTMLElement>('[data-ref="' + focusRef + '"] .order-ref')?.focus();
    else readTitle(root);
    trackDeadlines(root, now, () => { if (!root.querySelector('dialog[open]')) refresh(); });
  } catch (error) {
    if (!root.isConnected) return;
    if (codeOf(error) === 'sign-in-required') navigate('/login?next=orders', { replace: true });
    else errorView(root, 'Orders', group ? 'Could not load this itinerary group. Try again.' : 'Could not load Orders. Try again.', refresh.bind(null, ''), filters);
  }
}
async function cancellation(root: HTMLElement, trigger: HTMLButtonElement, refresh: (ref?: string, message?: string) => void) {
  if (root.querySelector('dialog')) return;
  const ref = trigger.dataset.cancel!;
  const id = randomKey();
  const endpoint = 'orders/' + ref;
  const dialog = document.createElement('dialog');
  dialog.className = 'cancel-dialog';
  dialog.setAttribute('aria-labelledby', 'cancel-title');
  dialog.innerHTML = '<h2 id="cancel-title">Cancel order?</h2><p>Order <strong>' + ref + '</strong> will be closed. No payment has been taken.</p><div class="dialog-actions"><button type="button" class="secondary" id="keep" autofocus>Keep order</button><button type="button" class="primary" id="confirm" disabled>Confirm cancellation</button></div>';
  root.append(dialog);
  const keep = dialog.querySelector<HTMLButtonElement>('#keep')!;
  const confirm = dialog.querySelector<HTMLButtonElement>('#confirm')!;
  let finished = false;
  let closing = false;
  const opened = api<OrderResponse>(endpoint + '/cancel-open', { id });
  const release = async () => {
    try {
      await opened;
      const { order } = await api<OrderResponse>(endpoint + '/keep', { id });
      if (root.isConnected && !root.querySelector('dialog') && order.status !== 'Unpaid') refresh(ref);
    } catch {
      if (root.isConnected && !root.querySelector('dialog')) alertBox(root, 'Could not refresh this order. Open it to check the current status.');
    }
  };
  const leave = () => {
    if (finished) return;
    finished = true;
    observer.disconnect();
    window.removeEventListener('pagehide', leave);
    void opened.then(() => fetch('/api/' + endpoint + '/keep', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), keepalive: true
    })).catch(() => {});
  };
  const observer = new MutationObserver(() => { if (!dialog.isConnected) leave(); });
  observer.observe(root.parentElement!, { childList: true, subtree: true });
  window.addEventListener('pagehide', leave);
  const close = () => {
    if (finished) return false;
    finished = true;
    observer.disconnect();
    window.removeEventListener('pagehide', leave);
    dialog.close();
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
    return true;
  };
  const dismiss = () => { if (close()) void release(); };
  keep.addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  confirm.addEventListener('click', async () => {
    if (closing || finished) return;
    closing = true;
    confirm.disabled = true;
    try {
      await api<OrderResponse>(endpoint + '/cancel', { id });
      if (close() && root.isConnected) refresh(ref);
    } catch (error) {
      if (close() && root.isConnected) {
        refresh(ref, codeOf(error) === 'unavailable' ? 'This order is no longer available.' : 'Could not cancel this order. Open a fresh confirmation to try again.');
      }
    }
  });
  dialog.showModal();
  try {
    const { order } = await opened;
    if (finished) return;
    if (order.status === 'Unpaid') confirm.disabled = false;
    else if (close()) refresh(ref);
  } catch {
    if (close()) alertBox(root, 'Could not open confirmation. Try Cancel order again.');
  }
}
