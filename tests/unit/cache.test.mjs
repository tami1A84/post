// 端末の保存（cache.js）：大きすぎて減らすときも、次に開いたときに、新しい投稿が先に出る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CHARS, readCache, writeCache } from '../../app/cache.js';
import { boxRows, filterRows, inboxRows } from '../../app/model.js';
import { absorb, fromRecord, getState, resetAccount, toRecord, update } from '../../app/store.js';
import { bytesToHex, sha256 } from '../../app/vendor/nostr.js';
import { ALICE, keyFrom } from './helpers.mjs';

const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);
const SIG = 'a'.repeat(128); // 保存の読み書きは、署名を確かめない（受け取ったときに確かめてある）
const hex = (seed) => bytesToHex(sha256(new TextEncoder().encode(seed)));

function event(pubkey, { kind = 1, content = '', tags = [], created_at = NOW }) {
  return { id: hex(JSON.stringify([0, pubkey, created_at, kind, tags, content])), pubkey, created_at, kind, tags, content, sig: SIG };
}

// 一件の記録だけを持つ、IndexedDB の代わり
function memoryStore() {
  const records = new Map();
  return { records, get: async (key) => records.get(key), put: async (key, value) => void records.set(key, value), remove: async (key) => void records.delete(key) };
}

const people = Array.from({ length: 900 }, (_, i) => hex(`person ${i}`));
const post = (i, created_at, words = '') => event(people[i % people.length], { content: `${words}${i} ${'あ'.repeat(200)}`, created_at });

// アプリを閉じて、開き直す（保存して、読む）
async function reopen(store) {
  assert.equal(await writeCache(ALICE.pubkey, toRecord(getState()), store), true);
  const cached = await readCache(ALICE.pubkey, store);
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, ...fromRecord(cached, ALICE.pubkey) });
}
const inbox = () => filterRows(getState(), inboxRows(getState()), {});

// 長く使っている人（保存の上限を超える）。古い投稿を200件ブックマークしていて、ご自身の投稿も多い
const saved = Array.from({ length: 200 }, (_, i) => post(i, NOW - 300 * DAY - i, 'ブックマーク'));
const mine = Array.from({ length: 400 }, (_, i) => event(ALICE.pubkey, { content: `自分 ${i}`, created_at: NOW - 40 * DAY - i }));
// 一回の同期で届くもの。投稿のほかは、毎回同じものが届く
function arrive(notes) {
  absorb({
    own: {
      follow: event(ALICE.pubkey, { kind: 3, tags: people.map((pubkey) => ['p', pubkey]) }),
      bookmarks: event(ALICE.pubkey, { kind: 10003, tags: saved.map((note) => ['e', note.id]) }),
    },
    notes: [...saved, ...mine, ...notes],
    reactions: Array.from({ length: 300 }, (_, i) => event(people[i], { kind: 7, content: '+', tags: [['e', mine[0].id], ['p', ALICE.pubkey]], created_at: NOW - DAY - i })),
    profiles: people.map((pubkey, i) => event(pubkey, { kind: 0, content: JSON.stringify({ name: `人${i}`, about: 'x'.repeat(400) }) })),
    relayLists: people.map((pubkey) => event(pubkey, { kind: 10002, tags: Array.from({ length: 6 }, (_, i) => ['r', `wss://relay${i}.example.com`]) })),
    emojiSets: Array.from({ length: 30 }, (_, i) =>
      event(people[i], { kind: 30030, tags: [['d', `set${i}`], ...Array.from({ length: 200 }, (_, j) => ['emoji', `e${j}`, `https://img.example.com/${i}/${j}.png`])] }),
    ),
  });
}

const postsOf = (day) => Array.from({ length: 300 }, (_, i) => post(i, NOW - day * DAY - i * 60, `${day}日前`));
function firstOpen() {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
}

test('上限を超えて減らしても、開き直したとき、先に出るのは新しい投稿（ブックマークではない）', async () => {
  const store = memoryStore();
  firstOpen();
  // 毎日開いて、新しい投稿が届いて、閉じる
  for (let day = 5; day >= 0; day -= 1) {
    const fresh = postsOf(day);
    arrive(fresh);
    await reopen(store);
    assert.ok(store.records.get(ALICE.pubkey).length <= MAX_CHARS);
    const top = inbox().filter((row) => row.type === 'note').slice(0, 50);
    assert.deepEqual(top.map((row) => row.event.content.slice(0, 12)), fresh.slice(0, 50).map((note) => note.content.slice(0, 12)), `${day}日前`);
  }
});

test('上限を超えて減らしても、ブックマークの箱と送信済みは、開いてすぐに出る', async () => {
  firstOpen();
  arrive(postsOf(0));
  await reopen(memoryStore());
  assert.equal(boxRows(getState(), 'bookmarks').length, saved.length);
  assert.equal(boxRows(getState(), 'sent').length, mine.length);
});
