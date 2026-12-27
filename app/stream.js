// 受信の同期のための読み。届いた分から渡す（relay.js の queryRelays は、全部のリレーが終わるまで渡さない）。
// 送るのは REQ と CLOSE だけ。確かめ方は relay.js と同じで、形・id・署名と、頼んだ条件に合うものだけを使う。
// relay.js は連絡先と共通の部品なので変えず、ポストの同期だけが使うものをここに置く。
import { isHex64, isNewer, isValidEvent } from './events.js';
import { matchesFilter, normalizeRelayUrl } from './relay.js';
import { INDEXER_RELAY, RELAY_LIST_KIND, parseRelayTags } from './relay-list.js';

const MAX_RELAYS = 20;
const TIMEOUT_MS = 8000;
const MAX_EVENTS = 500;
const FLUSH_MS = 120; // 届いたものを、この間隔でまとめて渡す

const LIST_CHUNK = 150;
const LIST_LANES = 3; // 関係リストの問い合わせを、同時に進める数
const LIST_TIMEOUT_MS = 6000;

// 複数のリレーに同じ REQ を送る。戻り値は queryRelays と同じ { events, reached }（全部のリレーが終わるか、時間切れのとき）。
// onEvents には、それを待たずに、確かめ済みのイベントを届いた分から渡す（同じイベントは一度だけ）。
// known は、確かめ済みのイベント（id → イベント）。id は中身から決まるので、同じ id が届いたら手元のものを使い、
// 署名を確かめ直さない（1件に数ミリ秒かかり、毎回何千件も届くため）。新しく確かめたものは、known に足す。
// 断られたら（CLOSED）、時間切れまで待たずに、そのリレーを終える。signal で途中でやめられる
export function streamRelays(
  relays,
  filters,
  { onEvents = () => {}, known = new Map(), timeoutMs = TIMEOUT_MS, maxEvents = MAX_EVENTS, signal = null, WebSocketImpl = globalThis.WebSocket } = {},
) {
  const urls = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_RELAYS);
  if (urls.length === 0 || !Array.isArray(filters) || filters.length === 0 || signal?.aborted) {
    return Promise.resolve({ events: [], reached: 0 });
  }
  return new Promise((resolve) => {
    const subId = `read-${Math.random().toString(36).slice(2, 10)}`;
    const events = new Map();
    const counts = filters.map(() => 0); // 条件ごとに数えた件数（上限まで）
    const closers = [];
    let fresh = [];
    let flushTimer = null;
    let reached = 0;
    let waiting = urls.length;
    let finished = false;

    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = null;
      if (fresh.length === 0) return;
      const batch = fresh;
      fresh = [];
      onEvents(batch);
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      for (const close of closers) close();
      flush();
      resolve({ events: [...events.values()], reached });
    };
    const timer = setTimeout(finish, timeoutMs);
    signal?.addEventListener('abort', finish);

    const receive = (raw) => {
      if (!counts.some((count) => count < maxEvents) || !isHex64(raw?.id) || events.has(raw.id)) return;
      const held = known.get(raw.id);
      if (!held && !isValidEvent(raw)) return;
      const event = held ?? raw;
      known.set(event.id, event);
      const index = filters.findIndex((filter, i) => counts[i] < maxEvents && matchesFilter(filter, event));
      if (index < 0) return;
      counts[index] += 1;
      events.set(event.id, event);
      fresh.push(event);
      flushTimer ??= setTimeout(flush, FLUSH_MS);
    };

    const open = (url) => {
      let done = false;
      let socket = null;
      // 終わったリレーは、ほかを待たずに閉じる。開いている接続にだけ CLOSE を送る
      const close = () => {
        done = true;
        try {
          if (socket?.readyState === 1) socket.send(JSON.stringify(['CLOSE', subId]));
          socket?.close();
        } catch {
          // 閉じられなくても、結果は変わらない
        }
      };
      const settle = () => {
        if (done) return;
        close();
        waiting -= 1;
        if (waiting === 0) finish();
      };
      closers.push(() => {
        if (!done) close();
      });
      try {
        socket = new WebSocketImpl(url);
      } catch {
        settle();
        return;
      }
      socket.onopen = () => {
        if (!done) socket.send(JSON.stringify(['REQ', subId, ...filters]));
      };
      socket.onmessage = (message) => {
        if (done) return;
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (!Array.isArray(data) || data[1] !== subId) return;
        if (data[0] === 'EVENT') receive(data[2]);
        else if (data[0] === 'EOSE') {
          reached += 1;
          flush();
          settle();
        } else if (data[0] === 'CLOSED') settle();
      };
      socket.onerror = settle;
      socket.onclose = settle;
    };
    for (const url of urls) open(url);
  });
}

// 関係リスト（kind:10002）を、作者ごとにインデクサーから集める。形は relay-list.js の fetchRelayListsFor と同じ。
// 手元にある一覧（known）は署名を確かめ直さず、まとまりを並べて問い合わせる
export async function streamRelayLists(pubkeys, options = {}) {
  const lists = new Map();
  const authors = [...new Set((pubkeys ?? []).filter(isHex64))];
  const chunks = [];
  for (let i = 0; i < authors.length; i += LIST_CHUNK) chunks.push(authors.slice(i, i + LIST_CHUNK));
  const lane = async () => {
    for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
      const { events } = await streamRelays([INDEXER_RELAY], [{ kinds: [RELAY_LIST_KIND], authors: chunk }], { timeoutMs: LIST_TIMEOUT_MS, maxEvents: 5000, ...options });
      for (const event of events) {
        const current = lists.get(event.pubkey);
        if (current && !isNewer(event, current.event)) continue;
        lists.set(event.pubkey, { createdAt: event.created_at, event, ...parseRelayTags(event.tags) });
      }
    }
  };
  await Promise.all(Array.from({ length: LIST_LANES }, lane));
  return lists;
}
