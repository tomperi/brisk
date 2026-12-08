import { anchorFields, type Anchor } from './anchor';

/** Where a new comment goes and what it points at. */
export interface NewComment {
  page: string;
  route?: string;
  anchor: Anchor;
  label: string;
  textSnippet: string;
  html: string;
}

/** The args of the `create` action that posts `text` at `c`. */
export const createArgs = (text: string, c: NewComment): Record<string, string> => ({
  text,
  page: c.page,
  ...(c.route !== undefined ? { route: c.route } : {}),
  ...anchorFields(c.anchor),
  label: c.label,
  textSnippet: c.textSnippet,
  html: c.html,
});

/** Posts the text in `field` once. While the post is in flight `send` and `cancel` are
 *  disabled: no double post, no closing. Then `cancel` comes back; on failure `send` too, and
 *  the text stays. 'skipped': empty, or already posting. */
export async function submitComment(
  field: { value: string },
  { send, cancel }: { send: { disabled: boolean }; cancel: { disabled: boolean } },
  post: (args: Record<string, string>) => Promise<unknown>,
  at: NewComment,
): Promise<'posted' | 'failed' | 'skipped'> {
  const text = field.value.trim();
  if (!text || send.disabled) return 'skipped';
  send.disabled = cancel.disabled = true;
  try {
    await post(createArgs(text, at));
    return 'posted';
  } catch {
    send.disabled = false;
    return 'failed';
  } finally {
    cancel.disabled = false;
  }
}
