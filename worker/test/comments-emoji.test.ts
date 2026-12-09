import { describe, expect, it } from 'vitest';
import {
  completeShortcode,
  EMOJI,
  emojiNamed,
  emojiQuery,
  gridEmoji,
  insertAtCaret,
  insertEmoji,
  searchEmoji,
  shortcodeOnInput,
} from '../src/plugins/comments/emoji';
import { enterPicks, type PickOption } from '../src/plugins/comments/mention-ui';
import {
  emojiFootHtml,
  emojiGridHtml,
  pickerHtml,
  quickBarHtml,
} from '../src/plugins/comments/panel';
import {
  emojiParser,
  LOOSE_ONE_EMOJI,
  parseEmoji,
  REACTIONS,
} from '../src/plugins/comments/threads';

const chars = (q: string, limit?: number) => searchEmoji(q, limit).map((m) => m.char);

describe('the emoji list', () => {
  it('holds only single emoji, each name once, and the quick reactions', () => {
    const names = EMOJI.flatMap((e) => e.names);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((n) => /^[a-z0-9_+-]+$/.test(n))).toBe(true);
    expect(EMOJI.every((e) => parseEmoji(e.char) === e.char && e.names.length)).toBe(true);
    expect(REACTIONS.every((r) => EMOJI.some((e) => e.char === r))).toBe(true);
  });

  it('names an emoji by any of its shortcodes', () => {
    expect(emojiNamed('thumbsup')).toBe('👍');
    expect(emojiNamed('+1')).toBe('👍');
    expect(emojiNamed('TADA')).toBe('🎉');
    expect(emojiNamed('nope')).toBeNull();
  });
});

describe('searchEmoji', () => {
  it('finds by keyword, like Slack', () => {
    expect(chars('new')).toContain('🗽');
    expect(chars('ny')).toContain('🗽');
    expect(chars('new_york')).toContain('🗽');
    expect(chars('ship')).toContain('🚀');
    expect(chars('bug')[0]).toBe('🐛');
    expect(chars('yes')).toEqual(expect.arrayContaining(['✅', '👍']));
    expect(chars('happy')).toEqual(expect.arrayContaining(['😀', '😄']));
  });

  it('names the shortcode that matched, else the main one', () => {
    expect(searchEmoji('new').find((m) => m.char === '🗽')).toEqual({
      char: '🗽',
      name: 'statue_of_liberty',
    });
    expect(searchEmoji('+1')[0]).toEqual({ char: '👍', name: '+1' });
  });

  it('ranks an exact name, a name prefix, a word in a name, then keywords', () => {
    expect(chars('new')[0]).toBe('🆕');
    const smile = searchEmoji('smile', 20);
    expect(smile[0]!.name).toBe('smile');
    const tier = (name: string) => smile.findIndex((m) => m.name === name);
    expect(tier('sweat_smile')).toBeGreaterThan(tier('smile'));
    expect(tier('grinning')).toBeGreaterThan(tier('sweat_smile'));
    expect(searchEmoji('heart', 50).some((m) => m.name === 'heart_eyes')).toBe(true);
  });

  it('caps the rows and finds nothing for an empty query', () => {
    expect(searchEmoji('a')).toHaveLength(8);
    expect(searchEmoji('a', 3)).toHaveLength(3);
    expect(searchEmoji('  ')).toEqual([]);
    expect(searchEmoji('zzzzqx')).toEqual([]);
  });
});

describe('emojiQuery', () => {
  it('opens on a colon and two name characters at the start or after a space', () => {
    expect(emojiQuery(':ta', 3)).toEqual({ start: 0, query: 'ta' });
    expect(emojiQuery('ship it :Roc', 12)).toEqual({ start: 8, query: 'roc' });
    expect(emojiQuery('ok\n:+1', 6)).toEqual({ start: 3, query: '+1' });
  });

  it('stays closed for one character, mid-word colons, times and finished names', () => {
    expect(emojiQuery(':t', 2)).toBeNull();
    expect(emojiQuery('at 10:30', 8)).toBeNull();
    expect(emojiQuery('https://x', 9)).toBeNull();
    expect(emojiQuery(':tada:', 6)).toBeNull();
    expect(emojiQuery(':ta da', 6)).toBeNull();
  });
});

describe('enterPicks', () => {
  const row = (q: string) => ({ kind: 'emoji', match: searchEmoji(q)[0]! }) as PickOption;

  it('leaves a word that only matches a keyword as text unless the highlight moved', () => {
    for (const word of ['focus', 'target']) {
      expect(searchEmoji(word)).not.toEqual([]);
      expect(enterPicks(row(word), word, false)).toBe(false);
      expect(enterPicks(row(word), word, true)).toBe(true);
    }
  });

  it('inserts on a whole shortcode or alias, and always for a mention', () => {
    expect(enterPicks(row('tada'), 'tada', false)).toBe(true);
    expect(enterPicks(row('+1'), '+1', false)).toBe(true);
    expect(enterPicks(row('tad'), 'tad', false)).toBe(false);
    expect(enterPicks({ kind: 'agent', id: 'claude' }, 'cl', false)).toBe(true);
    expect(enterPicks(undefined, 'tada', true)).toBe(false);
  });
});

describe('insertEmoji', () => {
  it('puts the emoji in place of the query and the rest of the name, nothing else', () => {
    expect(insertEmoji('ship :roc', 5, 9, '🚀')).toEqual({ text: 'ship 🚀', caret: 7 });
    expect(insertEmoji(':rocket now', 0, 3, '🚀')).toEqual({ text: '🚀 now', caret: 2 });
  });
});

