// どこまで読んだか（places.js）：前回の続きだけを読む。読めていない分を飛ばさない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_EVERY_SECONDS, NOTE_LIMIT, NOTE_WINDOW_SECONDS, OVERLAP_SECONDS, mergePlaces, noteFilters, packPlaces, placeKey, placesAfter, unpackPlaces } from '../../app/places.js';
import { groupFollowsByRelay, syncAccount } from '../../app/sync.js';
import { streamRelays } from '../../app/stream.js';
import { MAX_NOTES, absorb, followsOf, fromRecord, getState, mergeSaved, resetAccount, toRecord, update } from '../../app/store.js';
import { MAX_CHARS, readCache, writeCache } from '../../app/cache.js';
import { ALICE, BOB, CAROL, signed } from './helpers.mjs';

// 画面のないところで actions.js を読む（stream.test.mjs と同じ）
globalThis.location ??= { hostname: 'localhost' };
globalThis.window ??= { addEventListener() {} };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { refresh } = await import('../../app/actions.js');

const DAY = 86400;
const NOW = 1_700_000_000;
const URL_B = 'wss://bob.example/';
const URL_C = 'wss://carol.example/';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const matches = (filter, event) =>
  (!filter.ids || filter.ids.includes(event.id)) &&
  (!filter.kinds || filter.kinds.includes(event.kind)) &&
  (!filter.authors || filter.authors.includes(event.pubkey)) &&
  (!filter.since || event.created_at >= filter.since) &&
  (!filter['#p'] || event.tags.some((tag) => tag[0] === 'p' && filter['#p'].includes(tag[1])));

// 偽のリレー。条件ごとに、新しいものから limit まで返す（NIP-01）。reply が null なら返事をしない、'cut' なら途中で切れる
function network(relays) {
  const asks = [];
  class Socket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(text) {
      const [type, sub, ...filters] = JSON.parse(text);
      if (type !== 'REQ') return;
      asks.push({ url: this.url, filters });
      const { events = [], delay = 0, reply = 'EOSE' } = relays[this.url] ?? {};
      setTimeout(() => {
        const say = (message) => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(message) });
        const found = new Set(
          filters.flatMap((filter) => events.filter((event) => matches(filter, event)).sort((a, b) => b.created_at - a.created_at).slice(0, filter.limit ?? Infinity)),
        );
        for (const event of found) say(['EVENT', sub, event]);
        if (reply === 'cut') this.onclose?.();
        else if (reply) say([reply, sub, '']);
      }, delay);
    }
    close() {
      this.readyState = 3;
    }
  }
  return { Socket, asks };
}

const relayEvent = signed(ALICE, { kind: 10002, tags: [['r', 'wss://mine.example']], created_at: NOW - 30 * DAY });
const followOf = (...people) => signed(ALICE, { kind: 3, tags: people.map((person) => ['p', person.pubkey]), created_at: NOW - 30 * DAY + people.length });
const listOf = (person, url) => signed(person, { kind: 10002, tags: [['r', url]], created_at: NOW - 30 * DAY });
const lists = new Map([
  [BOB.pubkey, { event: listOf(BOB, URL_B), read: [], write: [URL_B] }],
  [CAROL.pubkey, { event: listOf(CAROL, URL_C), read: [], write: [URL_C] }],
]);
const profileOf = (person) => signed(person, { kind: 0, content: '{"name":"x"}', created_at: NOW - 100 * DAY });

// 一回の同期。リレーに頼んだ投稿の条件（url → since の並び）も返す
async function sync(relays, { people = [BOB], places = new Map(), named = [], now = NOW, known = lists, timeoutMs = 60, ...options } = {}) {
  const { Socket, asks } = network(relays);
  const result = await syncAccount(ALICE.pubkey, {
    saved: { relay: relayEvent, follow: followOf(...people), lists: known, places, named: new Set(named.map((person) => person.pubkey)) },
    now: () => now,
    query: (urls, filters, more) => streamRelays(urls, filters, { ...more, timeoutMs, WebSocketImpl: Socket }),
    relays: async () => ({ event: relayEvent, read: ['wss://mine.example/'], write: ['wss://mine.example/'] }),
    relayLists: async (pubkeys) => new Map([...known].filter(([pubkey]) => pubkeys.includes(pubkey))),
    ...options,
  });
  const asked = (url, kind) => asks.filter((ask) => ask.url === url).flatMap((ask) => ask.filters.filter((filter) => filter.kinds?.includes(kind) && filter.authors && !filter.authors.includes(ALICE.pubkey)));
  const sinceOf = (url) => asked(url, 1).map((filter) => filter.since);
  return { result, asks, asked, sinceOf };
}
const place = (at, full = NOW) => ({ at, full });
const placesOf = (...entries) => new Map(entries.map(([url, person, value]) => [placeKey(url, person.pubkey), value]));

