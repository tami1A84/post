// 予約投稿のきまり。画面（app/）と、時刻に送る側（server/、workflows/）の両方が、同じものを使う（flow.publish）。
// 予約の札（ticket）は「送る時刻-ランダムな32桁」。端末で作り、取り消しと、予約があるかの確認に使う。
// 札を知っているのは、予約した端末だけ（投稿にもリレーにも入れない）。

export const MIN_LEAD_SECONDS = 2 * 60; // これより近い時刻は、予約せずに送ってもらう
export const MAX_LEAD_SECONDS = 30 * 86400; // Vercel が古い配置を消す30日より先は、預からない
export const LOCK_SECONDS = 10; // 送る時刻の直前は、取り消しを受けない（取り消したのに出る、をなくす）
export const GIVE_UP_SECONDS = 30 * 60; // 送る側のやり直しが終わる長さ。これを過ぎて出ていなければ、送れなかったとみなす

const TICKET = /^(\d{10})-([0-9a-f]{32})$/;

export function newTicket(at, random = globalThis.crypto) {
  const bytes = random.getRandomValues(new Uint8Array(16));
  return `${at}-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

// 札から、送る時刻（秒）を読む。形が違えば null
export function ticketTime(ticket) {
  const match = TICKET.exec(String(ticket ?? ''));
  return match ? Number(match[1]) : null;
}

// 予約できる時刻か：2分より先で、30日より前
export function canScheduleAt(at, now) {
  return Number.isSafeInteger(at) && at >= now + MIN_LEAD_SECONDS && at <= now + MAX_LEAD_SECONDS;
}
