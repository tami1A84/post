// どこまで読んだか。開くたびに全部を頼み直さず、前回の続きだけを読むため（sync.js）。リレーごとに、次の組で覚える：
// フォローしている人（公開鍵。投稿）、OWN（ご自身の投稿）、ADDRESSED（あなた宛ての返信・メンションとリアクション）。
// 形は「リレーの URL 公開鍵」→ { at, full }。
// - at：そのリレーから読めた、いちばん新しいイベントの時刻。端末の時計ではなく、届いたものの時刻で決める
//   （端末の時計が進んでいても、読んでいない分を飛ばさないように）。先の日付のもの（いまより後）は、数えない。
// - full：まるごと読んだ時刻（フォローの人は14日分、OWN と ADDRESSED は件数の上限まで）。
// 進めるのは、リレーが返事（EOSE）をしたときだけ。つながらない・断られた・途中で切れた・時間切れのときは、前のまま。
// 件数の上限（500件）で切れた読みでも進めてよい：新しいものから500件は届いていて、端末に残すのは、そのうち新しい400件まで（store.js の MAX_NOTES）。
// 投稿と同じ記録に保存する（cache.js）。投稿の記録がない・減らされたときは、これも無しにして、まるごと読む。リアクションが減らされたときは、ADDRESSED だけを無しにする。
// LISTS_CHECKED は、フォローしている人の関係リスト（kind:10002）を、最後に全員分聞いた時刻。同じ記録に並べて置く。
import { isHex64 } from './events.js';

export const NOTE_WINDOW_SECONDS = 14 * 86400; // フォローしている人の投稿は、直近14日を読む
export const NOTE_LIMIT = 500;
export const OVERLAP_SECONDS = 6 * 3600; // 続きを読むときに重ねる長さ。遅れてリレーに届いた投稿を拾う
export const FULL_EVERY_SECONDS = 86400; // これだけたったら、まるごと読み直す。重ねた長さより遅れて届いた投稿を拾う

// 公開鍵の代わりに置く名前（公開鍵は64文字の16進数なので、重ならない）
export const OWN = 'own';
export const ADDRESSED = 'addressed';
const ALL = 'all';
const NAMES = new Set([OWN, ADDRESSED, ALL]);
export const LIST_EVERY_SECONDS = 6 * 3600; // 関係リストは、これだけたったら全員分を聞き直す（オーナーの依頼、2026-12-31）

export const placeKey = (url, pubkey) => `${url} ${pubkey}`;
export const LISTS_CHECKED = placeKey('lists', ALL);

// 続きだけを読んでよい組なら、その記録。初めての組・まるごと読み直すころ・時計が戻って記録のほうが先になったときは null
function usable(places, url, pubkey, now) {
  const place = places.get(placeKey(url, pubkey));
  return place && place.at <= now && place.full <= now && now - place.full < FULL_EVERY_SECONDS ? place : null;
}

// 一つのリレーへの、投稿と名前（kind:0）の頼み方。続きでよい人と、まるごと読む人を、条件で分ける。
// named は、名前が端末にある人。名前が無い人には、名前だけは期間を付けずに頼む
export function noteFilters(places, url, authors, { named = new Set(), now }) {
  const windowStart = now - NOTE_WINDOW_SECONDS;
  const found = new Map(authors.map((pubkey) => [pubkey, usable(places, url, pubkey, now)]));
  const next = authors.filter((pubkey) => found.get(pubkey));
  const whole = authors.filter((pubkey) => !found.get(pubkey));
  const since = Math.max(windowStart, next.reduce((min, pubkey) => Math.min(min, found.get(pubkey).at), Infinity) - OVERLAP_SECONDS);
  const nextNames = next.filter((pubkey) => named.has(pubkey));
  const wholeNames = authors.filter((pubkey) => !found.get(pubkey) || !named.has(pubkey));
  return [
    next.length && { kinds: [1], authors: next, since, limit: NOTE_LIMIT },
    whole.length && { kinds: [1], authors: whole, since: windowStart, limit: NOTE_LIMIT },
    nextNames.length && { kinds: [0], authors: nextNames, since },
    wholeNames.length && { kinds: [0], authors: wholeNames },
  ].filter(Boolean);
}

// ご自身の投稿・あなた宛てのものの頼み方。前回の続きでよければ since を付ける
export function continued(places, url, name, filter, now) {
  const place = usable(places, url, name, now);
  return place ? { ...filter, since: Math.max(0, place.at - OVERLAP_SECONDS) } : filter;
}

// 関係リストを、全員分聞いたばかりか（時計が戻って記録のほうが先になったときは、聞き直す）
export function listsAreFresh(places, now) {
  const at = places.get(LISTS_CHECKED)?.at ?? 0;
  return at <= now && now - at < LIST_EVERY_SECONDS;
}

// リレーが返事をしたあとの、新しい記録。places と now は、頼んだときと同じものを渡す。何も届かず、前の記録も無い組は、入れない（次もまるごと読む）
export function placesAfter(places, url, authors, events, now) {
  const newest = events.reduce((max, event) => (event.created_at <= now ? Math.max(max, event.created_at) : max), 0);
  const out = [];
  for (const pubkey of authors) {
    const before = usable(places, url, pubkey, now);
    if (before) out.push([placeKey(url, pubkey), { at: Math.max(before.at, newest), full: before.full }]);
    else if (newest) out.push([placeKey(url, pubkey), { at: newest, full: now }]);
  }
  return out;
}

// 二つの記録を合わせる（端末の保存が、同期より遅れて読めたとき）。組ごとに、先まで読んだほうを残す
export function mergePlaces(a, b) {
  const out = new Map(a);
  for (const [key, place] of b) {
    const other = out.get(key);
    if (!other || place.at > other.at) out.set(key, place);
  }
  return out;
}

// 端末に保存する形：同じリレーで記録が同じ人は、一つにまとめる
export function packPlaces(places) {
  const groups = new Map();
  for (const [key, { at, full }] of places) {
    const [url, pubkey] = key.split(' ');
    const name = `${url} ${at} ${full}`;
    if (!groups.has(name)) groups.set(name, { url, at, full, authors: [] });
    groups.get(name).authors.push(pubkey);
  }
  return [...groups.values()];
}

// 保存する形から、あなた宛ての組だけを外す（リアクションを減らして保存するとき。減らした分を、次に開いたときに読み直すため）
export function withoutAddressed(packed) {
  return packed?.map((group) => ({ ...group, authors: group.authors.filter((name) => name !== ADDRESSED) })).filter((group) => group.authors.length > 0);
}

// 保存から読む。形の違うものは捨てる（その組は、まるごと読み直す）
export function unpackPlaces(raw) {
  const places = new Map();
  const isTime = (value) => Number.isSafeInteger(value) && value > 0;
  for (const group of Array.isArray(raw) ? raw : []) {
    if (typeof group?.url !== 'string' || !isTime(group.at) || !isTime(group.full) || !Array.isArray(group.authors)) continue;
    for (const pubkey of group.authors.filter((name) => isHex64(name) || NAMES.has(name))) places.set(placeKey(group.url, pubkey), { at: group.at, full: group.full });
  }
  return places;
}
