// 画面に出す行の組み立て（純粋な関数。状態から作り、画面はこの結果だけを描く）。
// 受信＝フォローしている人の投稿 ＋ あなた宛ての返信・メンション（誰からでも）＋ あなたの投稿へのリアクション（まとめて1行）。ブックマークした投稿は入れない。
// 未読は、端末の記録（既読の鍵）と、初回の同期の時刻（baseline）で決める。Nostr には何も送らない（foundation/flow の決まり）。
import { cleanLine, displayName, httpsUrl, parseProfile } from './format.js';
import { isReply, parentAuthorOf, parentRefOf } from './nip10.js';
import { SHORTCODE_NAME, isHex64, isNewer, lastTagValue, tagValues } from './events.js';
import { hasImage, mentionsOf, publishedAtOf } from './content.js';

export const BOXES = Object.freeze({
  inbox: Object.freeze({ title: '受信', group: 'a', icon: 'inbox' }),
  vip: Object.freeze({ title: 'VIP', group: 'a', icon: 'star' }),
  sent: Object.freeze({ title: '送信済み', group: 'b', icon: 'send' }),
  drafts: Object.freeze({ title: '下書き', group: 'b', icon: 'file' }),
  scheduled: Object.freeze({ title: '予約', group: 'b', icon: 'clock' }),
  bookmarks: Object.freeze({ title: 'ブックマーク', group: 'b', icon: 'bookmark' }),
  mutes: Object.freeze({ title: 'ブロック', group: 'b', icon: 'mute' }),
});
export const BOX_IDS = Object.freeze(Object.keys(BOXES));

// 箱の並べ替え（端末の記録）。同じ組の中だけで動かし、受信は動かさず、受信より上にも置かない。position は組の中での新しい位置（範囲の外は端に寄せる）
export function placedBoxes(boxes, id, position) {
  const group = BOXES[id]?.group;
  const members = boxes.filter((box) => BOXES[box.id]?.group === group);
  const from = members.findIndex((box) => box.id === id);
  if (id === 'inbox' || !group || from < 0) return boxes;
  const floor = members[0]?.id === 'inbox' ? 1 : 0;
  const to = Math.min(Math.max(position, floor), members.length - 1);
  if (to === from) return boxes;
  const order = [...members];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  let next = 0;
  return boxes.map((box) => (BOXES[box.id]?.group === group ? order[next++] : box));
}

// リアクションの絵文字。ハート（+）は ♡ として表示する（foundation.voice）
export const HEART = '+';
// 内容が :名前: の形（NIP-30）。切ると別の絵文字に見えるので、symbolOf は切らずに出す
const SHORTCODE = /^:([A-Za-z0-9_-]{1,64}):$/;
export function symbolOf(content) {
  if (content === HEART || !content) return '♡';
  if (SHORTCODE.test(content)) return content;
  return [...content].slice(0, 4).join('');
}

// NIP-30：カスタム絵文字。内容が :名前: で、emoji タグに同じ名前と https の画像があるものだけ、画像で出す（ほかは文字）
export function customEmojiOf(event) {
  const match = SHORTCODE.exec(String(event?.content ?? ''));
  if (!match) return null;
  const tag = (event.tags ?? []).find((candidate) => candidate[0] === 'emoji' && candidate[1] === match[1] && httpsUrl(candidate[2]));
  return tag ? { shortcode: match[1], url: httpsUrl(tag[2]) } : null;
}

// NIP-30：本文の中の :名前:。emoji タグに同じ名前と https の画像があるものだけ、画像の区間にする（ほかは文字）
const SHORTCODE_IN_TEXT = /:([A-Za-z0-9_-]{1,64}):/g;
export function emojiSegmentsOf(text, tags = []) {
  const source = String(text ?? '');
  const urls = new Map();
  for (const tag of tags ?? []) {
    if (tag?.[0] !== 'emoji' || urls.has(tag[1])) continue;
    const url = httpsUrl(tag[2]);
    if (url) urls.set(tag[1], url);
  }
  const out = [];
  let last = 0;
  for (const match of urls.size ? source.matchAll(SHORTCODE_IN_TEXT) : []) {
    const url = urls.get(match[1]);
    if (!url) continue;
    if (match.index > last) out.push({ type: 'text', value: source.slice(last, match.index) });
    out.push({ type: 'emoji', shortcode: match[1], url });
    last = match.index + match[0].length;
  }
  if (out.length === 0 || last < source.length) out.push({ type: 'text', value: source.slice(last) });
  return out;
}

