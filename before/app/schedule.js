// 予約の窓口（/api/schedule）とのやりとり。送るのは、署名済みの投稿と、送り先のリレーだけ（秘密鍵は送らない。flow.publish）。
// 結果は3つに分ける：できた（ok）、断られた（ok: false）、分からない（unknown）。
// 分からないとき（電波が切れた、サーバーの失敗）は、預かられているかもしれないので、呼び出し側は確かめてから扱う。
const ENDPOINT = '/api/schedule';
const TIMEOUT_MS = 15000;

async function call(path, init, fetchImpl) {
  try {
    const response = await fetchImpl(`${ENDPOINT}${path}`, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

const plainFetch = (...args) => globalThis.fetch(...args);

// 預ける。同じ札でもう一度呼んでも、二重には預からない
export async function reserve({ ticket, event, relays }, fetchImpl = plainFetch) {
  const { status, body } = await call('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket, event, relays }) }, fetchImpl);
  if (status === 200 && body?.ok === true) return { ok: true };
  if (status >= 400 && status < 500 && body?.ok === false) return { ok: false };
  return { ok: false, unknown: true };
}

// 取り消す。reason は、もう預かっていない（gone）、まもなく送る（locked）
export async function cancelReservation(ticket, fetchImpl = plainFetch) {
  const { status, body } = await call(`/${ticket}`, { method: 'DELETE' }, fetchImpl);
  if (status === 200 && body?.ok === true) return { ok: true };
  if (status === 404 && body?.ok === false) return { ok: false, reason: 'gone' };
  if (status === 409 && body?.ok === false) return { ok: false, reason: 'locked' };
  return { ok: false, unknown: true };
}

// 預かっているか：true・false・null（分からない）
export async function isReserved(ticket, fetchImpl = plainFetch) {
  const { status, body } = await call(`/${ticket}`, { method: 'GET' }, fetchImpl);
  if (status === 200 && body?.ok === true) return true;
  if (status === 404 && body?.ok === false) return false;
  return null;
}
