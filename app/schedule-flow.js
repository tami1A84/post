// 予約投稿の流れ（flow.publish の「予約」）。↑ を押したときに、送る時刻を created_at にして署名し、署名済みの投稿だけを窓口に預ける（schedule.js）。
// 端末には、取り消しの札・投稿・書きかけを残す（local.scheduled）。時刻を過ぎたら、リレーに出たかを確かめて一覧から外す。
// 預けられたか分からないときは、勝手に預け直さず、確かめてから決める（同じ投稿が二つ出ないように）。
import { getState, touch, update, MAX_SCHEDULED } from './store.js';
import { closeCompose, deps, keepDraft, noteTemplateOf, openCompose, saveNow, saveSoon, unlockNow } from './actions.js';
import { publishEvent } from './publish.js';
import { fetchNotesByIds } from './sync.js';
import { reasonText, signOnly, TEXT as WRITE_TEXT } from './write.js';
import { writeUrlsOf } from './relay-list.js';
import { cancelReservation, isReserved, reserve } from './schedule.js';
import { GIVE_UP_SECONDS, MAX_LEAD_SECONDS, MIN_LEAD_SECONDS, canScheduleAt, newTicket } from './schedule-rules.js';
import { scheduleLabel } from './format.js';

export const TEXT = Object.freeze({
  time: '2分後から30日後までの日時を選んでください',
  offline: 'オフラインのため、予約できませんでした。つながってから、もう一度お試しください',
  busy: '予約しています…',
  failed: '予約できませんでした。少し待ってから、もう一度お試しください',
  full: `予約できるのは${MAX_SCHEDULED}件までです`,
  unsure: '予約できたか確かめられませんでした。「予約」に残してあります',
  returned: '予約できていなかった投稿を、下書きに戻しました',
  locked: 'まもなく送る投稿なので、取り消せません',
  noCancel: '取り消せませんでした。電波を確認して、もう一度お試しください',
});

const now = () => Math.floor(Date.now() / 1000);
const itemOf = (ticket) => getState().local.scheduled.find((item) => item.ticket === ticket) ?? null;

function setScheduled(scheduled) {
  update({ local: { ...getState().local, scheduled } });
  saveSoon();
}
const drop = (ticket) => setScheduled(getState().local.scheduled.filter((item) => item.ticket !== ticket));
const mark = (ticket, state) => setScheduled(getState().local.scheduled.map((item) => (item.ticket === ticket ? { ...item, state } : item)));

// 新規ポストのシートの中の状態（予約しているあいだ、書きかけは開いたまま）。別の書きかけに替わっていたら、触らない
export function patchCompose(token, { busy, message, ...rest }) {
  const { ui } = getState();
  if (ui.compose?.token !== token) return;
  update({ ui: { ...ui, notice: message, compose: { ...ui.compose, ...rest, busy } } });
}

// 予約のシートの中の状態
function patchSheet(ticket, patch) {
  const { ui } = getState();
  if (ui.sheet?.kind === 'scheduled' && ui.sheet.ticket === ticket) update({ ui: { ...ui, sheet: { ...ui.sheet, ...patch } } });
}
function closeSheetOf(ticket) {
  const { ui } = getState();
  if (ui.sheet?.kind === 'scheduled' && ui.sheet.ticket === ticket) update({ ui: { ...ui, sheet: null } });
}

// 最初に入れておく時刻：1時間先を、5分の区切りに揃える
export const defaultTime = () => Math.ceil((now() + 3600) / 300) * 300;
export const timeRange = () => ({ min: now() + MIN_LEAD_SECONDS, max: now() + MAX_LEAD_SECONDS });

// 予約する。できるまでシートは閉じない（できなかったとき、書いたものがそのまま残る）
export async function schedulePost(draft, at) {
  const s = getState();
  const me = s.me?.pubkey;
  const token = s.ui.compose?.token;
  if (!me || !token || s.ui.compose.busy) return;
  const stop = (message) => patchCompose(token, { busy: false, message });
  if (!canScheduleAt(at, now())) return stop(TEXT.time);
  if (navigator.onLine === false) return stop(TEXT.offline);
  if (s.local.scheduled.length >= MAX_SCHEDULED) return stop(TEXT.full);
  const template = noteTemplateOf(draft, at);
  if (!template) return stop(WRITE_TEXT.empty);
  unlockNow();
  patchCompose(token, { busy: true, message: TEXT.busy });

  const signed = await signOnly({ template, author: me }, deps());
  if (getState().me?.pubkey !== me) return undefined;
  if (!signed.ok) return stop(reasonText(signed));

  // 預ける前に、端末に残す（途中でアプリが閉じても、あとで確かめられるように）
  const ticket = newTicket(at);
  const urls = writeUrlsOf(getState().relays);
  const { text, replyTo, quote, mentions, photoUrl } = draft;
  const item = { ticket, event: signed.event, urls, draft: { text, replyTo, quote, mentions, photoUrl }, state: 'unsure' };
  setScheduled([...getState().local.scheduled, item]);
  await saveNow();

  const request = { ticket, event: signed.event, relays: urls };
  let result = await reserve(request);
  // 返事がなかったときは、同じ札で一度だけやり直す（二重には預からない）
  if (result.unknown) result = await reserve(request);
  if (getState().me?.pubkey !== me) return undefined;
  if (!result.ok && !result.unknown) {
    drop(ticket);
    return stop(TEXT.failed);
  }
  if (result.ok) mark(ticket, 'ok');
  if (draft.draftId) update({ local: { ...getState().local, drafts: getState().local.drafts.filter((value) => value.id !== draft.draftId) } });
  if (getState().ui.compose?.token === token) closeCompose();
  update({ ui: { ...getState().ui, notice: result.ok ? `${scheduleLabel(at)}に予約しました` : TEXT.unsure } });
  await saveNow();
  arm();
  return undefined;
}

