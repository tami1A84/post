// 予約の依頼を確かめる。預かるのは、正しく署名された投稿（kind:1）だけ。時刻は、投稿の created_at と札で同じもの。
// だれでも呼べる窓口なので、大きさ・時刻・送り先を、ここで絞る（送り先は、外から見えるリレーの wss:// だけ）。
import { isValidEvent } from '../../app/events.js';
import { normalizeRelayUrl } from '../../app/relay.js';
import { MAX_LEAD_SECONDS, ticketTime } from '../../app/schedule-rules.js';

export const MAX_BODY_CHARS = 100_000;
const MAX_RELAYS = 20;
const SLACK_SECONDS = 60; // 端末とサーバーの時計のずれと、送るまでの時間

const refuse = (reason) => ({ ok: false, reason });

// 外のリレーか。IP アドレス、名前が一つだけのホスト、内側の名前は、送り先にしない
export function isPublicRelay(url) {
  const hostname = new URL(url).hostname.replace(/\.+$/, ''); // 「localhost.」のように、末尾に点を付けた名前も同じに見る
  if (hostname.startsWith('[') || /^[\d.]+$/.test(hostname) || !hostname.includes('.')) return false;
  return !/\.(local|localhost|internal|home|lan|arpa)$/.test(hostname);
}

// 本文（文字）から、預かる内容を取り出す。戻り値は { ok: true, ticket, event, relays } か { ok: false, reason }
export function parseSchedule(text, now) {
  if (typeof text !== 'string' || text.length > MAX_BODY_CHARS) return refuse('too-large');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse('bad-json');
  }
  const { ticket, event, relays } = body ?? {};
  const at = ticketTime(ticket);
  if (at === null) return refuse('bad-ticket');
  if (at < now + SLACK_SECONDS || at > now + MAX_LEAD_SECONDS + SLACK_SECONDS) return refuse('bad-time');
  if (!isValidEvent(event) || event.kind !== 1 || event.created_at !== at) return refuse('bad-event');
  const urls = [...new Set((Array.isArray(relays) ? relays : []).map(normalizeRelayUrl).filter((url) => url && isPublicRelay(url)))].slice(0, MAX_RELAYS);
  if (urls.length === 0) return refuse('no-relay');
  const { id, pubkey, created_at, kind, tags, content, sig } = event;
  return { ok: true, ticket, event: { id, pubkey, created_at, kind, tags, content, sig }, relays: urls };
}

// ほかのサイトの画面からの呼び出しは断る（ブラウザは、POST と DELETE に Origin を付ける）
export function isOwnOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === (request.headers.get('x-forwarded-host') ?? request.headers.get('host'));
  } catch {
    return false;
  }
}

export const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
