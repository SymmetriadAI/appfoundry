import probe from './browser-host-probe.cjs';

export const { BrowserHostError } = probe;

export async function assertBrowserHost() {
  probe.assertBrowserHost();
}

export async function launchChromium(options) {
  await assertBrowserHost();
  const { chromium } = await import('playwright');
  return chromium.launch(options);
}