// 書きかけに戻して、続きを開く。先に下書きに残すので、開いたあとに閉じても消えない
function reopen(item) {
  drop(item.ticket);
  const draftId = keepDraft(item.draft, '');
  openCompose({ ...item.draft, draftId });
}

// 予約を取り消して、編集する。取り消せたと分かるまで、下書きには戻さない（予約の分も出て、二つにならないように）
export async function editScheduled(ticket) {
  const item = itemOf(ticket);
  if (!item) return;
  patchSheet(ticket, { busy: true, message: '' });
  const result = await cancelReservation(ticket);
  if (!itemOf(ticket)) return;
  const stop = (message) => patchSheet(ticket, { busy: false, message });
  if (result.unknown) return stop(TEXT.noCancel);
  if (result.reason === 'locked') return stop(TEXT.locked);
  if (item.event.created_at <= now()) {
    // 時刻を過ぎている。送り終わったあとかもしれないので、リレーに出ていないと分かったときだけ、戻す
    const { found, reached } = await lookFor([item]);
    if (found.length) return closeSheetOf(ticket);
    if (!reached) return stop(TEXT.noCancel);
  }
  if (itemOf(ticket)) reopen(item);
}

// 時刻に送れなかった投稿を、この端末から送る。預けたものと同じ投稿（同じ id）なので、二つにはならない
export async function sendScheduledNow(ticket) {
  const item = itemOf(ticket);
  if (!item) return;
  patchSheet(ticket, { busy: true, message: '' });
  const { accepted } = await publishEvent(item.event, item.urls);
  if (!itemOf(ticket)) return;
  if (accepted.length === 0) return patchSheet(ticket, { busy: false, message: WRITE_TEXT.rejected });
  arrived([item.event]);
  closeSheetOf(ticket);
}

// リレーに出た投稿を、送信済みに入れて、予約から外す
function arrived(events) {
  const ids = new Set(events.map((event) => event.id));
  const s = getState();
  for (const event of events) s.notes.set(event.id, event);
  setScheduled(s.local.scheduled.filter((item) => !ids.has(item.event.id)));
  touch();
}

async function lookFor(items) {
  const urls = [...new Set(items.flatMap((item) => item.urls))];
  const { notes, reached } = await fetchNotesByIds(items.map((item) => item.event.id), { urls });
  const wanted = new Set(items.map((item) => item.event.id));
  const found = notes.filter((event) => wanted.has(event.id));
  if (found.length) arrived(found);
  return { found, reached };
}

// 予約のその後を確かめる（読み直すたびと、時刻の少しあと）。
// 時刻を過ぎたもの：出ていれば外す。やり直しが終わる時間を過ぎても出ていなければ、送れなかったとして残す。
// 預けられたか分からないもの：窓口に聞き、預かっていなければ下書きに戻す
let settling = null;
export function settleScheduled() {
  settling ??= settle().finally(() => {
    settling = null;
    arm();
  });
  return settling;
}

async function settle() {
  const me = getState().me?.pubkey;
  const items = getState().local.scheduled;
  if (!me || items.length === 0) return;
  const due = items.filter((item) => item.event.created_at <= now());
  if (due.length) {
    const { found, reached } = await lookFor(due);
    if (getState().me?.pubkey !== me) return;
    const ids = new Set(found.map((event) => event.id));
    for (const item of due) {
      if (!ids.has(item.event.id) && reached > 0 && item.state !== 'missed' && item.event.created_at + GIVE_UP_SECONDS <= now()) mark(item.ticket, 'missed');
    }
  }
  for (const item of items.filter((value) => value.state === 'unsure' && value.event.created_at > now())) {
    const reserved = await isReserved(item.ticket);
    if (getState().me?.pubkey !== me) return;
    if (reserved === null || itemOf(item.ticket)?.state !== 'unsure') continue;
    if (reserved) mark(item.ticket, 'ok');
    else {
      drop(item.ticket);
      keepDraft(item.draft, TEXT.returned);
    }
  }
}

// 開いているあいだは、次の予約の時刻の少しあとに確かめる（送ったばかりの投稿が、すぐ送信済みに移るように）
let timer = null;
const CHECK_AFTER_MS = 10_000;
const RECHECK_MS = 60_000;
function arm() {
  clearTimeout(timer);
  const waiting = getState().local.scheduled.filter((item) => item.state !== 'missed').map((item) => item.event.created_at);
  if (waiting.length === 0) return;
  const until = Math.min(...waiting) * 1000 + CHECK_AFTER_MS - Date.now();
  timer = setTimeout(() => void settleScheduled(), until > 0 ? Math.min(until, 86_400_000) : RECHECK_MS);
}
