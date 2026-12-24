// 同期：リアクションの対象（投稿）で、まだ持っていないものを、ご自身の書き込み用リレーから id で取る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPerson, syncAccount } from '../../app/sync.js';
import { queryRelays } from '../../app/relay.js';
import { ALICE, BOB, replyingRelay, signed } from './helpers.mjs';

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

test('投稿が上限いっぱいあっても、フォローしている人の名前と写真（kind:0）は読める', async () => {
  const follow = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey]], created_at: TIME });
  const profile = signed(BOB, { kind: 0, content: JSON.stringify({ name: 'ボブ', picture: 'https://pics.example/bob.png' }), created_at: TIME });
  const notes = Array.from({ length: 500 }, (_, i) => signed(BOB, { content: `投稿${i}`, created_at: TIME + i }));
  // ご自身の読みには、フォローの一覧だけを返す。フォローしている人の読みには、投稿（500件）を返してから kind:0 を返す（新しい投稿から順に返すリレーでは、古い kind:0 は後になる）
  const query = (urls, filters) => {
    const forBob = filters.some((filter) => filter.authors?.includes(BOB.pubkey));
    return queryRelays(urls, filters, { WebSocketImpl: replyingRelay(forBob ? [...notes, profile] : [follow]) });
  };
  const lists = new Map([[BOB.pubkey, { read: [], write: ['wss://bob.example'] }]]);
  const result = await syncAccount(ALICE.pubkey, { query, relays, relayLists: async () => lists, now: () => TIME + 1000 });
  assert.ok(result.profiles.some((event) => event.id === profile.id), 'フォローの人の kind:0 は、投稿が多くても入る');
  assert.equal(result.notes.filter((event) => event.pubkey === BOB.pubkey).length, 500, '投稿は上限の500件まで入る');
});

// 手元の一覧から、フィルター（kinds・authors・ids・#p）に合うものを返す（読みの相手の代わり）
function poolRelay(events) {
  const matches = (filter, event) =>
    (!filter.kinds || filter.kinds.includes(event.kind)) &&
    (!filter.authors || filter.authors.includes(event.pubkey)) &&
    (!filter.ids || filter.ids.includes(event.id)) &&
    (!filter['#p'] || event.tags.some((tag) => tag[0] === 'p' && filter['#p'].includes(tag[1])));
  return async (urls, filters) => ({ events: events.filter((event) => filters.some((filter) => matches(filter, event))), reached: 1 });
}

test('ブックマークした投稿の相手は、フォローしていなくても名前と写真（kind:0）を読む', async () => {
  const note = signed(BOB, { content: '保存する投稿', created_at: TIME });
  const profile = signed(BOB, { kind: 0, content: JSON.stringify({ name: 'ボブ', picture: 'https://pics.example/bob.png' }), created_at: TIME });
  const bookmarks = signed(ALICE, { kind: 10003, tags: [['e', note.id]], created_at: TIME });
  const query = poolRelay([bookmarks, note, profile]);
  const now = () => TIME + 200;

  // 初めて保存した投稿（端末にない）：投稿を取りに行き、その相手の kind:0 も取る
  const first = await syncAccount(ALICE.pubkey, { query, relays, relayLists, now });
  assert.ok(first.profiles.some((event) => event.id === profile.id), '保存した投稿の相手の kind:0 は入る');

  // 端末にある投稿（取りに行かない）：その相手の kind:0 は読み直す（前の同期で読めなかった人も）
  const later = await syncAccount(ALICE.pubkey, { query, relays, relayLists, now, knownIds: new Set([note.id]), bookmarkedAuthors: [BOB.pubkey] });
  assert.ok(later.profiles.some((event) => event.id === profile.id), '端末にある保存の投稿の相手も入る');
});

