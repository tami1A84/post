// 予約投稿：札と時刻のきまり、窓口とのやりとり（端末側）、預かる前の確かめ（サーバー側）、端末の記録。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCK_SECONDS, MAX_LEAD_SECONDS, MIN_LEAD_SECONDS, canScheduleAt, newTicket, ticketTime } from '../../app/schedule-rules.js';
import { cancelReservation, isReserved, reserve } from '../../app/schedule.js';
import { MAX_BODY_CHARS, isOwnOrigin, isPublicRelay, parseSchedule } from '../../server/lib/schedule-request.js';
import { limiter } from '../../server/lib/rate.js';
import { fromLocalInput, scheduleLabel, toLocalInput } from '../../app/format.js';
import { DEFAULT_BOXES, sanitizeLocal } from '../../app/store.js';
import { boxRows, scheduledCount } from '../../app/model.js';
import { signOnly } from '../../app/write.js';
import { ALICE, BOB, signed } from './helpers.mjs';

const NOW = 1_800_000_000;
const AT = NOW + 3600;
const RELAY = 'wss://relay.example/';
const request = (over = {}) => ({ ticket: newTicket(AT), event: signed(ALICE, { content: '予約', created_at: AT }), relays: [RELAY], ...over });
const parse = (body) => parseSchedule(JSON.stringify(body), NOW);

test('札は、送る時刻を持ち、毎回違う。形の違うものは読まない', () => {
  const ticket = newTicket(AT);
  assert.equal(ticketTime(ticket), AT);
  assert.notEqual(ticket, newTicket(AT));
  for (const bad of [null, '', `${AT}`, `${AT}-xyz`, `${ticket}0`, `../${ticket}`]) assert.equal(ticketTime(bad), null);
});

test('予約できる時刻は、2分後から30日後まで', () => {
  assert.equal(canScheduleAt(NOW + MIN_LEAD_SECONDS, NOW), true);
  assert.equal(canScheduleAt(NOW + MIN_LEAD_SECONDS - 1, NOW), false);
  assert.equal(canScheduleAt(NOW + MAX_LEAD_SECONDS, NOW), true);
  assert.equal(canScheduleAt(NOW + MAX_LEAD_SECONDS + 1, NOW), false);
  assert.equal(canScheduleAt(null, NOW), false);
  assert.ok(LOCK_SECONDS < MIN_LEAD_SECONDS);
});

test('預かるのは、署名が正しい投稿（kind:1）で、時刻が札と同じものだけ', () => {
  const good = parse(request());
  assert.equal(good.ok, true);
  assert.deepEqual(good.relays, [RELAY]);
  assert.deepEqual(Object.keys(good.event).sort(), ['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags']);

  const event = signed(ALICE, { content: '予約', created_at: AT });
  assert.equal(parse(request({ event: { ...event, content: '書き換えた' } })).reason, 'bad-event');
  assert.equal(parse(request({ event: { ...event, pubkey: BOB.pubkey } })).reason, 'bad-event');
  assert.equal(parse(request({ event: signed(ALICE, { created_at: AT + 1 }) })).reason, 'bad-event', '札と違う時刻');
  assert.equal(parse(request({ event: signed(ALICE, { kind: 5, created_at: AT }) })).reason, 'bad-event', '投稿ではないもの');
  assert.equal(parse(request({ ticket: 'x' })).reason, 'bad-ticket');
  assert.equal(parseSchedule('{', NOW).reason, 'bad-json');
  assert.equal(parseSchedule('null', NOW).reason, 'bad-ticket');
  assert.equal(parseSchedule('x'.repeat(MAX_BODY_CHARS + 1), NOW).reason, 'too-large');
});

test('過ぎた時刻と、遠すぎる時刻は預からない', () => {
  for (const at of [NOW - 10, NOW + 5, NOW + MAX_LEAD_SECONDS + 3600]) {
    assert.equal(parse(request({ ticket: newTicket(at), event: signed(ALICE, { created_at: at }) })).reason, 'bad-time');
  }
});

test('送り先は、外のリレーの wss:// だけ。同じものは一つにし、20件まで', () => {
  for (const url of ['wss://localhost/', 'wss://localhost./', 'wss://printer.local./', 'wss://127.0.0.1/', 'wss://[::1]/', 'wss://2130706433/', 'wss://metadata.google.internal/', 'wss://printer.local/']) assert.equal(isPublicRelay(url), false, url);
  assert.equal(parse(request({ relays: ['ws://relay.example', 'https://relay.example', 'wss://10.0.0.1', null] })).reason, 'no-relay');
  assert.deepEqual(parse(request({ relays: [RELAY, 'wss://relay.example', 'wss://localhost'] })).relays, [RELAY]);
  assert.equal(parse(request({ relays: Array.from({ length: 30 }, (_, i) => `wss://r${i}.example`) })).relays.length, 20);
});

test('同じところからの頼みは、決めた数まで。時間がたてば、また受ける。ほかの人の分とは分けて数える', () => {
  const allow = limiter({ max: 2, windowMs: 1000, maxKeys: 2 });
  assert.deepEqual([allow('a', 0), allow('a', 1), allow('a', 2)], [true, true, false]);
  assert.equal(allow('b', 2), true);
  assert.equal(allow('a', 1000), true);
  assert.equal(allow('c', 1000), true, '覚える数がいっぱいでも、受けられる');
});

test('ほかのサイトの画面からの呼び出しは断る', () => {
  const from = (headers) => isOwnOrigin(new Request('https://post.atwig.xyz/api/schedule', { headers }));
  assert.equal(from({ origin: 'https://post.atwig.xyz', host: 'post.atwig.xyz' }), true);
  assert.equal(from({ origin: 'https://evil.example', host: 'post.atwig.xyz' }), false);
  assert.equal(from({ origin: 'null', host: 'post.atwig.xyz' }), false);
  assert.equal(from({ host: 'post.atwig.xyz' }), true);
});

