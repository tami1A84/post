// リレーに EVENT を送り、返事（OK）を集める。送るのは、この関数だけ（読み込みは relay.js の REQ と CLOSE だけ）。
// 送るのは、形・id・署名を確かめた、署名済みのイベントだけ。
import { isValidEvent } from './events.js';
import { normalizeRelayUrl } from './relay.js';

const MAX_RELAYS = 20;
const DEFAULT_TIMEOUT_MS = 8000;
const MESSAGE_MAX = 200;

// 戻り値は { accepted, rejected }。accepted は OK の true を返したリレー。
// rejected は、拒否（理由つき）・接続失敗・返事なし。1つ以上が accepted なら成功（flow.publish）。
export function publishEvent(event, relays, { WebSocketImpl = globalThis.WebSocket, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!isValidEvent(event)) return Promise.resolve({ accepted: [], rejected: [{ url: '', message: 'invalid-event' }] });
  const urls = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_RELAYS);
  if (urls.length === 0) return Promise.resolve({ accepted: [], rejected: [{ url: '', message: 'no-relay' }] });

  return new Promise((resolve) => {
    const outcome = new Map(); // リレーの url → { ok, message }。最初の結果だけを残す
    const sockets = [];
    let finished = false;
    let timer = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          // 閉じられなくても結果は変わらない
        }
      }
      const accepted = [];
      const rejected = [];
      for (const url of urls) {
        const result = outcome.get(url) ?? { ok: false, message: 'no-reply' };
        if (result.ok) accepted.push(url);
        else rejected.push({ url, message: result.message });
      }
      resolve({ accepted, rejected });
    };

    const settle = (url, result) => {
      if (outcome.has(url)) return;
      outcome.set(url, result);
      if (outcome.size === urls.length) finish();
    };

    timer = setTimeout(finish, timeoutMs);
    for (const url of urls) {
      let socket;
      try {
        socket = new WebSocketImpl(url);
      } catch {
        settle(url, { ok: false, message: 'connect-failed' });
        continue;
      }
      sockets.push(socket);
      socket.onopen = () => {
        try {
          socket.send(JSON.stringify(['EVENT', event]));
        } catch {
          settle(url, { ok: false, message: 'send-failed' });
        }
      };
      socket.onmessage = (message) => {
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        // 別のイベントへの返事は無視する。OK の id は、送ったイベントと同じ
        if (!Array.isArray(data) || data[0] !== 'OK' || data[1] !== event.id) return;
        const text = typeof data[3] === 'string' ? data[3].slice(0, MESSAGE_MAX) : '';
        settle(url, data[2] === true ? { ok: true, message: '' } : { ok: false, message: text || 'rejected' });
      };
      socket.onerror = () => settle(url, { ok: false, message: 'connection-error' });
      socket.onclose = () => settle(url, { ok: false, message: 'connection-closed' });
    }
    if (outcome.size === urls.length) finish();
  });
}
