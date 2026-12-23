// 予約を預かっているか：GET /api/schedule/<札>。中身は返さない。
import { defineHandler } from 'nitro';
import { ticketTime } from '../../../../app/schedule-rules.js';
import { reply } from '../../../lib/schedule-request.js';
import { findRun } from '../../../lib/reservation.js';

export default defineHandler(async ({ context }) => {
  const { ticket } = context.params;
  const run = ticketTime(ticket) === null ? null : await findRun(ticket);
  return run ? reply(200, { ok: true }) : reply(404, { ok: false, reason: 'gone' });
});
