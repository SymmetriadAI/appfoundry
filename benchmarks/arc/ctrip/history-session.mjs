// Fixture setup only. Use the candidate's real browser and sign-in helpers.
// Separate seeded members prevent a prior business case or a failed recall
// from populating the next query. No history read, reset or assertion here.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const accounts = new Map([
  ['first-number-query', 'voucher_pending'],
  ['first-route-query', 'voucher_older'],
  ['first-history-removal', 'voucher_completed'],
]);

export function historySessions(root, original) {
  const load = file => import(pathToFileURL(join(root, file)));
  return async params => {
    const account = accounts.get(params.state);
    if (!account) return original.openJourney(params);
    const { route, locale, actor } = params;
    if (route !== '/flight-status' || locale !== 'en' || actor !== 'user') throw new Error('Unexpected status fixture');
    for (const endpoint of [process.env.APPFOUNDRY_WEB_BASE_URL, process.env.APPFOUNDRY_API_TARGET]) {
      if (endpoint && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname)) {
        throw new Error('Status fixtures require local test services');
      }
    }
    const { browserSession } = await load('tests/appfoundry/browser-session.mjs');
    const { navigate } = await load('apps/web/tests/surface-helpers.mjs');
    const session = await browserSession({ locale });
    try {
      await navigate(session.page, route, 'flight-status', { locale, account });
      return { page: session.page, close: session.close };
    } catch (error) {
      await session.close();
      throw error;
    }
  };
}