describe('insertAtCaret', () => {
  it('puts a grid pick at the saved caret or over the saved selection', () => {
    expect(insertAtCaret('ship it', 4, 4, '🚀')).toEqual({ text: 'ship🚀 it', caret: 6 });
    expect(insertAtCaret('ship it', 5, 7, '🎉')).toEqual({ text: 'ship 🎉', caret: 7 });
  });

  it('clamps a caret saved before the text got shorter', () => {
    expect(insertAtCaret('ok', 9, 12, '👍')).toEqual({ text: 'ok👍', caret: 4 });
    expect(insertAtCaret('ok', 2, 1, '👍')).toEqual({ text: 'ok👍', caret: 4 });
  });
});

describe('shortcodeOnInput', () => {
  it('converts only when the colon that closes a name is typed', () => {
    expect(shortcodeOnInput('insertText', ':', 'done :tada:', 11)).toEqual({
      text: 'done 🎉',
      caret: 7,
    });
    expect(shortcodeOnInput('insertText', 'a', 'done :tada:', 11)).toBeNull();
    expect(shortcodeOnInput('insertFromPaste', ':tada:', ':tada:', 6)).toBeNull();
    expect(shortcodeOnInput(undefined, undefined, ':tada:', 6)).toBeNull();
  });
});

describe('completeShortcode', () => {
  it('turns a typed :name: into its emoji', () => {
    expect(completeShortcode('done :tada:', 11)).toEqual({ text: 'done 🎉', caret: 7 });
    expect(completeShortcode(':+1: ok', 4)).toEqual({ text: '👍 ok', caret: 2 });
  });

  it('leaves unknown names and mid-word colons alone', () => {
    expect(completeShortcode('see :nope:', 10)).toBeNull();
    expect(completeShortcode('a:tada:', 7)).toBeNull();
  });
});

describe('parseEmoji', () => {
  it('takes any one emoji, with skin tones, ZWJ sequences, flags and keycaps', () => {
    for (const e of ['🦊', '🙃', '👍🏽', '👩‍💻', '🏳️‍🌈', '🇯🇵', '#️⃣', ...REACTIONS])
      expect(parseEmoji(e)).toBe(e);
  });

  it('gives a text-style emoji its emoji style', () => {
    expect(parseEmoji('❤')).toBe('❤️');
  });

  it('refuses text, several emoji and anything not a string', () => {
    for (const bad of ['', 'a', 'ok', '1', '👍👍', '👍 ', ' 👍', '👍a', '<b>', 42, null, undefined])
      expect(parseEmoji(bad)).toBeNull();
  });
});

describe('the check browsers without the regex v flag use', () => {
  const loose = emojiParser(LOOSE_ONE_EMOJI);

  it('takes one emoji with skin tones, ZWJ sequences, flags and keycaps', () => {
    for (const e of ['🦊', '👍🏽', '👩‍💻', '👩🏽‍💻', '🏳️‍🌈', '🇯🇵', '#️⃣', '1️⃣', ...REACTIONS])
      expect(loose(e)).toBe(e);
  });

  it('refuses text, several emoji and anything not a string', () => {
    for (const bad of ['', 'a', 'ok', '1', '#', '👍👍', '🇯🇵🇺', '👍 ', '👍a', '<b>', 42, null])
      expect(loose(bad)).toBeNull();
  });
});

describe('emoji pickers', () => {
  it('renders a : picker row with only the emoji and its shortcode', () => {
    const html = pickerHtml(
      [
        { kind: 'emoji', match: { char: '🗽', name: 'statue_of_liberty' } },
        { kind: 'emoji', match: { char: '🆕', name: 'new' } },
      ],
      1,
    );
    expect(html).toContain('<span class="ej">🗽</span><b>:statue_of_liberty:</b></div>');
    expect(html).toContain('id="mp-1" aria-selected="true"');
    expect(html).not.toContain('<small>');
  });

  it('adds a More button after the eight quick reactions', () => {
    const row = quickBarHtml('emoji');
    expect(row.match(/data-act="emoji"/g)).toHaveLength(8);
    expect(row).toMatch(/data-act="emoji-more"[^>]*aria-label="More emoji"/);
  });

  it('lays the grid out as the quick row, a hairline, then the rest, or the matches alone', () => {
    const all = gridEmoji('', REACTIONS);
    expect(all.quick.map((e) => e.char)).toEqual([...REACTIONS]);
    expect(all.rest.some((e) => (REACTIONS as readonly string[]).includes(e.char))).toBe(false);
    expect(all.quick.length + all.rest.length).toBe(EMOJI.length);
    const html = emojiGridHtml(all.quick, all.rest, 9);
    expect(html.indexOf('class="esep"')).toBeGreaterThan(html.indexOf('id="eg-7"'));
    expect(html).toContain('id="eg-9" aria-selected="true"');
    expect(gridEmoji(':tada', REACTIONS).rest[0]!.char).toBe('🎉');
    expect(gridEmoji(' :tada: ', REACTIONS).rest[0]!.char).toBe('🎉');
    expect(gridEmoji(':', REACTIONS).quick).toHaveLength(8);
    const found = gridEmoji('new york', REACTIONS);
    expect(found.quick).toEqual([]);
    expect(found.rest.map((e) => e.char)).toContain('🗽');
    expect(emojiGridHtml([], [], 0)).toContain('No emoji found');
    expect(emojiFootHtml(found.rest.find((e) => e.char === '🗽'))).toBe(
      '<span class="ej" aria-hidden="true">🗽</span><b>:statue_of_liberty:</b>',
    );
  });
});
