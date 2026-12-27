// 関係リスト（kind:10002、NIP-65）の読み込みと、読み・書きに使うリレーの決め方（flow.publish）。
// インデクサーは信用しない前提で、受け取ったイベントは id・署名・作者・種類を確かめてから使う。
import { isHex64, isValidEvent, newest } from './events.js';
import { normalizeRelayUrl, queryRelays } from './relay.js';

export { normalizeRelayUrl };

// 調べるだけに使うリレー。読み・書きの先からは外す（ガイド：flow.publish。連絡先アプリと同じ）
export const INDEXER_RELAY = 'wss://directory.yabu.me';
// 取れなかったときに使うリレー。読みにも、書きにも使う（送り先の yabu.me）
export const FALLBACK_RELAY = 'wss://yabu.me';

// 関係リストを問い合わせる先。ほかの7つのアプリのアグリゲーターと同じ5か所（foundation.family。オーナーの依頼、2026-12-27）。
// 1か所だけだと、そこが止まったときに調べられず、古い一覧が返ることもある。まとめて聞き、作者ごとにいちばん新しいものを使う
export const INDEXER_RELAYS = [
  INDEXER_RELAY,
  FALLBACK_RELAY,
  'wss://purplepag.es',
  'wss://user.kindpag.es',
  'wss://indexer.coracle.social',
];
// 返事をしない調べ先に、待たされないための長さ。どこかから返事が届いたあと、残りをここまで待つ
export const NEWER_WAIT_MS = 300; // 頼んだ人の一覧がそろっているとき（もっと新しい版が、ほかにあるかもしれない）
const MISSING_WAIT_MS = 2000; // まだ見つからない人がいるとき

export const RELAY_LIST_KIND = 10002;
const MAX_RELAYS = 20;
const MAX_EVENTS_PER_QUERY = 5000;
const CHUNK = 150;
const DEFAULT_TIMEOUT_MS = 6000;

// r タグを読みと書きに分ける。印がなければ両方（NIP-65）。知らない印は無視する。
export function parseRelayTags(tags) {
  const read = new Set();
  const write = new Set();
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag[0] !== 'r') continue;
    const url = normalizeRelayUrl(tag[1]);
    if (!url) continue;
    const marker = tag[2];
    if (marker === undefined || marker === '') {
      read.add(url);
      write.add(url);
    } else if (marker === 'read') {
      read.add(url);
    } else if (marker === 'write') {
      write.add(url);
    }
  }
  return { read: [...read].slice(0, MAX_RELAYS), write: [...write].slice(0, MAX_RELAYS) };
}

// 作者と種類が合い、形・id・署名が正しいものだけ true
export function isValidRelayListEvent(event, pubkey) {
  if (!isHex64(pubkey) || !event || typeof event !== 'object') return false;
  if (event.kind !== RELAY_LIST_KIND || event.pubkey !== pubkey) return false;
  return isValidEvent(event);
}

// 有効なイベントの中で最新の一覧を作る。ひとつもなければ null
export function latestRelayList(events, pubkey) {
  const best = newest(events.filter((event) => isValidRelayListEvent(event, pubkey)));
  if (best === null) return null;
  return { createdAt: best.created_at, event: best, ...parseRelayTags(best.tags) };
}

// 残りの調べ先を、あと何ミリ秒待つか（relay.js の onAnswer）。
// careful は、書く前にご自身の一覧を調べるとき。古い一覧で送り先を決めないように、そろっていても長く待つ
export function waitForOthers(events, authors, { careful = false } = {}) {
  const found = new Set(events.map((event) => event.pubkey));
  return !careful && authors.every((pubkey) => found.has(pubkey)) ? NEWER_WAIT_MS : MISSING_WAIT_MS;
}

// 5か所の調べ先に REQ を送り、有効な関係リストを作者ごとに集める（最大 CHUNK 人ずつ）。
// 取れなかった人は Map に入らない。呼び出し側は FALLBACK_RELAY を使う
export async function fetchRelayListsFor(
  pubkeys,
  { relays = INDEXER_RELAYS, careful = false, timeoutMs = DEFAULT_TIMEOUT_MS, WebSocketImpl = globalThis.WebSocket } = {},
) {
  const lists = new Map();
  const authors = [...new Set((pubkeys ?? []).filter(isHex64))];
  for (let i = 0; i < authors.length; i += CHUNK) {
    const chunk = authors.slice(i, i + CHUNK);
    const { events } = await queryRelays(relays, [{ kinds: [RELAY_LIST_KIND], authors: chunk }], {
      timeoutMs,
      maxEvents: MAX_EVENTS_PER_QUERY,
      onAnswer: (found) => waitForOthers(found, chunk, { careful }),
      WebSocketImpl,
    });
    for (const pubkey of chunk) {
      const list = latestRelayList(events, pubkey);
      if (list) lists.set(pubkey, list);
    }
  }
  return lists;
}

// 一人分の関係リストを取る（ご自身の分など）。見つからない・取れないときは null
export async function fetchRelayList(pubkey, options = {}) {
  const lists = await fetchRelayListsFor([pubkey], options);
  return lists.get(pubkey) ?? null;
}

// ご自身のリレー。一覧が取れたら、その読みと書き。取れなければ、読みも書きも FALLBACK_RELAY。
// 一覧はあっても片方が空なら、その片方だけ FALLBACK_RELAY にする。
export async function relaysFor(pubkey, options = {}) {
  const list = await fetchRelayList(pubkey, options);
  const fallback = normalizeRelayUrl(FALLBACK_RELAY);
  return {
    source: list ? 'indexer' : 'fallback',
    event: list?.event ?? null,
    read: list?.read.length ? list.read : [fallback],
    write: list?.write.length ? list.write : [fallback],
  };
}

// 調べ先に足した3つは、ご自身の一覧に入っていれば、今までどおり普通のリレーとして使う
const notIndexer = (url) => url && url !== normalizeRelayUrl(INDEXER_RELAY);

// 読みに使うリレー：ご自身の読み込み用リレーと、yabu.me（インデクサーは含めない）
export function readUrlsOf(route) {
  return [...new Set([...(route?.read ?? []), FALLBACK_RELAY].map(normalizeRelayUrl).filter(notIndexer))];
}

// 書き込みに使うリレー：ご自身の書き込み用リレーと、yabu.me（インデクサーには送らない。オーナーの決定、2026-12-19）
export function writeUrlsOf(route) {
  return [...new Set([...(route?.write ?? []), FALLBACK_RELAY].map(normalizeRelayUrl).filter(notIndexer))];
}
