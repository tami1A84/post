// 画面が読む状態。リレーから読んだ内容は sync の結果を absorb で入れる（新しい方を残す）。
// 端末に保存する形は toRecord / fromRecord で行き来する。端末だけの記録（既読・下書き・VIP・箱の並び）も、同じ記録に入れる。
// 書き込みの途中の投稿は、一時的な id（pending:…）で notes に入る。保存には入れない。
import { SHORTCODE_NAME, addressOf, isHex64, isNewer, isWellFormed, tagValues } from './events.js';
import { ARTICLE_KIND } from './content.js';
import { mergePlaces, packPlaces, unpackPlaces } from './places.js';
import { parseRelayTags } from './relay-list.js';
import { ticketTime } from './schedule-rules.js';

export const DEFAULT_BOXES = Object.freeze(['inbox', 'vip', 'sent', 'drafts', 'scheduled', 'bookmarks', 'mutes']);
export const MAX_NOTES = 400;
const FIRST_NOTES = 100; // 保存を減らすときも、必ず先に残す新しい投稿の数
const MAX_REACTIONS = 800;
const MAX_PROFILES = 1500;
const MAX_RELAY_LISTS = 1500;
const MAX_READ = 4000;
const MAX_EMOJI_SETS = 200;
const MAX_DRAFTS = 50;
const MAX_SCHEDULED = 50; // 送る時刻を待っている予約（端末の記録）
const MAX_EMOJI_USE = 200; // カスタム絵文字の選んだ回数（端末の記録）。多いものから残す
const MAX_ZAPS = 2000; // 自分が送った ZAP の記録（投稿ごとの合計）。後から送ったものを残す

export function defaultLocal() {
  return {
    read: new Set(),
    baseline: 0, // 初回の同期の時刻。これより前のものは、既読として扱う
    vip: [],
    boxes: DEFAULT_BOXES.map((id) => ({ id, visible: true })),
    lastBox: 'inbox',
    filter: 'all',
    view: { categories: true, avatars: true },
    drafts: [],
    scheduled: [], // 予約した投稿（送る時刻まで。schedule-flow.js）
    emojiUse: {}, // カスタム絵文字の名前 → 選んだ回数（よく使う順に並べる）
    zaps: {}, // 自分が送った ZAP（投稿の id → 払いが済んだ sats の合計。この端末の記録）
  };
}

function freshState() {
  return {
    me: null, // { pubkey }
    profile: null, // 自分の kind:0
    followEvent: null, // 自分の kind:3
    follows: new Set(),
    mutesEvent: null, // 自分の kind:10000（ブロックの一覧。公開の部分はここから読む）
    hiddenBlocks: [], // ブロックの一覧の、暗号化された部分の人（blocks.js）
    bookmarksEvent: null, // 自分の kind:10003
    emojiEvent: null, // 自分の kind:10030（カスタム絵文字の一覧）
    emojiSets: new Map(), // 住所（30030:公開鍵:d）→ kind:30030（一覧が指すセット）
    relayEvent: null, // 自分の kind:10002
    relays: { read: [], write: [] },
    notes: new Map(), // id → kind:1
    articles: new Map(), // 住所（30023:公開鍵:d）→ ご自身の記事（送信済みに出す。端末には保存せず、同期のたびに読む）
    reactions: new Map(), // id → kind:7
    profiles: new Map(), // 公開鍵 → kind:0
    relayLists: new Map(), // 公開鍵 → kind:10002
    places: new Map(), // フォローの人の投稿を、どこまで読んだか（places.js）。notes と一緒に保存する
    pending: new Map(), // 一時的な id → true（送信中）
    local: defaultLocal(),
    sync: { status: 'idle', at: 0 }, // idle・cached（保存から出した）・loading・done・error
    ui: {
      sheet: null, // 開いているシート（種類と中身）
      compose: null, // 新規ポストのシート（開いているときだけ）
      zap: null, // ZAP のシート（開いているときだけ。金額の状態。zap-flow.js）
      wallet: null, // ウォレットのシート（開いているときだけ。通知と、つなぐ最中か。zap-flow.js）
      notice: '',
      unreadOnly: false,
      narrow: { reply: false, mention: false, image: false, vip: false, today: false },
      reactionPending: new Map(), // 投稿の id → 送信中の絵文字（取り消すときは null）
    },
    signin: { support: 'checking', busy: false, notice: '', choice: null },
    keys: { sheet: null, busy: false, notice: '', pending: null, saved: false, exportStep: null },
  };
}

