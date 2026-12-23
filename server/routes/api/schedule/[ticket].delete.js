// 予約を取り消す：DELETE /api/schedule/<札>。札を知っている人（予約した端末）だけが取り消せる。
// 送る時刻の直前から、やり直しが終わるまでは受けない。
// 取り消せたと答えたものは、そのあとには出ない。
import { defineHandler } from 'nitro';
import { GIVE_UP_SECONDS, LOCK_SECONDS, ticketTime } from '../../../../app/schedule-rules.js';
import { isOwnOrigin, reply } from '../../../lib/schedule-request.js';
import { findRun } from '../../../lib/reservation.js';

export default defineHandler(async ({ req, context }) => {
  if (!isOwnOrigin(req)) return reply(403, { ok: false, reason: 'origin' });
  const { ticket } = context.params;
  const at = ticketTime(ticket);
  const run = at === null ? null : await findRun(ticket);
  if (!run) return reply(404, { ok: false, reason: 'gone' });
  const now = Date.now() / 1000;
  if (now >= at - LOCK_SECONDS && now < at + GIVE_UP_SECONDS) return reply(409, { ok: false, reason: 'locked' });
  await run.cancel();
  return reply(200, { ok: true });
});
