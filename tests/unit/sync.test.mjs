// 同期：リアクションの対象（投稿）で、まだ持っていないものを、ご自身の書き込み用リレーから id で取る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncAccount } from '../../app/sync.js';
import { ALICE, BOB, signed } from './helpers.mjs';

const TIME = 1_700_000_000;

// 同期の読みを、種類ごとに返す。ids の読みは、取りに行った id を記録する
function fakeRelays({ target, reaction }) {
  const idQueries = [];
  const query = async (urls, filters) => {
    if (filters.some((filter) => Array.isArray(filter.ids))) {
      idQueries.push({ urls, ids: filters.find((filter) => Array.isArray(filter.ids)).ids });
      return { events: [target], reached: 1 };
    }
    if (filters.some((filter) => filter['#p'])) return { events: [reaction], reached: 1 };
    return { events: [], reached: 1 };
  };
  return { query, idQueries };
}

const relays = async () => ({ event: null, read: ['wss://read.example'], write: ['wss://write.example'] });
const relayLists = async () => new Map();

test('リアクションの対象が保存になければ、ご自身の書き込み用リレーから id で取る', async () => {
  const target = signed(ALICE, { content: '私の古い投稿', created_at: TIME });
  const reaction = signed(BOB, { kind: 7, content: '+', tags: [['e', target.id], ['p', ALICE.pubkey]], created_at: TIME + 100 });
  const { query, idQueries } = fakeRelays({ target, reaction });
  const result = await syncAccount(ALICE.pubkey, { query, relays, relayLists, now: () => TIME + 200 });
  assert.deepEqual(idQueries.map((call) => call.ids), [[target.id]]);
  assert.ok(idQueries[0].urls.some((url) => url.includes('write.example')), 'ご自身の書き込み用リレーを読む');
  assert.ok(result.notes.some((event) => event.id === target.id), '取れた投稿は、同期の結果に入る');
  assert.deepEqual(result.reactions.map((event) => event.id), [reaction.id]);
});

test('保存しているリアクションの対象は、取りに行かない', async () => {
  const target = signed(ALICE, { content: '保存済み', created_at: TIME });
  const reaction = signed(BOB, { kind: 7, content: '+', tags: [['e', target.id], ['p', ALICE.pubkey]], created_at: TIME + 100 });
  const { query, idQueries } = fakeRelays({ target, reaction });
  await syncAccount(ALICE.pubkey, { query, relays, relayLists, now: () => TIME + 200, knownIds: new Set([target.id]) });
  assert.deepEqual(idQueries, []);
});

test('頼んでいない投稿は、リレーが返しても使わない', async () => {
  const target = signed(ALICE, { content: '私の古い投稿', created_at: TIME });
  const stray = signed(BOB, { content: '頼んでいない投稿', created_at: TIME + 50 });
  const reaction = signed(BOB, { kind: 7, content: '+', tags: [['e', target.id], ['p', ALICE.pubkey]], created_at: TIME + 100 });
  const query = async (urls, filters) => {
    if (filters.some((filter) => Array.isArray(filter.ids))) return { events: [target, stray], reached: 1 };
    if (filters.some((filter) => filter['#p'])) return { events: [reaction], reached: 1 };
    return { events: [], reached: 1 };
  };
  const result = await syncAccount(ALICE.pubkey, { query, relays, relayLists, now: () => TIME + 200 });
  assert.ok(result.notes.some((event) => event.id === target.id), '頼んだ投稿は入る');
  assert.ok(!result.notes.some((event) => event.id === stray.id), '頼んでいない投稿は入らない');
});
