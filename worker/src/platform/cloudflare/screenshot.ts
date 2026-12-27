import type { Platform, ScreenshotCookie } from '../types';

const VIEWPORT = { width: 1440, height: 900 };

/** The gallery shows a long page down to here. Cut in the page, because a
 *  `fullPage` picture of a long report is tens of thousands of pixels tall. */
const MAX_HEIGHT = 2040;
const CUT = `html{overflow:hidden!important}body{max-height:${MAX_HEIGHT}px!important;overflow:clip!important}`;

/** Workers Free takes one picture every 10 seconds. */
const RATE_WAIT_S = 11;

/** Browser Run's screenshot action. `bestAttempt` shoots what is there when a
 *  page never goes quiet (a poll, an open stream) instead of failing. */
export function cloudflareScreenshot(browser: BrowserRun): NonNullable<Platform['screenshot']> {
  const shoot = (url: string, cookie: ScreenshotCookie) =>
    browser.quickAction('screenshot', {
      url,
      cookies: [{ ...cookie, url, httpOnly: true }],
      viewport: VIEWPORT,
      gotoOptions: { waitUntil: ['load', 'networkidle2'], timeout: 10_000 },
      addStyleTag: [{ content: CUT }],
      // Long enough for a canvas or an entrance animation to draw.
      waitForTimeout: 2_500,
      bestAttempt: true,
      cacheTTL: 0,
      screenshotOptions: { type: 'jpeg', quality: 75, fullPage: true },
    });
  return async (url, cookie) => {
    let res = await shoot(url, cookie);
    const wait = Number(res.headers.get('retry-after') ?? RATE_WAIT_S);
    // Longer is the daily limit, and a deploy's background work ends after 30 s.
    if (res.status === 429 && wait <= RATE_WAIT_S) {
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      res = await shoot(url, cookie);
    }
    if (!res.ok) throw new Error(`Browser Run answered ${res.status}: ${await res.text()}`);
    return res.arrayBuffer();
  };
}