// 集計の鍵：カスタムは「:名前:」（同じ絵文字をまとめる）、ほかは symbolOf
export function reactionKeyOf(event) {
  const custom = customEmojiOf(event);
  return custom ? `:${custom.shortcode}:` : symbolOf(event.content);
}

// ご自身のカスタム絵文字の一覧（NIP-30）：kind:10030 の emoji タグと、その a タグが指す kind:30030 のセットの emoji タグ。
// 同じ名前は先に見つけたものを使い、https の画像だけを残す。一覧の順。リアクションを選ぶシートに出す
// 上限は、壊れた・大きすぎる一覧で画面が止まらないためのもの。登録した絵文字は、ふつうはすべて出す
// （以前の 200 では、大きなセットを入れると、一覧の後ろの絵文字が出なかった）
export const MAX_CUSTOM_EMOJI = 3000;
export function customEmojisOf(state) {
  const found = new Map();
  const take = (event) => {
    for (const tag of event?.tags ?? []) {
      if (tag[0] !== 'emoji' || found.size >= MAX_CUSTOM_EMOJI) continue;
      const shortcode = typeof tag[1] === 'string' ? tag[1] : '';
      const url = httpsUrl(tag[2]);
      if (!SHORTCODE_NAME.test(shortcode) || !url || found.has(shortcode)) continue;
      found.set(shortcode, { shortcode, url });
    }
  };
  const list = state.emojiEvent ?? null;
  take(list);
  for (const tag of list?.tags ?? []) {
    if (tag[0] === 'a') take(state.emojiSets?.get(tag[1]));
  }
  return [...found.values()];
}

