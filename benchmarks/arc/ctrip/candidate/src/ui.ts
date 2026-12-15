export const app = document.querySelector<HTMLDivElement>('#app')!;
export function escape(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
const paths = {
  plane: 'M2 16l20-9-5 15-4-7-11 1Zm11-1 9-8',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  search: 'M20 20l-4-4m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  user: 'M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2m12-14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  swap: 'M4 8h15m-4-4 4 4-4 4m5 4H5m4-4-4 4 4 4',
  calendar: 'M5 4h14v16H5zm0 5h14m-9-7v4m4-4v4',
  plus: 'M12 5v14M5 12h14',
  reset: 'M4 12a8 8 0 1 1 3 6m-3-7V5m0 6h6',
  bag: 'M6 7h12v13H6zm3 0V4h6v3',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6l4 2',
  close: 'm6 6 12 12M18 6 6 18'
};
export function icon(name: keyof typeof paths) {
  return '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[name] + '"/></svg>';
}

export class RequestError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
export async function api<T>(path: string, body?: unknown, guest?: string): Promise<T> {
  try {
    const response = await fetch('/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(guest ? { 'X-Checkout-Key': guest } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw new RequestError(data.code);
    return data as T;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError('local-error');
  }
}
export const codeOf = (error: unknown) => error instanceof RequestError ? error.code : 'local-error';

export function message(text: string, error = false) {
  return '<p class="notice' + (error ? ' error' : '') + '" role="' + (error ? 'alert' : 'status') + '">' + escape(text) + '</p>';
}