let state = freshState();
const listeners = new Set();

export const getState = () => state;

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of listeners) listener(state);
}

export function update(patch) {
  state = Object.freeze({ ...state, ...patch });
  emit();
}

// Map や Set を直接変えたあとに呼ぶ（画面を組み直す）
export const touch = emit;

// 同じ鍵の別の画面へ戻すときに使う。鍵を外すと、残りのものはすべて消す
export function resetAccount() {
  shownAuthor = '';
  const keep = { signin: state.signin, keys: state.keys };
  state = Object.freeze({ ...freshState(), ...keep, signin: { ...state.signin, busy: false, notice: '', choice: null } });
  emit();
}

// 新しい方を残す。古いものや形の違うものは捨てる
function replaceable(current, event, kind, pubkey) {
  if (!event || !isWellFormed(event) || event.kind !== kind || event.pubkey !== pubkey) return current;
  return !current || isNewer(event, current) ? event : current;
}

// いま人の投稿の一覧で開いている人。その人の投稿は、古くても上限で消さない（開いた一覧が空にならないように）
let shownAuthor = '';
export function keepAuthor(pubkey) {
  shownAuthor = pubkey;
}

// 上限を超えたら、古いものから減らす。keep に当たるもの（pending・ご自身の投稿・ブックマーク）は上限の数に入れず、消さない
function cap(map, limit, keep = () => false) {
  const evictable = [...map.entries()].filter(([key, event]) => !keep(key, event));
  if (evictable.length <= limit) return;
  evictable.sort((a, b) => (a[1].created_at ?? 0) - (b[1].created_at ?? 0));
  for (const [key] of evictable.slice(0, evictable.length - limit)) map.delete(key);
}

// 同期の結果を入れる（sync.syncAccount の戻り値）。取れたものは、古いものより新しい時だけ置き換える
export function absorb(patch) {
  const s = state;
  const pubkey = s.me?.pubkey ?? '';
  const profile = replaceable(s.profile, patch.own.profile, 0, pubkey);
  const followEvent = replaceable(s.followEvent, patch.own.follow, 3, pubkey);
  const mutesEvent = replaceable(s.mutesEvent, patch.own.mutes, 10000, pubkey);
  const bookmarksEvent = replaceable(s.bookmarksEvent, patch.own.bookmarks, 10003, pubkey);
  const emojiEvent = replaceable(s.emojiEvent, patch.own.emoji, 10030, pubkey);
  const relayEvent = replaceable(s.relayEvent, patch.own.relay, 10002, pubkey);

  for (const event of patch.notes) if (isWellFormed(event)) s.notes.set(event.id, event);
  // 上限を超えたときに残すもの：送信中、ご自身の投稿（送信済みの一覧に出すため）、ブックマーク（保存の一覧に出すため）。ほかの人の古い投稿から減らす
  const saved = new Set(bookmarksEvent ? tagValues(bookmarksEvent, 'e') : []);
  cap(s.notes, MAX_NOTES, (key, event) => s.pending.has(key) || event.pubkey === pubkey || event.pubkey === shownAuthor || saved.has(key));
  for (const event of patch.reactions) if (isWellFormed(event)) s.reactions.set(event.id, event);
  cap(s.reactions, MAX_REACTIONS);
  for (const event of patch.profiles) {
    if (!isWellFormed(event) || event.kind !== 0) continue;
    const current = s.profiles.get(event.pubkey);
    if (!current || isNewer(event, current)) s.profiles.set(event.pubkey, event);
  }
  cap(s.profiles, MAX_PROFILES);
  for (const event of patch.relayLists) {
    if (!isWellFormed(event) || event.kind !== 10002) continue;
    const current = s.relayLists.get(event.pubkey);
    if (!current || isNewer(event, current)) s.relayLists.set(event.pubkey, event);
  }
  cap(s.relayLists, MAX_RELAY_LISTS);
  for (const event of patch.emojiSets ?? []) {
    if (!isWellFormed(event) || event.kind !== 30030) continue;
    const address = addressOf(event);
    const current = s.emojiSets.get(address);
    if (!current || isNewer(event, current)) s.emojiSets.set(address, event);
  }
  cap(s.emojiSets, MAX_EMOJI_SETS);
  for (const event of patch.articles ?? []) {
    const address = addressOf(event);
    const latest = replaceable(s.articles.get(address), event, ARTICLE_KIND, pubkey);
    if (latest) s.articles.set(address, latest);
  }

  const follows = followEvent === s.followEvent ? s.follows : followsOf(followEvent);
  const relays = relayEvent === s.relayEvent ? s.relays : { read: patch.own.read, write: patch.own.write };
  const places = patch.places ?? s.places;
  update({ profile, followEvent, follows, mutesEvent, bookmarksEvent, emojiEvent, relayEvent, relays, places });
}

