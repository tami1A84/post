// 投稿とその周りを、この端末に保存する（ローカルファースト。ガイド：platform.safari）。
// 保存先は IndexedDB。鍵（公開鍵）ごとに一つの記録にする。ほかの鍵の記録は読まない。
// 保存するのは、受け取ったときに形・id・署名を確かめたイベントと、端末だけの記録（既読・下書き・VIP・箱の並び）。
// 読むときは形と id だけを確かめる（署名は保存する前に確かめてある。読むたびに確かめると表示が遅れる）。
// 保存したものは、画面を先に出すためだけに使う。書き込みの元にはしない（書く前に、リレーから読み直す）。
// ログアウトで、その鍵の記録を消す。
import { isHex64, isWellFormed } from './events.js';
import { withoutAddressed } from './places.js';

const DB_NAME = 'post-cache';
const STORE = 'accounts';
const VERSION = 1;
// 一つの記録の文字数の上限。超えたら、一覧の後ろを減らす（writeCache）
export const MAX_CHARS = 2_000_000;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// IndexedDB の保存先（読み・書き・消すだけ）。開けなければ、読み書きは失敗する（呼び出し側が、保存なしで続ける）
export function indexedStore() {
  let opening = null;
  const database = () => {
    opening ??= openDatabase().catch((error) => {
      opening = null; // 次の呼び出しで開き直す
      throw error;
    });
    return opening;
  };
  const run = async (mode, action) => {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    }).catch((error) => {
      opening = null; // Safari は、裏に回ったあとなどに接続が切れることがある。次の呼び出しで開き直す
      throw error;
    });
  };
  return {
    get: (key) => run('readonly', (store) => store.get(key)),
    put: (key, value) => run('readwrite', (store) => store.put(value, key)),
    remove: (key) => run('readwrite', (store) => store.delete(key)),
  };
}

let shared; // 一つだけ作る。IndexedDB が無い環境では null（保存しない）
export function defaultStore() {
  if (shared === undefined) shared = typeof indexedDB === 'undefined' ? null : indexedStore();
  return shared;
}

const wellFormed = (list) => (Array.isArray(list) ? list.filter(isWellFormed) : []);

// 記録の形：{ own, notes, reactions, profiles, relayLists, emojiSets, places, local }。local は画面の状態として読む側（store.js）が確かめる。
// emojiSets と places（どこまで読んだか。places.js）は、版を上げなくてよい（古い記録には無いので、空として読む）
const serialize = (pubkey, record) => JSON.stringify({ v: VERSION, pubkey, ...record });

// 保存したものを読む。記録がない・壊れている・版が違う・鍵が違うときは null（リレーから読む）。
// 読むのに失敗したときは例外にする。記録は残っているかもしれないので、呼ぶ側は、読めるまで上書きしない
export async function readCache(pubkey, store = defaultStore()) {
  if (!isHex64(pubkey) || !store) return null;
  let raw;
  try {
    raw = await store.get(pubkey);
  } catch (error) {
    // 中身のファイルが失われていて、もう読めない記録（IDBRequest.error）。読み直しても戻らないので、新しく保存してよい
    if (error?.name === 'NotReadableError') return null;
    throw error;
  }
  try {
    if (typeof raw !== 'string') return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || data.v !== VERSION || data.pubkey !== pubkey) return null;
    return {
      own: wellFormed(data.own),
      notes: wellFormed(data.notes),
      reactions: wellFormed(data.reactions),
      profiles: wellFormed(data.profiles),
      relayLists: wellFormed(data.relayLists),
      emojiSets: wellFormed(data.emojiSets),
      places: data.places,
      local: data.local && typeof data.local === 'object' ? data.local : {},
    };
  } catch {
    return null;
  }
}

// 保存する。大きすぎるときは、一覧の後ろから減らす（先に残すものを前に並べるのは、渡す側。store.js の toRecord）。
// 投稿と絵文字のセットは、開いてすぐに使うので、なるべく残す：リアクション・名前・関係リストのうち、文字数の多いものから半分にし、
// 投稿か絵文字のセットが、その三つの合計より大きくなったら、そちらを減らす。
// 投稿を減らしたら、places（どこまで読んだか）は残さない（減らした分を、次に開いたときに読み直すため）。リアクションを減らしたら、あなた宛ての分だけを外す。
// 保存できたら true
export async function writeCache(pubkey, record, store = defaultStore()) {
  if (!isHex64(pubkey) || !store) return false;
  const lists = {
    notes: [...record.notes],
    reactions: [...record.reactions],
    profiles: [...record.profiles],
    relayLists: [...record.relayLists],
    emojiSets: [...(record.emojiSets ?? [])],
  };
  const sizeOf = (list) => (list.length ? JSON.stringify(list).length : 0);
  let places = record.places;
  let text = serialize(pubkey, { ...record, ...lists, places });
  while (text.length > MAX_CHARS) {
    const sizes = Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, sizeOf(list)]));
    const bigger = (a, b) => (sizes[a] >= sizes[b] ? a : b);
    const kept = bigger('notes', 'emojiSets');
    const key = sizes[kept] > sizes.reactions + sizes.profiles + sizes.relayLists ? kept : ['reactions', 'profiles', 'relayLists'].reduce(bigger);
    if (lists[key].length === 0) return false;
    lists[key] = lists[key].slice(0, Math.floor(lists[key].length / 2));
    if (key === 'notes') places = undefined;
    if (key === 'reactions') places = withoutAddressed(places);
    text = serialize(pubkey, { ...record, ...lists, places });
  }
  try {
    await store.put(pubkey, text);
    return true;
  } catch {
    return false;
  }
}

// その鍵の記録だけを消す（ログアウト）。ほかの鍵の記録には触れない
export async function forgetCache(pubkey, store = defaultStore()) {
  if (!isHex64(pubkey) || !store) return;
  try {
    await store.remove(pubkey);
  } catch {
    // 消せなくても、読むときは鍵が合うものだけを使う
  }
}
