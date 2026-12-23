import type { Platform } from '../types';

const VIEWPORT = { width: 1440, height: 900 };

/** The gallery shows a long page down to here. Cut in the page, because a
 *  `fullPage` picture of a long report is tens of thousands of pixels tall. */
const MAX_HEIGHT = 2040;
const CUT = `html{overflow:hidden!important}body{max-height:${MAX_HEIGHT}px!important;overflow:clip!important}`;

/** Browser Run's screenshot action. `bestAttempt` shoots what is there when a
 *  page never goes quiet (a poll, an open stream) instead of failing. */
export function cloudflareScreenshot(browser: BrowserRun): NonNullable<Platform['screenshot']> {
  return async (url, cookie) => {
    const res = await browser.quickAction('screenshot', {
      url,
      cookies: [{ ...cookie, url, httpOnly: true }],
      viewport: VIEWPORT,
      gotoOptions: { waitUntil: ['load', 'networkidle2'], timeout: 10_000 },
      addStyleTag: [{ content: CUT }],
      waitForTimeout: 500,
      bestAttempt: true,
      cacheTTL: 0,
      screenshotOptions: { type: 'jpeg', quality: 75, fullPage: true },
    });
    if (!res.ok) throw new Error(`Browser Run answered ${res.status}: ${await res.text()}`);
    return res.arrayBuffer();
  };
}