export function followsOf(event) {
  return new Set(event ? tagValues(event, 'p').filter(isHex64) : []);
}

// 保存する投稿の並び。大きすぎるときは後ろから減らすので（cache.js）、先に残すものを前に置く：
// 開いてすぐに出す新しい投稿、ブックマーク、ご自身の投稿、そのほかの投稿。それぞれ新しい順
function notesToKeep(s) {
  const notes = [...s.notes.values()].filter((event) => !s.pending.has(event.id)).sort(newestFirst);
  const saved = new Set(s.bookmarksEvent ? tagValues(s.bookmarksEvent, 'e') : []);
  const rankOf = (event) => (saved.has(event.id) ? 0 : event.pubkey === s.me?.pubkey ? 1 : 2);
  const rest = notes.slice(FIRST_NOTES);
  return [...notes.slice(0, FIRST_NOTES), ...[0, 1, 2].flatMap((rank) => rest.filter((event) => rankOf(event) === rank))];
}

const newestFirst = (a, b) => b.created_at - a.created_at;

// 端末に保存する形。pending（送信中）の投稿は入れない。どの一覧も、先に残すものを前に置く
export function toRecord(s) {
  const notes = notesToKeep(s);
  const authors = new Set(notes.map((event) => event.pubkey));
  const profiles = [...s.profiles.values()].slice(-MAX_PROFILES);
  return {
    own: [s.profile, s.followEvent, s.mutesEvent, s.bookmarksEvent, s.emojiEvent, s.relayEvent].filter(Boolean),
    notes,
    reactions: [...s.reactions.values()].sort(newestFirst),
    profiles: [...profiles.filter((event) => authors.has(event.pubkey)), ...profiles.filter((event) => !authors.has(event.pubkey))],
    relayLists: [...s.relayLists.values()].slice(-MAX_RELAY_LISTS),
    emojiSets: [...s.emojiSets.values()].slice(-MAX_EMOJI_SETS),
    places: packPlaces(s.places),
    local: {
      read: [...s.local.read].slice(-MAX_READ),
      baseline: s.local.baseline,
      vip: s.local.vip,
      boxes: s.local.boxes,
      lastBox: s.local.lastBox,
      filter: s.local.filter,
      view: s.local.view,
      drafts: s.local.drafts,
      scheduled: s.local.scheduled,
      emojiUse: s.local.emojiUse,
      zaps: s.local.zaps,
    },
  };
}

// 保存から読んだものを、画面の状態の形にする。形が違うものは捨てる
export function fromRecord(record, pubkey) {
  const own = (kind) => record.own.find((event) => event.kind === kind && event.pubkey === pubkey) ?? null;
  const followEvent = own(3);
  const relayEvent = own(10002);
  const notes = new Map(record.notes.filter((event) => event.kind === 1).map((event) => [event.id, event]));
  const reactions = new Map(record.reactions.filter((event) => event.kind === 7).map((event) => [event.id, event]));
  const profiles = new Map(record.profiles.filter((event) => event.kind === 0).map((event) => [event.pubkey, event]));
  const relayLists = new Map(record.relayLists.filter((event) => event.kind === 10002).map((event) => [event.pubkey, event]));
  return {
    profile: own(0),
    followEvent,
    follows: followsOf(followEvent),
    mutesEvent: own(10000),
    bookmarksEvent: own(10003),
    emojiEvent: own(10030),
    relayEvent,
    relays: relayEvent ? parseRelayTags(relayEvent.tags) : { read: [], write: [] },
    notes,
    reactions,
    profiles,
    relayLists,
    places: unpackPlaces(record.places),
    emojiSets: new Map((record.emojiSets ?? []).filter((event) => event.kind === 30030).map((event) => [addressOf(event), event])),
    local: sanitizeLocal(record.local),
  };
}

