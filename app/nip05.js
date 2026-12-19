// 確認済みアドレス（NIP-05）。読む画面にだけ出す（foundation.identity）。
// アドレスのドメインの https://<ドメイン>/.well-known/nostr.json を読み、同じ公開鍵が名前に結ばれているかを見る。
// 確認できるまでは出さない。結果は、この画面を開いている間だけ覚える。
import { isHex64 } from './events.js';

const TIMEOUT_MS = 5000;
const MAX_RESULTS = 500;
const results = new Map(); // 「公開鍵|名前@ドメイン」→ true・false
const running = new Set();

// name@domain の形だけを通す（名前は小文字に直す）。それ以外は null
export function parseAddress(value) {
  if (typeof value !== 'string' || value.length > 254) return null;
  const match = /^([a-z0-9._-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(value.trim());
  if (!match) return null;
  return { name: match[1].toLowerCase(), domain: match[2].toLowerCase() };
}

// 一度だけ確かめる（テストでは fetcher を差し替える）。ネットワークの失敗は、確認できなかったものとして false
export async function fetchNip05(pubkey, address, fetcher = fetch) {
  const parsed = parseAddress(address);
  if (!parsed || !isHex64(pubkey)) return false;
  const url = `https://${parsed.domain}/.well-known/nostr.json?name=${encodeURIComponent(parsed.name)}`;
  try {
    const response = await fetcher(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const data = await response.json();
    const listed = data?.names?.[parsed.name];
    return typeof listed === 'string' && listed.toLowerCase() === pubkey.toLowerCase();
  } catch {
    return false;
  }
}

// 画面から呼ぶ。確認ができていれば true・false を返す。まだなら、裏で確かめて、終わったら onDone を呼ぶ（false を返す）
export function checkNip05(pubkey, address, onDone) {
  const parsed = parseAddress(address);
  if (!parsed) return false;
  const key = `${pubkey}|${parsed.name}@${parsed.domain}`;
  if (results.has(key)) return results.get(key);
  if (!running.has(key)) {
    running.add(key);
    void fetchNip05(pubkey, address).then((ok) => {
      running.delete(key);
      if (results.size >= MAX_RESULTS) results.delete(results.keys().next().value);
      results.set(key, ok);
      onDone?.(ok);
    });
  }
  return false;
}

// テストのため：覚えた結果を消す
export function forgetNip05() {
  results.clear();
  running.clear();
}