const answering = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const offline = async () => {
  throw new TypeError('network');
};

test('窓口の答え：できた・断られた・分からない、を分ける（電波とサーバーの失敗は「分からない」）', async () => {
  const body = request();
  assert.deepEqual(await reserve(body, answering(200, { ok: true })), { ok: true });
  assert.deepEqual(await reserve(body, answering(400, { ok: false, reason: 'bad-time' })), { ok: false });
  for (const unclear of [answering(500, 'error'), answering(200, '<!doctype html>'), offline]) assert.equal((await reserve(body, unclear)).unknown, true);

  assert.deepEqual(await cancelReservation(body.ticket, answering(200, { ok: true })), { ok: true });
  assert.equal((await cancelReservation(body.ticket, answering(404, { ok: false }))).reason, 'gone');
  assert.equal((await cancelReservation(body.ticket, answering(409, { ok: false }))).reason, 'locked');
  assert.equal((await cancelReservation(body.ticket, answering(404, 'not found'))).unknown, true, '窓口がないときの 404 は、取り消せたことにしない');
  assert.equal((await cancelReservation(body.ticket, offline)).unknown, true);

  assert.equal(await isReserved(body.ticket, answering(200, { ok: true })), true);
  assert.equal(await isReserved(body.ticket, answering(404, { ok: false })), false);
  assert.equal(await isReserved(body.ticket, answering(404, 'not found')), null);
  assert.equal(await isReserved(body.ticket, offline), null);
});

test('窓口に送るのは、札・署名済みの投稿・送り先だけ', async () => {
  const body = request();
  let sent;
  await reserve({ ...body, secret: 'x' }, async (url, init) => {
    sent = { url, ...init };
    return new Response('{"ok":true}');
  });
  assert.equal(sent.url, '/api/schedule');
  assert.deepEqual(Object.keys(JSON.parse(sent.body)).sort(), ['event', 'relays', 'ticket']);
});

test('署名だけをする：送らず、作った形と違う署名は使わない', async () => {
  const template = { kind: 1, created_at: AT, tags: [], content: '予約' };
  const publish = () => assert.fail('送ってはいけない');
  const good = await signOnly({ template, author: ALICE.pubkey }, { publish, sign: async (value) => signed(ALICE, value) });
  assert.equal(good.event.created_at, AT);
  const other = await signOnly({ template, author: ALICE.pubkey }, { publish, sign: async (value) => signed(ALICE, { ...value, created_at: NOW }) });
  assert.deepEqual(other, { ok: false, reason: 'bad-signature' });
  const closed = await signOnly({ template, author: ALICE.pubkey }, { publish, sign: async () => Promise.reject(new DOMException('', 'NotAllowedError')) });
  assert.deepEqual(closed, { ok: false, reason: 'sign-cancelled' });
});

const saved = (at, over = {}) => ({ ticket: newTicket(at), event: signed(ALICE, { content: '予約', created_at: at }), urls: [RELAY], draft: { text: '予約' }, state: 'ok', ...over });

test('端末の記録：予約は、札と投稿の時刻が合うものだけ。知らない状態は、確かめ直す（unsure）', () => {
  const good = saved(AT);
  const local = sanitizeLocal({ scheduled: [good, { ...good, state: 'zzz' }, { ...good, ticket: newTicket(AT + 1) }, { ...good, event: { ...good.event, content: 'x' } }, { ...good, draft: null }, null] });
  assert.deepEqual(local.scheduled.map((item) => item.state), ['ok', 'unsure']);
  assert.deepEqual(sanitizeLocal({}).scheduled, []);
});

test('「予約」の箱は、前からの並びでは下書きの次に入る。並びと表示の設定は残す', () => {
  const before = ['inbox', 'vip', 'bookmarks', 'drafts', 'sent', 'mutes'].map((id) => ({ id, visible: id !== 'sent' }));
  const { boxes } = sanitizeLocal({ boxes: before });
  assert.deepEqual(boxes.map((box) => box.id), ['inbox', 'vip', 'bookmarks', 'drafts', 'scheduled', 'sent', 'mutes']);
  assert.equal(boxes.find((box) => box.id === 'sent').visible, false);
  assert.deepEqual(sanitizeLocal({}).boxes.map((box) => box.id), [...DEFAULT_BOXES]);
});

test('予約の一覧は、送る時刻の早い順', () => {
  const state = { me: { pubkey: ALICE.pubkey }, follows: new Set(), local: { ...sanitizeLocal({}), scheduled: [saved(AT + 60), saved(AT)] } };
  assert.deepEqual(boxRows(state, 'scheduled').map((row) => row.at), [AT, AT + 60]);
  assert.equal(scheduledCount(state), 2);
});

test('日時の欄の値と秒を行き来でき、予約の時刻は「今日」「明日」「年月日」で出す', () => {
  const base = new Date(2026, 11, 23, 18, 0).getTime();
  const at = (day, hour) => new Date(2026, 11, day, hour, 5).getTime() / 1000;
  assert.equal(toLocalInput(at(24, 9)), '2026-12-24T09:05');
  assert.equal(fromLocalInput('2026-12-24T09:05'), at(24, 9));
  for (const bad of ['', null, '2026-12-24', 'x']) assert.equal(fromLocalInput(bad), null);
  assert.equal(scheduleLabel(at(23, 21), base), '今日 21:05');
  assert.equal(scheduleLabel(at(24, 9), base), '明日 09:05');
  assert.equal(scheduleLabel(at(30, 9), base), '2026/12/30 09:05');
});