// 保存から読んだもの（fromRecord の形）を、いまの画面の状態に合わせて入れる。
// 読むのが遅れたとき、そのあいだに届いたイベントと、操作（書きはじめた下書き、既読など）を残すため。開いた直後なら、読んだものがそのまま入る。
// gone は、読む前に消した投稿とリアクションの id、unread は、読む前に未読に戻したもの（保存にあっても、戻さない）
export function mergeSaved(saved, { gone = new Set(), unread = new Set() } = {}) {
  const s = state;
  const newer = (current, old) => (current && (!old || !isNewer(old, current)) ? current : (old ?? null));
  const events = (name) => new Map([...saved[name], ...s[name]].filter(([id]) => !gone.has(id)));
  const latest = (name) => {
    const map = new Map(saved[name]);
    for (const [key, event] of s[name]) map.set(key, newer(event, map.get(key)));
    return map;
  };
  const followEvent = newer(s.followEvent, saved.followEvent);
  const relayEvent = newer(s.relayEvent, saved.relayEvent);
  update({
    profile: newer(s.profile, saved.profile),
    followEvent,
    follows: followEvent === s.followEvent ? s.follows : saved.follows,
    mutesEvent: newer(s.mutesEvent, saved.mutesEvent),
    bookmarksEvent: newer(s.bookmarksEvent, saved.bookmarksEvent),
    emojiEvent: newer(s.emojiEvent, saved.emojiEvent),
    relayEvent,
    relays: relayEvent === s.relayEvent ? s.relays : saved.relays,
    notes: events('notes'),
    reactions: events('reactions'),
    profiles: latest('profiles'),
    relayLists: latest('relayLists'),
    emojiSets: latest('emojiSets'),
    places: mergePlaces(saved.places, s.places),
    local: mergeLocal(saved.local, s.local, unread),
    sync: s.sync.status === 'idle' ? { status: 'cached', at: 0 } : s.sync,
  });
}

// 端末だけの記録を合わせる。増えていくものは両方を残し、選ぶものは、既定の値から変えてあれば、いまの方を使う
function mergeLocal(saved, current, unread) {
  const base = defaultLocal();
  const chosen = (name) => (current[name] === base[name] ? saved[name] : current[name]);
  const without = (list, others, key) => list.filter((item) => !others.some((other) => other[key] === item[key]));
  const sum = (a, b) => ({ ...a, ...Object.fromEntries(Object.entries(b).map(([key, count]) => [key, (Object.hasOwn(a, key) ? a[key] : 0) + count])) });
  const moved = current.boxes.some((box, index) => box.id !== base.boxes[index].id);
  const hidden = (boxes, id) => boxes.some((box) => box.id === id && !box.visible);
  return {
    read: new Set([...[...saved.read].filter((key) => !unread.has(key)), ...current.read]),
    baseline: saved.baseline || current.baseline, // 初回の同期の時刻は、先にあったもの
    vip: [...new Set([...saved.vip, ...current.vip])],
    boxes: (moved ? current : saved).boxes.map(({ id }) => ({ id, visible: !hidden(saved.boxes, id) && !hidden(current.boxes, id) })),
    lastBox: chosen('lastBox'),
    filter: chosen('filter'),
    view: { categories: saved.view.categories && current.view.categories, avatars: saved.view.avatars && current.view.avatars },
    drafts: [...current.drafts, ...without(saved.drafts, current.drafts, 'id')].slice(0, MAX_DRAFTS),
    scheduled: [...without(saved.scheduled, current.scheduled, 'ticket'), ...current.scheduled],
    emojiUse: sanitizeEmojiUse(sum(saved.emojiUse, current.emojiUse)),
    zaps: sanitizeZaps(sum(saved.zaps, current.zaps)),
  };
}

