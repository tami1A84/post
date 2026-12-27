// リレーへの問い合わせ。読むための REQ と CLOSE だけを送る。EVENT は送らない（読み込みだけは publish.js と分ける）。
// 届いたイベントは、形・id・署名を確かめ、頼んだ条件（ids・kinds・authors・since・#タグ）に合うものだけを集める。
import { isValidEvent } from './events.js';

const MAX_RELAYS = 20;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_EVENTS = 500;

// wss:// の正しい URL だけを通す。ws・https・認証情報つきは捨てる。
export function normalizeRelayUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 256) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'wss:' || !url.host || url.username || url.password) return null;
  return url.href;
}

// 1つの条件（filter）に合うか。受け取ったものが、頼んだものと違うときは捨てる
export function matchesFilter(filter, event) {
  if (Array.isArray(filter.ids) && !filter.ids.includes(event.id)) return false;
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false;
  if (Array.isArray(filter.authors) && !filter.authors.includes(event.pubkey)) return false;
  if (typeof filter.since === 'number' && event.created_at < filter.since) return false;
  for (const [name, values] of Object.entries(filter)) {
    if (!name.startsWith('#') || !Array.isArray(values)) continue;
    const letter = name.slice(1);
    if (!event.tags.some((tag) => tag[0] === letter && values.includes(tag[1]))) return false;
  }
  return true;
}

// 複数のリレーに同じ REQ を送り、EOSE・切断・時間切れまでに届いた、確かめ済みのイベントを集める。
// 戻り値は { events, reached }。reached は EOSE を返したリレーの数（0 なら、どこにも届かなかった）。
// maxEvents は条件（filter）ひとつごとの上限。条件で一つの上限を分け合うと、投稿で上限を使い切ったあとに届く
// 同じ読みの kind:0（名前と写真）が捨てられ、いつまでも出なくなるため（条件が違えば、別に数える）。
// onAnswer は、リレーの返事（EOSE）が届くたびに、それまでに届いたイベントで呼ぶ。残りのリレーをあと何ミリ秒待つかを返す
// （いちばん早い締め切りで終える）。返さなければ、全部のリレーが終わるか、時間切れまで待つ。
export function queryRelays(
  relays,
  filters,
  { timeoutMs = DEFAULT_TIMEOUT_MS, maxEvents = DEFAULT_MAX_EVENTS, onAnswer = null, WebSocketImpl = globalThis.WebSocket } = {},
) {
  const urls = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_RELAYS);
  if (urls.length === 0 || !Array.isArray(filters) || filters.length === 0) {
    return Promise.resolve({ events: [], reached: 0 });
  }
  return new Promise((resolve) => {
    const subId = `read-${Math.random().toString(36).slice(2, 10)}`;
    const events = new Map();
    const counts = filters.map(() => 0); // 条件ごとに数えた件数（上限まで）
    const sockets = [];
    let reached = 0;
    let waiting = urls.length;
    let finished = false;
    let timer = null;
    let endsAt = Date.now() + timeoutMs;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const socket of sockets) {
        // 開いている接続にだけ CLOSE を送る（閉じた接続に送ると、ブラウザがエラーを出す）
        if (socket.readyState === 1) {
          try {
            socket.send(JSON.stringify(['CLOSE', subId]));
          } catch {
            // 送れなくても、結果は変わらない
          }
        }
        try {
          socket.close();
        } catch {
          // 閉じられなくても結果は変わらない
        }
      }
      resolve({ events: [...events.values()], reached });
    };
    const settle = () => {
      waiting -= 1;
      if (waiting === 0) finish();
    };

    const answered = () => {
      reached += 1;
      const rest = onAnswer?.([...events.values()]);
      if (typeof rest !== 'number' || Date.now() + rest >= endsAt) return;
      endsAt = Date.now() + rest;
      clearTimeout(timer);
      timer = setTimeout(finish, rest);
    };

    timer = setTimeout(finish, timeoutMs);
    for (const url of urls) {
      let socket;
      try {
        socket = new WebSocketImpl(url);
      } catch {
        settle();
        continue;
      }
      sockets.push(socket);
      let done = false;
      const doneHere = () => {
        if (done) return;
        done = true;
        settle();
      };
      socket.onopen = () => socket.send(JSON.stringify(['REQ', subId, ...filters]));
      socket.onmessage = (message) => {
        if (done) return;
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (!Array.isArray(data) || data[1] !== subId) return;
        if (data[0] === 'EOSE') {
          answered();
          doneHere();
        } else if (data[0] === 'EVENT' && counts.some((count) => count < maxEvents)) {
          const event = data[2];
          // 同じイベントは一度だけ数える
          if (isValidEvent(event) && !events.has(event.id)) {
            const index = filters.findIndex((filter, i) => counts[i] < maxEvents && matchesFilter(filter, event));
            if (index >= 0) {
              counts[index] += 1;
              events.set(event.id, event);
            }
          }
        }
      };
      socket.onerror = doneHere;
      socket.onclose = doneHere;
    }
    if (waiting === 0) finish();
  });
}
