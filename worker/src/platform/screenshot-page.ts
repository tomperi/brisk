export const VIEWPORT = { width: 1440, height: 900 };

/** The gallery shows a long page down to here. Cut in the page, because a
 *  full-page picture of a long report is tens of thousands of pixels tall. */
export const MAX_HEIGHT = 2040;
export const SHOT_CSS = `html{overflow:hidden!important}body{max-height:${MAX_HEIGHT}px!important;overflow:clip!important}`;