test('初めては14日分。返事があれば、届いた中でいちばん新しい時刻まで読んだことにし、次は、そこから少し重ねて読む', async () => {
  const note = signed(BOB, { content: '投稿', created_at: NOW - 2 * DAY });
  const first = await sync({ [URL_B]: { events: [note, profileOf(BOB)] } });
  assert.deepEqual(first.sinceOf(URL_B), [NOW - NOTE_WINDOW_SECONDS]);
  assert.equal(first.asked(URL_B, 0)[0].since, undefined);
  assert.deepEqual(first.result.places, placesOf([URL_B, BOB, place(note.created_at)]));

  const newer = signed(BOB, { content: '新しい投稿', created_at: NOW + 500 });
  const second = await sync({ [URL_B]: { events: [newer, note, profileOf(BOB)] } }, { places: first.result.places, named: [BOB], now: NOW + 600 });
  assert.deepEqual(second.sinceOf(URL_B), [note.created_at - OVERLAP_SECONDS]);
  assert.equal(second.asked(URL_B, 0)[0].since, note.created_at - OVERLAP_SECONDS, '名前も、変わった分だけ');
  assert.ok(second.result.notes.some((event) => event.id === newer.id));
  assert.deepEqual(second.result.places, placesOf([URL_B, BOB, place(newer.created_at)]), 'まるごと読んだ時刻は、進めない');
});

test('読めなかったリレー（返事がない・断られた・途中で切れた）は、届いた分があっても、記録を進めない。初めてなら、記録を作らない', async () => {
  const note = signed(BOB, { content: '届いたけれど、続きがあるかもしれない', created_at: NOW - 100 });
  const before = placesOf([URL_B, BOB, place(NOW - DAY)], [URL_C, CAROL, place(NOW - DAY)]);
  const other = signed(CAROL, { created_at: NOW - 50 });
  for (const reply of [null, 'CLOSED', 'cut']) {
    const relays = { [URL_B]: { events: [note], reply }, [URL_C]: { events: [other] } };
    const { result } = await sync(relays, { people: [BOB, CAROL], places: before });
    assert.ok(result.notes.some((event) => event.id === note.id));
    assert.deepEqual(result.places, placesOf([URL_B, BOB, place(NOW - DAY)], [URL_C, CAROL, place(NOW - 50)]), `${reply}：リレーごとに持つ`);
    assert.deepEqual((await sync(relays, { people: [BOB, CAROL] })).result.places, placesOf([URL_C, CAROL, place(NOW - 50)]));
  }
});

test('新しくフォローした人と、書き込み用リレーが変わった人は、その組だけ14日分を読む。外れた組は忘れる', async () => {
  const shared = new Map([...lists, [CAROL.pubkey, { event: null, read: [], write: [URL_B] }]]);
  const added = await sync({}, { people: [BOB, CAROL], known: shared, places: placesOf([URL_B, BOB, place(NOW - 100)], [URL_C, CAROL, place(NOW - 100)]) });
  assert.deepEqual(
    added.asked(URL_B, 1).map((filter) => [filter.authors, filter.since]),
    [[[BOB.pubkey], NOW - 100 - OVERLAP_SECONDS], [[CAROL.pubkey], NOW - NOTE_WINDOW_SECONDS]],
  );
  assert.deepEqual([...added.result.places.keys()], [placeKey(URL_B, BOB.pubkey)], '前のリレーの組は、残さない');
});

