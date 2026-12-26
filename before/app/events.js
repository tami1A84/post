// Nostr のイベントを確かめる（NIP-01）。リレーから届いたものは、形・id・署名を見てから使う。
import { bytesToHex, hexToBytes, schnorr, sha256 } from './vendor/nostr.js';

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
const encoder = new TextEncoder();

export function isHex64(value) {
  return typeof value === 'string' && HEX64.test(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

// NIP-01 の id：[0, 作者, 時刻, 種類, タグ, 内容] を JSON にして SHA-256
export function eventId(event) {
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  return bytesToHex(sha256(encoder.encode(serialized)));
}

// 形が正しく、id が合うものだけ true（署名は見ない）。端末に保存したものを読むときに使う。
// 署名は、受け取ったときに isValidEvent で確かめてある（読むたびに確かめると、表示が遅れる）
export function isWellFormed(event) {
  if (!event || typeof event !== 'object') return false;
  if (!isHex64(event.pubkey) || !isHex64(event.id)) return false;
  if (typeof event.sig !== 'string' || !HEX128.test(event.sig)) return false;
  if (!Number.isSafeInteger(event.kind) || event.kind < 0 || event.kind > 65535) return false;
  if (!Number.isSafeInteger(event.created_at) || event.created_at < 0) return false;
  if (!Array.isArray(event.tags) || !event.tags.every(isStringArray)) return false;
  if (typeof event.content !== 'string') return false;
  return eventId(event) === event.id;
}

// 形が正しく、id と署名が合うものだけ true
export function isValidEvent(event) {
  if (!isWellFormed(event)) return false;
  try {
    return schnorr.verify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey));
  } catch {
    return false;
  }
}

// 時刻が新しいもの。同じ時刻なら id の辞書順で小さい方（NIP-01）
export function isNewer(a, b) {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id < b.id;
}

// 一覧の中で最新の1件（空なら null）
export function newest(events) {
  let best = null;
  for (const event of events) {
    if (best === null || isNewer(event, best)) best = event;
  }
  return best;
}

// キーごとに最新の1件を残す（置き換えられるイベントの扱い）
export function latestBy(events, keyOf) {
  const latest = new Map();
  for (const event of events) {
    const key = keyOf(event);
    const current = latest.get(key);
    if (!current || isNewer(event, current)) latest.set(key, event);
  }
  return latest;
}

// 指定した種類のタグの値（順番どおり）
export function tagValues(event, name) {
  return event.tags.filter((tag) => tag[0] === name && typeof tag[1] === 'string').map((tag) => tag[1]);
}

// NIP-25：リアクションの対象は最後の e タグ
export function lastTagValue(event, name) {
  const values = tagValues(event, name);
  return values.length ? values[values.length - 1] : null;
}

// NIP-30 のカスタム絵文字の名前（:名前: の中身）。英数字と _ と -。
// - は NIP-30 の文には無いが、広く使われていて、@twig の絵文字アプリ（tami1A84/emoji）も名前に使える
export const SHORTCODE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

// 置き換えられるイベントの住所（a タグと同じ形：種類:公開鍵:d）。d タグが無ければ空の d
export function addressOf(event) {
  return `${event.kind}:${event.pubkey}:${tagValues(event, 'd')[0] ?? ''}`;
}

// a タグの値（種類:公開鍵:d）を読む。形が違えば null
const ADDRESS = /^(\d{1,5}):([0-9a-f]{64}):(.*)$/;
export function parseAddress(value) {
  const match = ADDRESS.exec(String(value ?? ''));
  return match ? { kind: Number(match[1]), pubkey: match[2], d: match[3] } : null;
}