test('カスタム絵文字の一覧（kind:10030）が指すセットは、ご自身の読み先から取る。一覧が指していないセットは入れない', async () => {
  const setCats = signed(ALICE, { kind: 30030, tags: [['d', 'cats'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: TIME });
  const setDogs = signed(ALICE, { kind: 30030, tags: [['d', 'dogs'], ['emoji', 'dog', 'https://img.example/dog.png']], created_at: TIME });
  const list = signed(ALICE, { kind: 10030, tags: [['a', `30030:${ALICE.pubkey}:cats`]], created_at: TIME });
  const setReads = [];
  const query = async (urls, filters) => {
    if (filters.some((filter) => filter.kinds?.includes(10030))) return { events: [list], reached: 1 };
    if (filters.some((filter) => filter.kinds?.includes(30030))) {
      setReads.push({ urls, filters });
      return { events: [setCats, setDogs], reached: 1 };
    }
    return { events: [], reached: 1 };
  };
  const result = await syncAccount(ALICE.pubkey, { query, relays, relayLists, now: () => TIME + 200 });
  assert.equal(result.own.emoji?.id, list.id, '一覧は、同期の結果に入る');
  assert.deepEqual(result.emojiSets.map((event) => event.id), [setCats.id], '一覧が指したセットだけ');
  assert.equal(setReads.length, 1);
  assert.ok(setReads[0].urls.some((url) => url.includes('read.example')), 'ご自身の読み先から読む');
});

test('カスタム絵文字のセットは、ご自身の書き込み用リレーと、ほかの人のセットはその人の書き込み用リレーからも読む', async () => {
  const mine = signed(ALICE, { kind: 30030, tags: [['d', 'mine'], ['emoji', 'blob-cat', 'https://img.example/blob-cat.png']], created_at: TIME });
  const theirs = signed(BOB, { kind: 30030, tags: [['d', 'shared'], ['emoji', 'dog', 'https://img.example/dog.png']], created_at: TIME });
  const list = signed(ALICE, { kind: 10030, tags: [['a', `30030:${ALICE.pubkey}:mine`], ['a', `30030:${BOB.pubkey}:shared`]], created_at: TIME });
  const setReads = [];
  const listAsks = [];
  const query = async (urls, filters) => {
    if (filters.some((filter) => filter.kinds?.includes(10030))) return { events: [list], reached: 1 };
    if (filters.some((filter) => filter.kinds?.includes(30030))) {
      setReads.push({ urls, filters });
      return { events: [mine, theirs], reached: 1 };
    }
    return { events: [], reached: 1 };
  };
  const lists = async (pubkeys) => {
    listAsks.push(pubkeys);
    return new Map(pubkeys.filter((pubkey) => pubkey === BOB.pubkey).map((pubkey) => [pubkey, { read: [], write: ['wss://bob-write.example'] }]));
  };
  const result = await syncAccount(ALICE.pubkey, { query, relays, relayLists: lists, now: () => TIME + 200 });
  assert.deepEqual(result.emojiSets.map((event) => event.id).sort(), [mine.id, theirs.id].sort());
  assert.equal(setReads.length, 1);
  const urls = setReads[0].urls;
  assert.ok(urls.some((url) => url.includes('write.example') && !url.includes('bob')), 'ご自身の書き込み用リレー（絵文字アプリが送る先）から読む');
  assert.ok(urls.some((url) => url.includes('read.example')), 'ご自身の読み込み用リレーからも読む');
  assert.ok(urls.some((url) => url.includes('bob-write.example')), 'ほかの人のセットは、その人の書き込み用リレーから読む');
  assert.deepEqual(listAsks[0], [BOB.pubkey], 'リレーの一覧を聞くのは、ほかの人のセットの書いた人だけ');
  assert.deepEqual(
    setReads[0].filters.map((filter) => [filter.authors, filter['#d']]),
    [[[ALICE.pubkey], ['mine']], [[BOB.pubkey], ['shared']]],
    '書いた人ごとに、その人のセットの d だけを頼む',
  );
});

test('カスタム絵文字のセットに返事がなければ、同期は続き、emojiOk は false（画面から読み直せるように）。返事があれば true', async () => {
  const list = signed(ALICE, { kind: 10030, tags: [['a', `30030:${ALICE.pubkey}:cats`]], created_at: TIME });
  const run = (setReached, ownReached = 1) =>
    syncAccount(ALICE.pubkey, {
      query: async (urls, filters) => {
        if (filters.some((filter) => filter.kinds?.includes(10030))) return { events: [list], reached: ownReached };
        if (filters.some((filter) => filter.kinds?.includes(30030))) return { events: [], reached: setReached };
        return { events: [], reached: 1 };
      },
      relays,
      relayLists,
      now: () => TIME + 200,
    });
  const failed = await run(0);
  assert.equal(failed.emojiOk, false);
  assert.ok(failed.reached > 0, '同期そのものは続く（ほかの読みは返事をしている）');
  assert.equal((await run(1)).emojiOk, true);
  assert.equal((await run(0, 0)).emojiOk, false, 'ご自身の読み先からも返事がなければ、一覧は読めていない');
});

test('人の投稿の一覧：その人の書き込み用リレーと yabu.me から、投稿と名前を読む', async () => {
  const note = signed(BOB, { kind: 1, content: 'こんにちは', created_at: TIME });
  const profile = signed(BOB, { kind: 0, content: '{"name":"bob"}', created_at: TIME });
  let asked = null;
  const person = await fetchPerson(BOB.pubkey, {
    route: { read: [], write: [] },
    relayLists: async () => new Map([[BOB.pubkey, { write: ['wss://bob.example'], event: null }]]),
    query: async (urls, filters) => {
      asked = { urls, filters };
      return { events: [note, profile], reached: 1 };
    },
  });
  assert.deepEqual(asked.urls, ['wss://bob.example/', 'wss://yabu.me/']);
  assert.deepEqual(asked.filters[0], { kinds: [1], authors: [BOB.pubkey], limit: 50 });
  assert.deepEqual(person.notes, [note]);
  assert.deepEqual(person.profiles, [profile]);
});