test('1日に一度は14日分を読み直し、遅れてリレーに届いた古い投稿も拾う', async () => {
  const late = signed(BOB, { content: '三日前の日付で、あとから届いた', created_at: NOW - 3 * DAY });
  const latest = signed(BOB, { created_at: NOW - 100 });
  const relays = { [URL_B]: { events: [latest, late] } };
  const places = placesOf([URL_B, BOB, place(NOW - 100)]);
  const soon = await sync(relays, { places, now: NOW + 100 });
  assert.ok(!soon.result.notes.some((event) => event.id === late.id));
  const at = NOW + FULL_EVERY_SECONDS;
  const next = await sync(relays, { places: soon.result.places, now: at });
  assert.deepEqual(next.sinceOf(URL_B), [at - NOTE_WINDOW_SECONDS]);
  assert.ok(next.result.notes.some((event) => event.id === late.id));
  assert.deepEqual(next.result.places, placesOf([URL_B, BOB, place(latest.created_at, at)]));
});

test('先の日付の投稿と、進んだり戻ったりした端末の時計で、読んでいない分を飛ばさない', async () => {
  const future = signed(BOB, { content: '来年の日付', created_at: NOW + 300 * DAY });
  const note = signed(BOB, { created_at: NOW - 500 });
  const { result } = await sync({ [URL_B]: { events: [future, note] } });
  assert.deepEqual(result.places, placesOf([URL_B, BOB, place(note.created_at)]), '先の日付は数えない');
  // 時計が2日進んだ端末で読んでも、位置は、届いた投稿の時刻
  const ahead = await sync({ [URL_B]: { events: [note] } }, { now: NOW + 2 * DAY });
  assert.equal(ahead.result.places.get(placeKey(URL_B, BOB.pubkey)).at, note.created_at);
  // その時計が戻ったら、記録のほうが先になるので、まるごと読む
  assert.deepEqual((await sync({}, { places: ahead.result.places })).sinceOf(URL_B), [NOW - NOTE_WINDOW_SECONDS]);
});

test('長く開かなかったときは、14日より前までは読まない。名前が端末にない人には、名前だけは期間を付けずに頼む', () => {
  const places = placesOf([URL_B, BOB, place(NOW - 40 * DAY, NOW - 100)], [URL_B, CAROL, place(NOW - 100, NOW - 100)]);
  const authors = [BOB.pubkey, CAROL.pubkey];
  assert.deepEqual(noteFilters(places, URL_B, authors, { named: new Set([CAROL.pubkey]), now: NOW }), [
    { kinds: [1], authors, since: NOW - NOTE_WINDOW_SECONDS, limit: NOTE_LIMIT },
    { kinds: [0], authors: [CAROL.pubkey], since: NOW - NOTE_WINDOW_SECONDS },
    { kinds: [0], authors: [BOB.pubkey] },
  ]);
});

test('何も届かなければ、前の記録のまま。前の記録もなければ、作らない（次もまるごと読む）', () => {
  assert.deepEqual(placesAfter(new Map(), URL_B, [BOB.pubkey], [], NOW), []);
  assert.deepEqual(placesAfter(placesOf([URL_B, BOB, place(NOW - 9)]), URL_B, [BOB.pubkey], [], NOW), [[placeKey(URL_B, BOB.pubkey), place(NOW - 9)]]);
});

test('件数の上限で切れた読みで進めてよいのは、一度に読む数が、端末に残す数より多いから', async () => {
  assert.ok(NOTE_LIMIT >= MAX_NOTES);
  // 一度に600件たまっていても、端末に残る400件は、まるごと読んだときと同じ
  const notes = Array.from({ length: 600 }, (_, i) => signed(BOB, { content: `${i}`, created_at: NOW - 600 + i }));
  const relays = { [URL_B]: { events: notes } };
  const kept = async (options) => {
    resetAccount();
    update({ me: { pubkey: ALICE.pubkey } });
    absorb((await sync(relays, options)).result);
    return [...getState().notes.keys()].sort();
  };
  assert.deepEqual(await kept({ places: placesOf([URL_B, BOB, place(NOW - DAY)]) }), await kept({}));
  assert.deepEqual(await kept({}), notes.slice(-MAX_NOTES).map((event) => event.id).sort());
});

test('一覧に yabu.me がある人と、一覧のない人は、同じリレーの一つの読みにまとめる', () => {
  const groups = groupFollowsByRelay([BOB.pubkey, CAROL.pubkey], new Map([[BOB.pubkey, { write: ['wss://yabu.me/'] }]]));
  assert.deepEqual([...groups], [['wss://yabu.me/', [BOB.pubkey, CAROL.pubkey]]]);
});

