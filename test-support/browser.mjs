import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { assertBrowserHost, BrowserHostError } from '../lib/browser-host.mjs';

export const browserHostUnavailable = await assertBrowserHost().then(() => false, error => {
  if (error instanceof BrowserHostError) return error.message;
  throw error;
});
export const chromiumUnavailable = browserHostUnavailable ||
  (!existsSync(chromium.executablePath()) && 'Install Playwright Chromium to run browser checks.');
