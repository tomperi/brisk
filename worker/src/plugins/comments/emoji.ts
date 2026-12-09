/** The emoji the widget offers by name. A short curated set, not all of Unicode:
 *  it ships in the widget on every page. Reactions take any emoji (`parseEmoji`). */
import { replaceToken } from './mention-ui';

// One per line: the emoji, its shortcodes (the first is its name), then `|` and
// the comma-separated keywords search also matches.
const DATA = `
😀 grinning|happy,smile,joy,glad
😄 smile|happy,joy,laugh,glad
😆 laughing satisfied|happy,laugh,lol,haha
😅 sweat_smile|phew,relief,nervous,laugh
🤣 rofl|lol,laugh,haha,rolling
😂 joy|lol,laugh,haha,tears,funny
🙂 slightly_smiling_face|smile,happy,fine
🙃 upside_down_face|silly,sarcasm,ironic
😉 wink|joke,sly,flirt
😊 blush|happy,smile,proud,shy
😇 innocent|angel,halo,good
😍 heart_eyes|love,crush,adore,wow
🤩 star_struck|wow,amazing,excited
🤪 zany_face|crazy,goofy,wild
🤗 hugs hugging_face|hug,thanks,welcome
🤔 thinking|hmm,think,wonder,question,consider
🤨 raised_eyebrow face_with_raised_eyebrow|skeptical,doubt,suspicious,hmm
😐 neutral_face|meh,blank,indifferent
🙄 roll_eyes|eyeroll,whatever,annoyed
😏 smirk|smug,sly
😬 grimacing|awkward,yikes,oops,cringe
😴 sleeping|tired,sleep,zzz,bored
🤯 exploding_head|mind blown,wow,shocked
🥳 partying_face|party,celebrate,birthday,yay
😎 sunglasses|cool,chill,awesome
🧐 monocle_face|inspect,curious,review
😕 confused|unsure,puzzled,hmm
🙁 slightly_frowning_face|sad,unhappy,disappointed
😲 astonished|shocked,surprised,omg
🥺 pleading_face|please,puppy eyes,beg
😢 cry|sad,tear,upset
😭 sob|sad,crying,tears,upset
😱 scream|scared,horror,shocked,omg
😡 rage|angry,mad,furious
🤫 shushing_face|quiet,secret,shh
💀 skull|dead,dying,lol
💩 poop hankey|crap,bad
🤡 clown_face|clown,silly,joke
🤖 robot|bot,ai,agent,machine
👍 thumbsup +1|yes,ok,agree,like,approve,good
👎 thumbsdown -1|no,disagree,dislike,bad
👌 ok_hand|ok,okay,perfect,fine
✌️ v|peace,victory,two
🤞 crossed_fingers|luck,hope,fingers crossed
👋 wave|hello,hi,bye,hey
🙌 raised_hands|hooray,celebrate,yay,praise
👏 clap|applause,bravo,congrats,well done
🙏 pray|please,thanks,thank you,hope
🤝 handshake|deal,agree,partnership,meeting
💪 muscle|strong,flex,power,strength
👉 point_right|right,next,this
👈 point_left|left,back
✋ raised_hand hand|stop,high five,wait
👊 fist_oncoming facepunch punch|fist bump,bump
👀 eyes|look,see,watching,review,seen
🧠 brain|smart,think,idea,mind
❤️ heart|love,like,red heart
💛 yellow_heart|love,friendship
💚 green_heart|love
💙 blue_heart|love,trust
💔 broken_heart|sad,heartbreak,sorry
💯 100|hundred,perfect,score,agree,keep it 100
✅ white_check_mark|yes,done,ok,check,complete,approved,pass
✔️ heavy_check_mark|check,done,yes,correct
❌ x|no,wrong,cross,cancel,fail,delete
⛔ no_entry|stop,blocked,forbidden
🚫 no_entry_sign|forbidden,banned,not allowed,stop
⚠️ warning|caution,alert,danger,careful
❗ exclamation heavy_exclamation_mark|important,alert,attention,bang
❓ question|what,huh,help,ask,confused
⭐ star|favorite,great
✨ sparkles|shiny,new,magic,clean,nice
⚡ zap|lightning,fast,quick,power
🔥 fire|hot,lit,flame,burn,awesome
💥 boom collision|explode,bang,crash
💡 bulb|idea,light,tip,insight
🔔 bell|notification,ring,alert
📌 pushpin|pin,important,sticky
🔗 link|url,chain,connection
🔒 lock|secure,private,locked,security
🔑 key|password,secret,access,unlock
⏰ alarm_clock|time,deadline,alarm
⏳ hourglass_flowing_sand|wait,waiting,loading,pending,time
🚧 construction|wip,work in progress,under construction
🚨 rotating_light|alert,alarm,emergency,urgent,siren,incident
🆕 new|fresh,brand new
🆗 ok|okay,fine
🔴 red_circle|red,stop,live,record
🟢 green_circle|green,go,online
➕ heavy_plus_sign|plus,add,more
➡️ arrow_right|next,right,forward
⬅️ arrow_left|back,previous,left
🔄 arrows_counterclockwise|refresh,reload,sync,repeat,update
🎯 dart|target,goal,bullseye,focus,on point
🏁 checkered_flag|finish,done,race,complete
🚩 triangular_flag_on_post|flag,red flag,issue
🎉 tada hooray|party,celebrate,congrats,yay,launch
🎊 confetti_ball|party,celebrate,congrats
🍾 champagne|celebrate,cheers,launch
🎂 birthday|cake,party
🎁 gift|present,surprise
🏆 trophy|win,winner,award,champion
🥇 1st_place_medal|gold,first,winner
🚀 rocket|ship,ship it,launch,deploy,fast,release,space
💻 computer|laptop,code,dev,work
📱 iphone mobile_phone|phone,mobile
🐛 bug|issue,error,defect,insect
🛠️ hammer_and_wrench|tools,fix,build,repair
🔧 wrench|fix,tool,settings
⚙️ gear|settings,config,cog,options
🔍 mag|search,find,zoom,inspect,look
📝 memo pencil|note,write,draft,document,todo
📄 page_facing_up|document,page,file
📁 file_folder|folder,directory,files
📊 bar_chart|chart,graph,stats,metrics,data
📈 chart_with_upwards_trend|up,growth,increase,trend
📅 date calendar|schedule,event,day
📣 mega|announce,announcement,megaphone,loud
💬 speech_balloon|comment,chat,talk,message
📦 package|box,ship,delivery,release
✉️ email envelope|mail,letter,message
🎨 art|design,paint,palette,creative
☕ coffee|break,morning,cafe,tea
🍕 pizza|food,lunch,party
🍺 beer|drink,cheers,friday
🍿 popcorn|watching,drama,movie,snack
🦄 unicorn|magic,rare,special
🦆 duck|rubber duck,debug
🌈 rainbow|pride,colorful
☀️ sunny|sun,weather,bright,morning
❄️ snowflake|snow,cold,winter,freeze,code freeze
🌊 ocean|wave,sea,water
🌱 seedling|plant,grow,sprout,start
🗽 statue_of_liberty|new york,nyc,ny,usa,america,landmark
🗼 tokyo_tower|tokyo,japan,landmark
🌉 bridge_at_night|san francisco,sf,golden gate,bridge
🏠 house|home,building
🏢 office|work,building,company
🏖️ beach_umbrella|beach,vacation,holiday,summer,out of office,ooo
✈️ airplane|flight,travel,trip,plane
🌍 earth_africa globe|world,global,earth,international,planet
`;