// ---- 端末の保存 ----

function memoryStore() {
  const records = new Map();
  return { get: async (key) => records.get(key), put: async (key, value) => void records.set(key, value) };
}

test('保存：投稿と一緒に残り、同じ形で戻る。形の違うものと、記録のない古い保存は、空（まるごと読む）', async () => {
  const places = placesOf([URL_B, BOB, place(NOW - 5)], [URL_B, CAROL, place(NOW - 5)], [URL_C, CAROL, place(NOW - 9)]);
  assert.equal(packPlaces(places).length, 2);
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, places });
  const store = memoryStore();
  await writeCache(ALICE.pubkey, toRecord(getState()), store);
  assert.deepEqual(fromRecord(await readCache(ALICE.pubkey, store), ALICE.pubkey).places, places);
  for (const raw of [undefined, null, 'x', [null], [{ url: URL_B, at: 'x', full: 1, authors: [BOB.pubkey] }], [{ url: URL_B, at: 1, full: 1, authors: ['x'] }]]) {
    assert.equal(unpackPlaces(raw).size, 0);
  }
});

test('保存：大きすぎて投稿を減らしたら、記録は残さない（減らした分を、次に読み直す）。ほかのものを減らしただけなら残す', async () => {
  const places = placesOf([URL_B, BOB, place(NOW - 5)]);
  const big = (kind, count) => Array.from({ length: count }, (_, i) => signed(BOB, { kind, content: 'x'.repeat(MAX_CHARS / 10), created_at: NOW - i }));
  for (const [name, kind, size] of [['notes', 1, 0], ['reactions', 7, 1]]) {
    resetAccount();
    update({ me: { pubkey: ALICE.pubkey }, places, [name]: new Map(big(kind, 12).map((event) => [event.id, event])) });
    const store = memoryStore();
    assert.equal(await writeCache(ALICE.pubkey, toRecord(getState()), store), true);
    assert.equal(fromRecord(await readCache(ALICE.pubkey, store), ALICE.pubkey).places.size, size, name);
  }
});

test('保存が同期より遅れて読めたら、組ごとに、先まで読んだほうを残す', () => {
  const saved = placesOf([URL_B, BOB, place(NOW - 5)], [URL_C, CAROL, place(NOW - 900)]);
  const current = placesOf([URL_B, BOB, place(NOW - 50)], [URL_C, CAROL, place(NOW - 90)]);
  const merged = placesOf([URL_B, BOB, place(NOW - 5)], [URL_C, CAROL, place(NOW - 90)]);
  assert.deepEqual(mergePlaces(saved, current), merged);
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, places: current });
  mergeSaved(fromRecord({ own: [], notes: [], reactions: [], profiles: [], relayLists: [], places: packPlaces(saved) }, ALICE.pubkey));
  assert.deepEqual(getState().places, merged);
});

// ---- 受信（actions.js の refresh）----

test('受信：遅いリレーを待たずに閉じても、返事のあったリレーの分は進んでいる。画面に入れた投稿より先には進めない', async () => {
  const at = Math.floor(Date.now() / 1000);
  const note = signed(BOB, { content: '届いた', created_at: at - 20 });
  const { Socket } = network({ [URL_B]: { events: [note] }, 'wss://mine.example/': { reply: null } });
  globalThis.WebSocket = Socket;
  resetAccount();
  const follow = followOf(BOB);
  update({
    me: { pubkey: ALICE.pubkey },
    followEvent: follow,
    follows: followsOf(follow),
    relayEvent,
    relays: { read: ['wss://mine.example/'], write: ['wss://mine.example/'] },
    relayLists: new Map([[BOB.pubkey, listOf(BOB, URL_B)]]),
  });
  void refresh();
  for (let i = 0; i < 60; i += 1) {
    await wait(5);
    const { notes, places } = getState();
    assert.ok(notes.has(note.id) || places.size === 0);
  }
  assert.equal(getState().sync.status, 'loading');
  assert.equal(getState().places.get(placeKey(URL_B, BOB.pubkey)).at, note.created_at);
  resetAccount(); // 残りの読みを、この後のテストに持ち越さない
});