// カスタム絵文字の並び（よく使う順）。use は端末の記録（名前 → 選んだ回数）。回数の多い順に先に並べ、同じ回数と、使っていないものは一覧の順のまま。
// リアクションを選ぶシートと、新規ポストの一覧で同じ並びにする（issue #38）
export function rankCustomEmojis(emojis, use = {}) {
  const countOf = (shortcode) => (Object.prototype.hasOwnProperty.call(use, shortcode) ? use[shortcode] : 0);
  return emojis
    .map((emoji, index) => ({ emoji, index, count: countOf(emoji.shortcode) }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
    .map((entry) => entry.emoji);
}

// 本文の選んだ場所（選択の始まりと終わり）に :名前: を入れる。入れたあとの本文と、カーソルの位置を返す（compose.js）
export function insertShortcode(text, start, end, shortcode) {
  const source = String(text ?? '');
  const from = Math.max(0, Math.min(start ?? source.length, source.length));
  const to = Math.max(from, Math.min(end ?? from, source.length));
  const token = `:${shortcode}:`;
  return { text: source.slice(0, from) + token + source.slice(to), caret: from + token.length };
}

const EMPTY_PROFILE = Object.freeze({ name: '', display_name: '', picture: '', nip05: '', lud16: '' });
const profileMemo = new WeakMap();

// 相手の名前など（kind:0 を読んだ結果。読めないときは空）。ご自身の kind:0 は、同期で state.profile に入る（profiles には入らない）
// 写真を読み込んでよいのは、自分と、フォローしている人（kind:3）だけ。ほかの人は頭文字の円（foundation.family）。
// 知らない人の写真を読み込むと、写真のサーバーに「開いた」ことが伝わりうるため
export function pictureOf(state, pubkey) {
  if (pubkey !== state.me?.pubkey && !state.follows?.has(pubkey)) return '';
  return profileOf(state, pubkey).picture;
}

export function profileOf(state, pubkey) {
  const event = (pubkey === state.me?.pubkey ? state.profile : null) ?? state.profiles.get(pubkey);
  if (!event) return EMPTY_PROFILE;
  let parsed = profileMemo.get(event);
  if (!parsed) {
    parsed = parseProfile(event);
    profileMemo.set(event, parsed);
  }
  return parsed;
}

export function nameOf(state, pubkey, { verified = false, fallback } = {}) {
  return displayName(pubkey, profileOf(state, pubkey), { verified, fallback });
}

// 返信の行の「返信先」に出す人。手元の返信先の投稿、e タグに書かれた人、p タグの順に見る。
// p タグには会話にいる全員が入るので、書いた人のほかに1人だけのときに使う。決められなければ null（違う人の名前を出さない）
export function replyTargetOf(state, event) {
  const known = state.notes.get(parentRefOf(event).replyId)?.pubkey ?? parentAuthorOf(event);
  if (known) return known;
  const others = new Set(tagValues(event, 'p').filter((pubkey) => isHex64(pubkey) && pubkey !== event.pubkey));
  return others.size === 1 ? [...others][0] : null;
}

// 投稿の中に名前で出す人（本文の参照と、返信先）のうち、名前をまだ読んでいない人。新しい投稿から順に
export function unnamedIn(state, notes) {
  const people = [...notes]
    .sort((a, b) => b.created_at - a.created_at)
    .flatMap((note) => [isReply(note) ? replyTargetOf(state, note) : null, ...mentionsOf(note.content)]);
  return [...new Set(people)].filter((pubkey) => isHex64(pubkey) && pubkey !== state.me?.pubkey && !state.profiles.has(pubkey));
}

const hexTags = (event, name) => (event ? tagValues(event, name).filter(isHex64) : []);
const addressedTo = (event, me) => event.tags.some((tag) => tag[0] === 'p' && tag[1] === me);

// 画面が使う集合（自分、フォロー、ブロック、VIP、ブックマーク）と、既読の記録
export function context(state) {
  return {
    me: state.me?.pubkey ?? '',
    follows: state.follows,
    blocks: new Set([...hexTags(state.mutesEvent, 'p'), ...(state.hiddenBlocks ?? [])]),
    vip: new Set(state.local.vip),
    bookmarks: new Set(hexTags(state.bookmarksEvent, 'e')),
    read: state.local.read,
    baseline: state.local.baseline,
  };
}

// 未読：初回の同期より新しく、まだ既読の記録にないもの
export function isUnread(state, key, createdAt) {
  return createdAt > state.local.baseline && !state.local.read.has(key);
}

function noteRow(state, event, me) {
  const addressed = addressedTo(event, me);
  const reply = isReply(event);
  return {
    type: 'note',
    key: event.id,
    id: event.id,
    event,
    at: event.created_at,
    author: event.pubkey,
    mine: event.pubkey === me,
    addressed,
    reply,
    label: addressed ? (reply ? 'reply' : 'mention') : null,
    unread: event.pubkey !== me && isUnread(state, event.id, event.created_at),
    pending: state.pending.has(event.id),
  };
}

const titleOf = (event) => cleanLine(tagValues(event, 'title')[0] ?? '', 200);

// ご自身の記事の行（送信済み）。時刻は、最初に公開した時刻（記事のページと同じ）
function articleRow(state, event) {
  return { type: 'article', key: `a:${event.id}`, event, at: publishedAtOf(event), title: titleOf(event), pending: state.pending.has(event.id) };
}

// 同じ人の最新のリアクションだけを残す。新しい順
function latestPerPerson(events) {
  const latest = new Map();
  for (const event of events) {
    const current = latest.get(event.pubkey);
    if (!current || isNewer(event, current)) latest.set(event.pubkey, event);
  }
  return [...latest.values()].sort((a, b) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0));
}

// ある投稿へのリアクション（人ごとに最新の1件、新しい順）
export function reactionsTo(state, targetId) {
  const events = [];
  for (const event of state.reactions.values()) {
    if (lastTagValue(event, 'e') === targetId) events.push(event);
  }
  return latestPerPerson(events);
}

// 受信のリアクションの行：自分の投稿への、他の人のリアクションを、投稿ごとに1行にまとめる
function reactionRows(state, { me, blocks }) {
  const groups = new Map();
  for (const event of state.reactions.values()) {
    if (event.pubkey === me || blocks.has(event.pubkey) || !addressedTo(event, me)) continue;
    const targetId = lastTagValue(event, 'e');
    if (!isHex64(targetId)) continue;
    if (!groups.has(targetId)) groups.set(targetId, []);
    groups.get(targetId).push(event);
  }
  const rows = [];
  for (const [targetId, events] of groups) {
    const items = latestPerPerson(events);
    const latest = items[0];
    const readKey = `r:${targetId}:${latest.id}`;
    rows.push({
      type: 'reaction',
      key: `r:${targetId}`,
      targetId,
      at: latest.created_at,
      readKey,
      items,
      unread: isUnread(state, readKey, latest.created_at),
      target: state.notes.get(targetId) ?? null,
    });
  }
  return rows;
}

const byNewest = (a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

// 受信の行（すべて）：フォローしている人の投稿、あなた宛ての投稿、リアクション、ご自身の投稿（「すべてのイベント」に出す。オーナーの指示、2026-12-20）。ブロックした人は出さない。
// ブックマークした投稿も出さず、ブックマークの箱だけに出す（オーナーの依頼、2026-12-29）。外すと、受信に戻る
export function inboxRows(state) {
  const v = context(state);
  const rows = [];
  for (const event of state.notes.values()) {
    if (v.blocks.has(event.pubkey) || v.bookmarks.has(event.id)) continue;
    const mine = event.pubkey === v.me;
    const addressed = addressedTo(event, v.me);
    if (!mine && !addressed && !v.follows.has(event.pubkey)) continue;
    rows.push(noteRow(state, event, v.me));
  }
  rows.push(...reactionRows(state, v));
  return rows.sort(byNewest);
}

// 読んでいる投稿をブックマークすると、受信の並びから抜ける。前後へ移れるように、読んでいるあいだは、元の場所に残す
export function keepPlace(before, ids, id) {
  const at = before.indexOf(id);
  if (at < 0 || ids.includes(id)) return ids;
  const above = before.slice(0, at).findLast((other) => ids.includes(other));
  const place = ids.indexOf(above) + 1; // 上に何も残っていなければ、先頭
  return [...ids.slice(0, place), id, ...ids.slice(place)];
}

// 写真の欄を出すか（「連絡先の写真を表示」）。オフのときは、どの人の写真も、頭文字の丸も出さず、行の文字を左に詰める
export function showPhotos(state) {
  return state.local.view?.avatars !== false;
}

// 受信の中での絞り込み。filter は all（すべてのイベント）・follow（フォロー：フォローしている人の投稿。返信は入れない）・addressed（あなた宛て）・reactions（リアクション）
// narrow は、フィルターのシートの条件（NARROW_KEYS）。投稿の行だけを絞る（未読だけは、リアクションの行も絞る）
export function filterRows(state, rows, { filter = 'all', unreadOnly = false, search = '', narrow = {} } = {}) {
  let out = rows;
  if (filter === 'follow') out = out.filter((row) => row.type === 'note' && state.follows.has(row.author) && !isReply(row.event));
  if (filter === 'addressed') out = out.filter((row) => row.type === 'note' && row.addressed);
  if (filter === 'reactions') out = out.filter((row) => row.type === 'reaction');
  if (unreadOnly) out = out.filter((row) => row.unread);
  if (NARROW_KEYS.some((key) => narrow[key])) out = narrowRows(state, out, narrow);
  const query = String(search ?? '').trim().toLowerCase();
  if (query) {
    out = out.filter((row) => {
      const note = row.type === 'reaction' ? row.target : row.event;
      const text = note ? `${nameOf(state, note.pubkey)} ${row.type === 'article' ? `${titleOf(note)} ` : ''}${note.content}` : '';
      const names = row.type === 'reaction' ? row.items.map((item) => nameOf(state, item.pubkey)).join(' ') : '';
      return `${text} ${names}`.toLowerCase().includes(query);
    });
  }
  return out;
}

// フィルターのシートの条件（端末に残さない）。宛先（返信・メンション）、絞り込み（画像・VIP・今日）
export const NARROW_KEYS = Object.freeze(['reply', 'mention', 'image', 'vip', 'today']);

// 条件のうち選んだものだけを使う。宛先の中は「どれか」（返信か、メンション）、ほかの条件はすべてに合う（投稿の行だけ）
function narrowRows(state, rows, narrow) {
  const v = context(state);
  const today = startOfToday();
  const addressed = narrow.reply || narrow.mention;
  return rows.filter((row) => {
    if (row.type !== 'note') return false;
    if (addressed && !((narrow.reply && row.label === 'reply') || (narrow.mention && row.label === 'mention'))) return false;
    if (narrow.image && !hasImage(row.event.content)) return false;
    if (narrow.vip && !v.vip.has(row.author)) return false;
    if (narrow.today && row.at < today) return false;
    return true;
  });
}

// 今日の始まり（端末の時刻の0時）を、秒で
function startOfToday() {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return Math.floor(day.getTime() / 1000);
}

// 箱の中身の行。inbox・vip・sent・drafts・scheduled・bookmarks・mutes、または person:公開鍵（その人の投稿の一覧）
export function boxRows(state, box) {
  const v = context(state);
  if (box === 'inbox') return inboxRows(state);
  if (box === 'drafts') {
    return [...state.local.drafts]
      .sort((a, b) => b.updated - a.updated)
      .map((draft) => ({ type: 'draft', key: `d:${draft.id}`, draft, at: draft.updated }));
  }
  // 予約は、送る時刻の早い順（次に出るものが上）
  if (box === 'scheduled') {
    return [...state.local.scheduled]
      .sort((a, b) => a.event.created_at - b.event.created_at)
      .map((item) => ({ type: 'scheduled', key: `s:${item.ticket}`, item, at: item.event.created_at }));
  }
  if (box === 'mutes') {
    return [...v.blocks].map((pubkey) => ({ type: 'mute', key: `m:${pubkey}`, pubkey, at: 0 })).sort((a, b) => {
      const x = nameOf(state, a.pubkey);
      const y = nameOf(state, b.pubkey);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }
  const notes = [...state.notes.values()];
  let picked;
  if (box === 'vip') picked = notes.filter((e) => v.vip.has(e.pubkey) && !v.blocks.has(e.pubkey) && e.pubkey !== v.me);
  else if (box === 'sent') picked = notes.filter((e) => e.pubkey === v.me);
  else if (box === 'bookmarks') picked = notes.filter((e) => v.bookmarks.has(e.id));
  else if (box.startsWith('person:')) {
    const pubkey = box.slice('person:'.length);
    picked = notes.filter((e) => e.pubkey === pubkey);
  } else picked = [];
  const articles = box === 'sent' ? [...state.articles.values()].map((event) => articleRow(state, event)) : [];
  return [...picked.map((event) => noteRow(state, event, v.me)), ...articles].sort(byNewest);
}

// 箱ごとの未読（件数を出すのは、受信のあなた宛ての未読だけ。ガイド：pattern.mailboxes）
export function unreadCount(state) {
  return inboxRows(state).filter((row) => row.unread && (row.type === 'reaction' || row.addressed)).length;
}

export function draftCount(state) {
  return state.local.drafts.length;
}

export function scheduledCount(state) {
  return state.local.scheduled.length;
}

// この投稿への返信（会話の順：古い順）。ブロックした人の返信は出さない
export function repliesOf(state, id) {
  const v = context(state);
  const replies = [];
  for (const event of state.notes.values()) {
    if (v.blocks.has(event.pubkey)) continue;
    if (parentRefOf(event).replyId === id) replies.push(noteRow(state, event, v.me));
  }
  return replies.sort((a, b) => a.at - b.at);
}

// 読む画面：リアクションの数（絵文字ごと）と、自分のリアクション（取り消すため）
export function reactionSummary(state, id) {
  const v = context(state);
  const counts = new Map();
  const glyphs = new Map(); // 集計の鍵 → カスタム絵文字（画像で出す）。ほかは文字
  const people = [];
  let mine = null;
  for (const event of reactionsTo(state, id)) {
    if (v.blocks.has(event.pubkey)) continue;
    if (event.pubkey === v.me) mine = event;
    const key = reactionKeyOf(event);
    if (!glyphs.has(key)) glyphs.set(key, customEmojiOf(event));
    counts.set(key, (counts.get(key) ?? 0) + 1);
    people.push(event.pubkey);
  }
  return { total: people.length, counts: [...counts.entries()], glyphs, people, mine };
}

// 既読にする鍵（行を開いたとき・すべて既読にしたとき）
export function keysToRead(rows) {
  return rows.flatMap((row) => {
    // ご自身の投稿は、未読にならない（既読の記録には入れない）
    if (row.type === 'note') return row.mine ? [] : [row.id];
    if (row.type === 'reaction') return [row.readKey];
    return [];
  });
}
