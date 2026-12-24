import type { Platform } from '../types';
import { SHOT_CSS, VIEWPORT } from '../screenshot-page';

/** Browser Run's screenshot action. `bestAttempt` shoots what is there when a
 *  page never goes quiet (a poll, an open stream) instead of failing. */
export function cloudflareScreenshot(browser: BrowserRun): NonNullable<Platform['screenshot']> {
  return async (url, cookie) => {
    const res = await browser.quickAction('screenshot', {
      url,
      cookies: [{ ...(await cookie()), url, httpOnly: true }],
      viewport: VIEWPORT,
      gotoOptions: { waitUntil: ['load', 'networkidle2'], timeout: 10_000 },
      addStyleTag: [{ content: SHOT_CSS }],
      waitForTimeout: 500,
      bestAttempt: true,
      cacheTTL: 0,
      screenshotOptions: { type: 'jpeg', quality: 75, fullPage: true },
    });
    if (!res.ok) throw new Error(`Browser Run answered ${res.status}: ${await res.text()}`);
    return res.arrayBuffer();
  };
}