export interface EmojiEntry {
  char: string;
  /** Shortcodes, the main one first. */
  names: string[];
  keywords: string[];
}

export const EMOJI: readonly EmojiEntry[] = DATA.trim()
  .split('\n')
  .map((line) => {
    const [head = '', keywords = ''] = line.split('|');
    const [char = '', ...names] = head.split(' ');
    return { char, names, keywords: keywords ? keywords.split(',') : [] };
  });

const BY_NAME = new Map(EMOJI.flatMap((e) => e.names.map((n) => [n, e] as const)));

/** The emoji a shortcode names, or null. */
export const emojiNamed = (name: string): string | null =>
  BY_NAME.get(name.toLowerCase())?.char ?? null;

export interface EmojiMatch {
  char: string;
  /** The shortcode that matched, else the main one. */
  name: string;
}

const snake = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '_');
const hasWord = (s: string, q: string) => s.startsWith(q) || s.includes(`_${q}`);

/** The emoji that `query` finds: an exact shortcode, then a shortcode prefix, a
 *  word inside a shortcode, then a keyword. List order within each. */
export function searchEmoji(query: string, limit = 8): EmojiMatch[] {
  const q = snake(query);
  if (!q) return [];
  const tiers: EmojiMatch[][] = [[], [], [], []];
  for (const e of EMOJI) {
    const exact = e.names.find((n) => n === q);
    const prefix = exact ?? e.names.find((n) => n.startsWith(q));
    const inner = prefix ?? e.names.find((n) => hasWord(n, q));
    const keyword = !inner && e.keywords.some((k) => hasWord(snake(k), q));
    const tier = exact ? 0 : prefix ? 1 : inner ? 2 : keyword ? 3 : -1;
    if (tier < 0) continue;
    tiers[tier]!.push({ char: e.char, name: inner ?? e.names[0]! });
  }
  return tiers.flat().slice(0, limit);
}