const isString = (value) => typeof value === 'string';

// 保存から読んだ端末の記録を、形を確かめてから使う（壊れていれば既定の値）
export function sanitizeLocal(raw) {
  if (!raw || typeof raw !== 'object') return defaultLocal();
  // 箱は、知っている id だけを一度ずつ残し、足りないものは表示ありで足す（受信は常に表示）
  const known = Array.isArray(raw.boxes)
    ? raw.boxes
        .filter((box) => DEFAULT_BOXES.includes(box?.id))
        .filter((box, index, all) => all.findIndex((other) => other.id === box.id) === index)
        .map((box) => ({ id: box.id, visible: box.id === 'inbox' ? true : box.visible !== false }))
    : [];
  // 足りない箱は、既定の並びでひとつ前の箱のすぐ後ろに入れる（あとから増えた「予約」は、下書きの次に出る）
  const boxes = [...known];
  DEFAULT_BOXES.forEach((id, index) => {
    if (boxes.some((box) => box.id === id)) return;
    const before = boxes.findIndex((box) => box.id === DEFAULT_BOXES[index - 1]);
    boxes.splice(before + 1, 0, { id, visible: true });
  });
  const drafts = Array.isArray(raw.drafts)
    ? raw.drafts.filter((d) => d && isString(d.id) && isString(d.text)).slice(0, MAX_DRAFTS)
    : [];
  return {
    read: new Set(Array.isArray(raw.read) ? raw.read.filter(isString).slice(-MAX_READ) : []),
    baseline: Number.isSafeInteger(raw.baseline) ? raw.baseline : 0,
    vip: Array.isArray(raw.vip) ? raw.vip.filter(isHex64) : [],
    boxes,
    lastBox: DEFAULT_BOXES.includes(raw.lastBox) ? raw.lastBox : 'inbox',
    filter: ['all', 'follow', 'addressed', 'reactions'].includes(raw.filter) ? raw.filter : 'all',
    view: { categories: raw.view?.categories !== false, avatars: raw.view?.avatars !== false },
    drafts,
    scheduled: sanitizeScheduled(raw.scheduled),
    emojiUse: sanitizeEmojiUse(raw.emojiUse),
    zaps: sanitizeZaps(raw.zaps),
  };
}

// 予約：札と、署名済みの投稿（created_at が札の時刻と同じ）と、送り先がある形のものだけ。
// state は ok（預けた）・unsure（預けられたか、まだ確かめていない）・missed（時刻を過ぎても出ていない）
export function sanitizeScheduled(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && isWellFormed(item.event) && ticketTime(item.ticket) === item.event.created_at && Array.isArray(item.urls) && item.urls.every(isString) && isString(item.draft?.text))
    .map((item) => ({ ticket: item.ticket, event: item.event, urls: item.urls, draft: item.draft, state: ['ok', 'missed'].includes(item.state) ? item.state : 'unsure' }))
    .slice(0, MAX_SCHEDULED);
}

// 選んだ回数（カスタム絵文字の名前 → 回数）。名前の形と、正の整数だけを残す。多すぎれば、回数の多い順に上限まで
export function sanitizeEmojiUse(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const kept = Object.entries(raw).filter(([name, count]) => SHORTCODE_NAME.test(name) && Number.isSafeInteger(count) && count > 0);
  return Object.fromEntries(kept.sort((a, b) => b[1] - a[1]).slice(0, MAX_EMOJI_USE));
}

// 自分が送った ZAP（投稿の id → 払いが済んだ sats の合計）。id の形（64桁の16進）と、正の整数だけを残す。多すぎれば、後から送ったものを残す
export function sanitizeZaps(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const kept = Object.entries(raw).filter(([id, sats]) => isHex64(id) && Number.isSafeInteger(sats) && sats > 0);
  return Object.fromEntries(kept.slice(-MAX_ZAPS));
}

export { MAX_DRAFTS, MAX_SCHEDULED };
