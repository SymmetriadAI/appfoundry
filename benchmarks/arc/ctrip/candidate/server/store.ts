import { randomBytes, createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Order } from '../src/model.ts';

interface Owner { kind: 'guest' | 'account'; key: string }
export interface SavedOrder extends Order { owner: Owner; submission: string }
interface Session { user: string; expires: number }
interface State { orders: SavedOrder[]; sessions: Record<string, Session> }
export interface Access { session: string; guest: string }
export const token = () => randomBytes(32).toString('hex');
const guestHash = (key: string) => createHash('sha256').update(key).digest('hex');
export const validToken = (key: string) => /^[a-f0-9]{64}$/.test(key);
export const credentials = new Map([['ctrip_user', 'Travel1234'], ['ctrip_new', 'Travel1234']]);
export const deadlineMs = 15 * 60_000;
const seats = 6;

export class Problem extends Error {
  status: number;
  constructor(code: string, status = 400) { super(code); this.status = status; }
}
export interface StoreOptions {
  file: string;
  now?: () => number;
  beforeWrite?: (operation: string) => void;
}
export class Store {
  private options: StoreOptions;
  private confirmations = new Map<string, { ref: string; id: string }>();
  constructor(options: StoreOptions) {
    this.options = options;
    mkdirSync(dirname(options.file), { recursive: true });
  }
  now() { return this.options.now?.() ?? Date.now(); }
  private read(): State {
    try { return JSON.parse(readFileSync(this.options.file, 'utf8')) as State; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { orders: [], sessions: {} };
      throw error;
    }
  }
  private write(state: State, operation: string, canCommit: () => boolean = () => true) {
    this.options.beforeWrite?.(operation);
    const temporary = this.options.file + '.next';
    try {
      const handle = openSync(temporary, 'w', 0o600);
      try {
        writeFileSync(handle, JSON.stringify(state));
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      if (!canCommit()) return false;
      renameSync(temporary, this.options.file);
      return true;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  private user(state: State, session: string) {
    const current = validToken(session) ? state.sessions[session] : undefined;
    return current && current.expires > this.now() ? current.user : undefined;
  }
  currentUser(session: string) { return this.user(this.read(), session); }
  logIn(user: string, password: string, previous: string) {
    if (!credentials.has(user) || credentials.get(user) !== password) throw new Problem('invalid-credentials', 401);
    const state = this.read();
    if (validToken(previous)) delete state.sessions[previous];
    for (const [key, session] of Object.entries(state.sessions)) if (session.expires <= this.now()) delete state.sessions[key];
    const id = token();
    state.sessions[id] = { user, expires: this.now() + 7 * 86400_000 };
    this.write(state, 'login');
    this.confirmations.delete(previous);
    return id;
  }
  logOut(session: string) {
    const state = this.read();
    if (validToken(session) && state.sessions[session]) {
      delete state.sessions[session];
      this.write(state, 'logout');
    }
    this.confirmations.delete(session);
  }
  private owner(state: State, access: Access): Owner | undefined {
    const user = this.user(state, access.session);
    if (user) return { kind: 'account', key: user };
    if (validToken(access.guest)) return { kind: 'guest', key: guestHash(access.guest) };
  }
  private authorized(state: State, order: SavedOrder, access: Access) {
    return order.owner.kind === 'account'
      ? this.user(state, access.session) === order.owner.key
      : validToken(access.guest) && guestHash(access.guest) === order.owner.key;
  }
  private close(order: SavedOrder, reason: 'expired' | 'cancelled', at: number) {
    order.status = 'Closed';
    order.reason = reason;
    delete order.attempt;
    order.history.push({ event: reason === 'expired' ? 'Payment deadline expired' : 'Order cancelled', at });
  }
  private reconcile(state: State, orders: SavedOrder[]) {
    const at = this.now();
    const due = orders.filter(order => order.status === 'Unpaid' && order.deadline <= at);
    for (const order of due) this.close(order, 'expired', at);
    if (due.length) this.write(state, 'expiry');
  }
  sweep() {
    const state = this.read();
    this.reconcile(state, state.orders);
  }
  private order(ref: string, access: Access) {
    const state = this.read();
    const order = state.orders.find(item => item.ref === ref);
    if (!order || !this.authorized(state, order, access)) throw new Problem('unavailable', 404);
    this.reconcile(state, [order]);
    return { state, order };
  }
  private publicOrder({ owner: _owner, submission: _submission, ...order }: SavedOrder): Order {
    return order;
  }
  private availableIn(state: State, flightId: string, fareId: string) {
    return state.orders.filter(order => order.flight.id === flightId && order.fare.id === fareId && order.status !== 'Closed').length < seats;
  }
  inventory() {
    const state = this.read();
    this.reconcile(state, state.orders);
    return (flightId: string, fareId: string) => this.availableIn(state, flightId, fareId);
  }
  submit(details: Pick<Order, 'flight' | 'fare' | 'passenger'>, submission: string, access: Access) {
    const state = this.read();
    const prior = state.orders.find(order => order.submission === guestHash(submission) && this.authorized(state, order, access));
    if (prior) {
      this.reconcile(state, [prior]);
      return this.publicOrder(prior);
    }
    const owner = this.owner(state, access);
    if (!owner) throw new Problem('unavailable', 404);
    this.reconcile(state, state.orders);
    if (!this.availableIn(state, details.flight.id, details.fare.id)) throw new Problem('fare-unavailable', 409);
    const at = this.now();
    const order: SavedOrder = {
      ...details, owner, submission: guestHash(submission), ref: 'CT-' + randomBytes(6).toString('hex').toUpperCase(),
      status: 'Unpaid', deadline: at + deadlineMs, paymentFailed: false, history: [{ event: 'Order created', at }]
    };
    state.orders.push(order);
    this.write(state, 'submit');
    return this.publicOrder(order);
  }
  get(ref: string, access: Access) { return this.publicOrder(this.order(ref, access).order); }
  list(access: Access, group?: string) {
    const state = this.read();
    const user = this.user(state, access.session);
    if (!user) throw new Problem('sign-in-required', 401);
    const orders = state.orders.filter(order => order.owner.kind === 'account' && order.owner.key === user);
    this.reconcile(state, orders);
    const now = this.now();
    return orders.filter(order => !group || (order.status === 'Paid' && (group === 'upcoming' ? order.flight.departureAt > now : order.flight.departureAt <= now)))
      .reverse().map(order => this.publicOrder(order));
  }
  start(ref: string, access: Access) {
    const { state, order } = this.order(ref, access);
    this.reconcile(state, [order]);
    if (order.status === 'Unpaid' && !order.attempt) {
      order.attempt = token();
      order.paymentFailed = false;
      if (!this.write(state, 'payment-start', () => this.authorized(state, order, access) && this.now() < order.deadline)) return this.get(ref, access);
    }
    return this.publicOrder(order);
  }
  outcome(ref: string, attempt: string, approved: boolean, access: Access) {
    const { state, order } = this.order(ref, access);
    this.reconcile(state, [order]);
    if (order.status === 'Unpaid' && order.attempt && order.attempt === attempt) {
      delete order.attempt;
      order.paymentFailed = !approved;
      if (approved) order.status = 'Paid';
      order.history.push({ event: approved ? 'Payment approved' : 'Payment failed', at: this.now() });
      if (!this.write(state, approved ? 'payment-approve' : 'payment-fail', () => this.authorized(state, order, access) && this.now() < order.deadline)) return this.get(ref, access);
    }
    return this.publicOrder(order);
  }
  openCancel(ref: string, dialog: string, access: Access) {
    const order = this.accountOrder(ref, access).order;
    const current = this.confirmations.get(access.session);
    if (order.status === 'Unpaid' && (!current || current.ref !== ref || current.id !== dialog)) {
      this.confirmations.set(access.session, { ref, id: dialog });
    }
    return this.publicOrder(order);
  }
  private accountOrder(ref: string, access: Access) {
    return this.order(ref, { ...access, guest: '' });
  }
  cancel(ref: string, dialog: string, confirm: boolean, access: Access) {
    const current = this.confirmations.get(access.session);
    const valid = current?.ref === ref && current.id === dialog;
    if (valid) this.confirmations.delete(access.session);
    const { state, order } = this.accountOrder(ref, access);
    this.reconcile(state, [order]);
    if (confirm && valid && order.status === 'Unpaid' && this.authorized(state, order, access)) {
      this.close(order, 'cancelled', this.now());
      if (!this.write(state, 'cancel', () => this.authorized(state, order, access) && this.now() < order.deadline)) return this.get(ref, access);
    }
    return this.publicOrder(order);
  }
}