// Like the @ picker: the ':' opens a query only at the start or after a space,
// so "10:30" and URLs never do.
const QUERY = /(?:^|\s):([a-z0-9_+-]{2,32})$/i;
const DONE = /(?:^|\s):([a-z0-9_+-]{1,32}):$/i;
const NAME_CHAR = /[a-z0-9_+-]/i;

/** The `:query` the caret sits in, or null when it is not in one. */
export function emojiQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = QUERY.exec(text.slice(0, caret));
  return m ? { start: caret - m[1]!.length - 1, query: m[1]!.toLowerCase() } : null;
}

/** Replaces the `:query` at `start` (and the rest of a name the caret sits
 *  inside) with the emoji itself, nothing else. */
export const insertEmoji = (text: string, start: number, caret: number, char: string) =>
  replaceToken(text, start, caret, char, NAME_CHAR);

/** A just-typed `:name:` before the caret, turned into its emoji; null when the
 *  name is unknown. */
export function completeShortcode(
  text: string,
  caret: number,
): { text: string; caret: number } | null {
  const m = DONE.exec(text.slice(0, caret));
  const char = m && emojiNamed(m[1]!);
  if (!m || !char) return null;
  const start = caret - m[1]!.length - 2;
  return { text: text.slice(0, start) + char + text.slice(caret), caret: start + char.length };
}

/** The `:name:` an input event just closed, as its emoji; null for any other input. */
export const shortcodeOnInput = (
  inputType: string | undefined,
  data: string | null | undefined,
  text: string,
  caret: number,
) => (inputType === 'insertText' && data === ':' ? completeShortcode(text, caret) : null);

/** `char` over the selection a grid pick saved, clamped to the text as it is now. */
export function insertAtCaret(
  text: string,
  start: number,
  end: number,
  char: string,
): { text: string; caret: number } {
  const s = Math.min(start, text.length);
  const e = Math.min(Math.max(end, s), text.length);
  return { text: text.slice(0, s) + char + text.slice(e), caret: s + char.length };
}

/** What the grid picker shows: `quick` then the rest of the list, or every
 *  match for a search. Colons around the search are ignored (`:tada:`). */
export function gridEmoji(
  query: string,
  quick: readonly string[],
): { quick: EmojiMatch[]; rest: EmojiMatch[] } {
  const q = query.trim().replace(/^:+|:+$/g, '');
  if (snake(q)) return { quick: [], rest: searchEmoji(q, EMOJI.length) };
  const cell = (e: EmojiEntry) => ({ char: e.char, name: e.names[0]! });
  const first = quick.map((c) => EMOJI.find((e) => e.char === c)).filter((e) => !!e);
  return {
    quick: first.map(cell),
    rest: EMOJI.filter((e) => !quick.includes(e.char)).map(cell),
  };
}
