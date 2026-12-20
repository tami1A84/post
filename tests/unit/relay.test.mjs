// 読み（queryRelays）：上限は、条件（filter）ごとに数える。投稿で上限がいっぱいになっても、同じ読みの kind:0（名前と写真）は落とさない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryRelays } from '../../app/relay.js';
import { BOB, CAROL, replyingRelay, signed } from './helpers.mjs';

const TIME = 1_700_000_000;
const RELAY = 'wss://relay.example';

test('投稿で上限がいっぱいになっても、同じ読みで届いた kind:0 は落とさない', async () => {
  const notes = [1, 2, 3].map((n) => signed(BOB, { content: `投稿${n}`, created_at: TIME + n }));
  const profile = signed(BOB, { kind: 0, content: JSON.stringify({ name: 'ボブ' }), created_at: TIME });
  const filters = [{ kinds: [1], authors: [BOB.pubkey], limit: 3 }, { kinds: [0], authors: [BOB.pubkey] }];
  const { events } = await queryRelays([RELAY], filters, { maxEvents: 2, WebSocketImpl: replyingRelay([...notes, profile]) });
  assert.ok(events.some((event) => event.id === profile.id), 'kind:0 は入る（上限は条件ごとに数える）');
  assert.equal(events.filter((event) => event.kind === 1).length, 2, '投稿は、その条件の上限の2件まで');
});

test('同じ条件の中では、上限を超えた分を捨てる', async () => {
  const notes = [1, 2, 3].map((n) => signed(BOB, { content: `投稿${n}`, created_at: TIME + n }));
  const { events } = await queryRelays([RELAY], [{ kinds: [1], authors: [BOB.pubkey] }], { maxEvents: 2, WebSocketImpl: replyingRelay(notes) });
  assert.equal(events.length, 2);
});

test('同じイベントが二度届いても、一件として数える', async () => {
  const [a, b, c] = [1, 2, 3].map((n) => signed(BOB, { content: `投稿${n}`, created_at: TIME + n }));
  const { events } = await queryRelays([RELAY], [{ kinds: [1], authors: [BOB.pubkey] }], { maxEvents: 2, WebSocketImpl: replyingRelay([a, a, b, c]) });
  assert.deepEqual(events.map((event) => event.id), [a.id, b.id]);
});

test('どの条件にも合わないイベントは、リレーが返しても使わない', async () => {
  const note = signed(BOB, { content: '頼んでいない投稿', created_at: TIME });
  const stranger = signed(CAROL, { kind: 0, content: JSON.stringify({ name: 'キャロル' }), created_at: TIME });
  const { events } = await queryRelays([RELAY], [{ kinds: [0], authors: [BOB.pubkey] }], { WebSocketImpl: replyingRelay([note, stranger]) });
  assert.deepEqual(events, []);
});
