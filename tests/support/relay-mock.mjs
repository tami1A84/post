// 書き込みのテスト用のリレー。Playwright の routeWebSocket で立てる（ハンドラを stubRelays で割り当てる）。
// 送られた EVENT は、id と署名を確かめてから保存する（置き換えは NIP-01 / NIP-51 のとおり、新しい方が残る）。
// REQ には、保存したものを返して EOSE を送る。accept を false にすると、EVENT を拒否する（OK false）。
import { verifyEvent } from './signing.mjs';

const REPLACEABLE_KINDS = new Set([0, 3, 10002]);

function keyOf(event) {
  if (REPLACEABLE_KINDS.has(event.kind)) return `${event.pubkey}:${event.kind}`;
  if (event.kind >= 30000 && event.kind < 40000) {
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? '';
    return `${event.pubkey}:${event.kind}:${d}`;
  }
  return event.id;
}

function isNewer(event, current) {
  if (event.created_at !== current.created_at) return event.created_at > current.created_at;
  return event.id < current.id;
}

function matches(filter, event) {
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false;
  if (Array.isArray(filter.authors) && !filter.authors.includes(event.pubkey)) return false;
  if (Array.isArray(filter.ids) && !filter.ids.includes(event.id)) return false;
  for (const [name, values] of Object.entries(filter)) {
    if (!name.startsWith('#')) continue;
    if (!event.tags.some((tag) => tag[0] === name.slice(1) && values.includes(tag[1]))) return false;
  }
  return true;
}

export function statefulRelay() {
  const relay = {
    accept: true,
    store: new Map(), // 置き換えの鍵 → イベント
    published: [], // 送られた EVENT（受け付けたものも、拒否したものも）
    messages: [], // 送られた種類（REQ、EVENT、CLOSE）
    silentKinds: new Set(), // この種類の読みには返事をしない（読めなかったときの画面を確かめる）
  };
  relay.handler = (ws) => {
    ws.onMessage((raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      relay.messages.push(message[0]);
      if (message[0] === 'EVENT') {
        const event = message[1];
        relay.published.push(event);
        if (!verifyEvent(event)) {
          ws.send(JSON.stringify(['OK', event?.id ?? '', false, 'invalid: signature']));
          return;
        }
        if (!relay.accept) {
          ws.send(JSON.stringify(['OK', event.id, false, 'blocked: test refusal']));
          return;
        }
        const key = keyOf(event);
        const current = relay.store.get(key);
        if (!current || isNewer(event, current)) relay.store.set(key, event);
        ws.send(JSON.stringify(['OK', event.id, true, '']));
        return;
      }
      if (message[0] === 'REQ') {
        const [, subId, ...filters] = message;
        if (filters.some((filter) => (filter.kinds ?? []).some((kind) => relay.silentKinds.has(kind)))) return;
        for (const event of relay.store.values()) {
          if (filters.some((filter) => matches(filter, event))) ws.send(JSON.stringify(['EVENT', subId, event]));
        }
        ws.send(JSON.stringify(['EOSE', subId]));
      }
    });
  };
  return relay;
}

// 保存されている、置き換えの鍵ごとの最新（種類と d で絞れる）
export function savedEvents(relay, { kind, pubkey } = {}) {
  return [...relay.store.values()].filter(
    (event) => (kind === undefined || event.kind === kind) && (pubkey === undefined || event.pubkey === pubkey),
  );
}

// 接続先（ホスト名）ごとに、代わりのリレーを立てる。決めていない先へは、つながない（reads.spec と同じ）
export async function stubRelays(page, relays) {
  await page.routeWebSocket(/^wss:\/\//, (ws) => ws.close());
  for (const [host, handler] of Object.entries(relays)) {
    await page.routeWebSocket((url) => url.hostname === host, handler);
  }
}

// テストの初期状態を置く（EVENT と同じ、置き換えのきまり。新しい方が残る）
export function storeEvent(relay, event) {
  const key = keyOf(event);
  const current = relay.store.get(key);
  if (!current || isNewer(event, current)) relay.store.set(key, event);
}
