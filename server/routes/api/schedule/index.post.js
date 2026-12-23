// 予約を預かる：POST /api/schedule { ticket, event, relays }。札（ticket）が同じものは、一度しか預からない。
import { defineHandler } from 'nitro';
import { start } from 'workflow/api';
import { HookConflictError } from 'workflow/errors';
import { isOwnOrigin, parseSchedule, reply } from '../../../lib/schedule-request.js';
import { sendLater } from '../../../../workflows/send-later.js';

export default defineHandler(async ({ req }) => {
  if (!isOwnOrigin(req)) return reply(403, { ok: false, reason: 'origin' });
  const request = parseSchedule(await req.text(), Math.floor(Date.now() / 1000));
  if (!request.ok) return reply(400, { ok: false, reason: request.reason });
  try {
    // experimental_retention: 0 … 送り終わった・取り消した投稿の中身を、すぐに消す
    await start(sendLater, [{ event: request.event, relays: request.relays }], { hook: { token: request.ticket }, experimental_retention: 0 });
  } catch (error) {
    if (!HookConflictError.is(error)) throw error;
  }
  return reply(200, { ok: true });
});
