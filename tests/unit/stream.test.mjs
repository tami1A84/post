// 受信の同期を速くする読み：届いた分から渡す・遅いリレーに待たせない・取りこぼさない・手元の一覧を古いものに替えない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamRelayLists, streamRelays } from '../../app/stream.js';
import { retireLines } from '../../app/sockets.js';
import { patchOf, syncAccount } from '../../app/sync.js';
import { followsOf, getState, resetAccount, subscribe, update } from '../../app/store.js';
import { ALICE, BOB, CAROL, signed } from './helpers.mjs';

// 画面のないところで actions.js を読む（パスキーの部品が、読み込むときに location を見る）
globalThis.location ??= { hostname: 'localhost' };
globalThis.window ??= { addEventListener() {} };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { loadName, noteHidden, refresh, setPressing } = await import('../../app/actions.js');

const TIME = 1_700_000_000;
const YABU = 'wss://yabu.me/';
const DIRECTORY = 'wss://directory.yabu.me/';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const matches = (filter, event) =>
  (!filter.ids || filter.ids.includes(event.id)) &&
  (!filter.kinds || filter.kinds.includes(event.kind)) &&
  (!filter.authors || filter.authors.includes(event.pubkey)) &&
  (!filter.since || event.created_at >= filter.since) &&
  (!filter['#p'] || event.tags.some((tag) => tag[0] === 'p' && filter['#p'].includes(tag[1])));

// 偽のリレー。url → { events, delay（返事までの長さ）, reply（'EOSE'・'CLOSED'・null は返事をしない）}。頼まれた条件に合うものを返す
function network(relays) {
  const asks = [];
  const closed = [];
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
        for (const event of events) if (filters.some((filter) => matches(filter, event))) say(['EVENT', sub, event]);
        if (reply) say([reply, sub, '']);
      }, delay);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      closed.push(this.url);
    }
  }
  return { Socket, asks, closed };
}

test('届いた分は、遅いリレーを待たずに渡す。遅いリレーにしかないものも、最後の結果に入る', async () => {
  const quick = signed(BOB, { content: '速い', created_at: TIME });
  const late = signed(BOB, { content: '遅い', created_at: TIME + 1 });
  const { Socket, closed } = network({ 'wss://a.example/': { events: [quick] }, 'wss://b.example/': { events: [quick, late], delay: 120 } });
  const parts = [];
  const reading = streamRelays(['wss://a.example', 'wss://b.example'], [{ kinds: [1] }], { WebSocketImpl: Socket, onEvents: (events) => parts.push(events.map((event) => event.id)) });
  await wait(60);
  assert.deepEqual(parts, [[quick.id]]);
  retireLines(Socket);
  assert.deepEqual(closed, ['wss://a.example/'], '終わったリレーには、読みが残っていない。待っているリレーは、切らない');
  const { events, reached } = await reading;
  assert.deepEqual(parts, [[quick.id], [late.id]], '同じイベントは一度だけ渡す');
  assert.deepEqual(events.map((event) => event.id), [quick.id, late.id]);
  assert.equal(reached, 2);
});

test('断ったリレー（CLOSED）は、時間切れまで待たない。返事をくれた数には入れない', async () => {
  const { Socket } = network({ 'wss://a.example/': { reply: 'CLOSED' } });
  const start = Date.now();
  const { reached } = await streamRelays(['wss://a.example'], [{ kinds: [1] }], { WebSocketImpl: Socket });
  assert.equal(reached, 0);
  assert.ok(Date.now() - start < 1000);
});

test('返事をしないリレーは時間切れで終える。途中でやめたら、すぐに終わる。どちらも読みを残さない', async () => {
  const { Socket, closed } = network({ 'wss://a.example/': { reply: null } });
  assert.deepEqual(await streamRelays(['wss://a.example'], [{ kinds: [1] }], { WebSocketImpl: Socket, timeoutMs: 30 }), { events: [], reached: 0 });
  const controller = new AbortController();
  const reading = streamRelays(['wss://a.example'], [{ kinds: [1] }], { WebSocketImpl: Socket, signal: controller.signal });
  await wait(10);
  controller.abort();
  await reading;
  retireLines(Socket);
  assert.equal(closed.length, 2);
});

test('手元にあるものは、届いた中身ではなく、確かめ済みの手元のものを使う。知らないものは、署名を確かめる', async () => {
  const held = signed(BOB, { content: '手元にある', created_at: TIME });
  const forged = { ...signed(BOB, { content: '署名が違う', created_at: TIME }), sig: held.sig };
  const fake = { ...held, content: '書き換えた中身' };
  const known = new Map([[held.id, held]]);
  const { Socket } = network({ 'wss://a.example/': { events: [fake, forged] } });
  const { events } = await streamRelays(['wss://a.example'], [{ kinds: [1] }], { WebSocketImpl: Socket, known });
  assert.deepEqual(events, [held]);
  assert.ok(!known.has(forged.id), '確かめられなかったものは、確かめ済みに入れない');
});

test('関係リスト：作者ごとに、いちばん新しいものを使う', async () => {
  const older = signed(BOB, { kind: 10002, tags: [['r', 'wss://old.example']], created_at: TIME });
  const newer = signed(BOB, { kind: 10002, tags: [['r', 'wss://new.example', 'write']], created_at: TIME + 1 });
  const { Socket } = network({ [DIRECTORY]: { events: [newer, older] } });
  const lists = await streamRelayLists([BOB.pubkey, CAROL.pubkey], { WebSocketImpl: Socket });
  assert.deepEqual([...lists.keys()], [BOB.pubkey]);
  assert.deepEqual(lists.get(BOB.pubkey).write, ['wss://new.example/']);
});

test('関係リスト：調べ先ごとに版が違えば、いちばん新しいものを使う', async () => {
  const older = signed(BOB, { kind: 10002, tags: [['r', 'wss://old.example']], created_at: TIME });
  const newer = signed(BOB, { kind: 10002, tags: [['r', 'wss://new.example', 'write']], created_at: TIME + 1 });
  const { Socket } = network({ [DIRECTORY]: { events: [older] }, 'wss://purplepag.es/': { events: [newer], delay: 50 } });
  const lists = await streamRelayLists([BOB.pubkey], { WebSocketImpl: Socket });
  assert.deepEqual(lists.get(BOB.pubkey).write, ['wss://new.example/']);
});

test('関係リスト：返事をしない調べ先と、見つからない人がいても、見つかった人の一覧は先に渡す。遅れて見つかった人は、最後の結果に入る', async () => {
  const bob = signed(BOB, { kind: 10002, tags: [['r', 'wss://bob.example']], created_at: TIME });
  const carol = signed(CAROL, { kind: 10002, tags: [['r', 'wss://carol.example']], created_at: TIME });
  const { Socket, closed } = network({
    [DIRECTORY]: { reply: null },
    [YABU]: { events: [bob] },
    'wss://purplepag.es/': { events: [carol], delay: 900 },
  });
  const start = Date.now();
  let first = null;
  const lists = await streamRelayLists([ALICE.pubkey, BOB.pubkey, CAROL.pubkey], {
    WebSocketImpl: Socket,
    onFirst: (found) => (first = { keys: [...found.keys()], at: Date.now() - start }),
  });
  assert.deepEqual(first.keys, [BOB.pubkey]);
  assert.ok(first.at < 700, `見つかった人は先に渡す（${first.at}ms）`);
  assert.deepEqual([...lists.keys()], [BOB.pubkey, CAROL.pubkey]);
  assert.ok(Date.now() - start < 3500, '返事のない調べ先を、時間切れまで待たない');
  retireLines(Socket);
  assert.equal(closed.length, 5);
});

test('関係リスト：人数が多くて問い合わせが分かれても、返事をしない調べ先のせいで、後のまとまりを待たせない', async () => {
  const bob = signed(BOB, { kind: 10002, tags: [['r', 'wss://bob.example']], created_at: TIME });
  const others = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(64, '0')); // 一覧のない人たち
  const { Socket } = network({ [DIRECTORY]: { reply: null }, [YABU]: { events: [bob] } });
  const start = Date.now();
  let first = null;
  await streamRelayLists([...others, BOB.pubkey], { WebSocketImpl: Socket, onFirst: (found) => (first = { found, at: Date.now() - start }) });
  assert.ok(first.found.has(BOB.pubkey));
  assert.ok(first.at < 1800, `${first.at}ms`);
});

// ---- 同期 ----

const relayEvent = signed(ALICE, { kind: 10002, tags: [['r', 'wss://mine.example']], created_at: TIME });
const followBob = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey]], created_at: TIME });
const bobList = signed(BOB, { kind: 10002, tags: [['r', 'wss://bob.example']], created_at: TIME });
const savedOf = (extra = {}) => ({ relay: relayEvent, follow: followBob, lists: new Map([[BOB.pubkey, { event: bobList, read: [], write: ['wss://bob.example/'] }]]), ...extra });
const queryOn = (Socket, timeoutMs) => (urls, filters, options) => streamRelays(urls, filters, { ...options, timeoutMs, WebSocketImpl: Socket });

test('同期：端末にあるフォローとリレーで、すぐに投稿を読み始める。ご自身のリレーと一覧の読みが遅くても、投稿は先に届く', async () => {
  const note = signed(BOB, { content: '新しい投稿', created_at: TIME + 50 });
  const { Socket } = network({ 'wss://bob.example/': { events: [note] }, 'wss://mine.example/': { reply: null }, [YABU]: { delay: 100 } });
  let arrived = null;
  const start = Date.now();
  const result = await syncAccount(ALICE.pubkey, {
    saved: savedOf(),
    now: () => TIME + 100,
    query: queryOn(Socket, 400),
    relays: () => wait(200).then(() => ({ event: null, read: [YABU], write: [YABU] })),
    relayLists: () => wait(200).then(() => new Map()),
    onEvents: (events) => {
      if (events.some((event) => event.id === note.id)) arrived ??= Date.now() - start;
    },
  });
  assert.ok(arrived !== null && arrived < 100, `投稿は先に届く（${arrived}ms）`);
  assert.ok(Date.now() - start >= 350, '返事のないリレーは、時間切れまで待ってから終える');
  assert.ok(result.notes.some((event) => event.id === note.id));
});

test('同期：調べ先の1つが返事をせず、一覧の見つからない人がいても、見つかった人のリレーからはすぐに読む', async () => {
  const both = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey], ['p', CAROL.pubkey]], created_at: TIME });
  const note = signed(BOB, { content: '本人のリレーにだけある', created_at: TIME + 50 });
  const { Socket } = network({ 'wss://bob.example/': { events: [note] }, [YABU]: { events: [bobList] }, [DIRECTORY]: { reply: null } });
  let arrived = null;
  const start = Date.now();
  await syncAccount(ALICE.pubkey, {
    saved: { relay: relayEvent, follow: both },
    now: () => TIME + 100,
    query: queryOn(Socket, 400),
    relays: async () => ({ event: relayEvent, read: ['wss://mine.example/'], write: ['wss://mine.example/'] }),
    relayLists: (pubkeys, options) => streamRelayLists(pubkeys, { ...options, WebSocketImpl: Socket }),
    onEvents: (events) => {
      if (events.some((event) => event.id === note.id)) arrived ??= Date.now() - start;
    },
  });
  assert.ok(arrived !== null && arrived < 1000, `${arrived}ms`);
});

test('同期：届いたフォローの一覧が新しければ、増えた人だけを足して読む。同じ人を同じリレーに二度は頼まない', async () => {
  const both = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey], ['p', CAROL.pubkey]], created_at: TIME + 10 });
  const fromCarol = signed(CAROL, { content: 'キャロルの投稿', created_at: TIME + 50 });
  const carolList = signed(CAROL, { kind: 10002, tags: [['r', 'wss://carol.example']], created_at: TIME });
  const { Socket, asks } = network({ 'wss://mine.example/': { events: [both] }, 'wss://carol.example/': { events: [fromCarol] } });
  const result = await syncAccount(ALICE.pubkey, {
    saved: savedOf(),
    now: () => TIME + 100,
    query: queryOn(Socket, 400),
    relays: async () => ({ event: relayEvent, read: ['wss://mine.example/'], write: ['wss://mine.example/'] }),
    relayLists: async (pubkeys) => new Map(pubkeys.includes(CAROL.pubkey) ? [[CAROL.pubkey, { event: carolList, read: [], write: ['wss://carol.example/'] }]] : []),
  });
  assert.deepEqual(result.follows, [BOB.pubkey, CAROL.pubkey]);
  assert.ok(result.notes.some((event) => event.id === fromCarol.id), '増えた人の投稿も、同じ同期で読む');
  const noteAsks = asks.flatMap(({ url, filters }) => filters.filter((filter) => filter.since).flatMap((filter) => filter.authors.map((author) => `${url} ${author}`)));
  assert.equal(new Set(noteAsks).size, noteAsks.length);
});

test('同期：リレーが古いフォローの一覧を返しても、手元の新しい一覧で読む', async () => {
  const old = signed(ALICE, { kind: 3, tags: [], created_at: TIME - 100 });
  const { Socket } = network({ 'wss://mine.example/': { events: [old] } });
  const result = await syncAccount(ALICE.pubkey, {
    saved: savedOf(),
    now: () => TIME + 100,
    query: queryOn(Socket, 400),
    relays: async () => ({ event: null, read: [YABU], write: [YABU] }),
    relayLists: async () => new Map(),
  });
  assert.deepEqual(result.follows, [BOB.pubkey]);
});

test('同期：端末にあるものは onEvents に渡さない（何も変わらないのに、一覧を組み直さないため）', async () => {
  const held = signed(BOB, { content: '前に読んだ投稿', created_at: TIME + 40 });
  const { Socket } = network({ 'wss://bob.example/': { events: [held] } });
  const shown = [];
  const result = await syncAccount(ALICE.pubkey, {
    saved: savedOf(),
    known: new Map([held, followBob, relayEvent, bobList].map((event) => [event.id, event])),
    now: () => TIME + 100,
    query: queryOn(Socket, 400),
    relays: async () => ({ event: relayEvent, read: ['wss://mine.example/'], write: ['wss://mine.example/'] }),
    relayLists: async () => new Map([[BOB.pubkey, { event: bobList, read: [], write: ['wss://bob.example/'] }]]),
    onEvents: (events) => shown.push(...events),
  });
  assert.deepEqual(shown, []);
  assert.ok(result.notes.some((event) => event.id === held.id));
});

test('patchOf：ご自身の一覧は、届いた中でいちばん新しいもの。ほかの人の kind:0 は profiles に入る', () => {
  const older = signed(ALICE, { kind: 3, created_at: TIME });
  const bob = signed(BOB, { kind: 0, content: '{}', created_at: TIME });
  const patch = patchOf(ALICE.pubkey, [older, followBob, { ...followBob, pubkey: BOB.pubkey, created_at: TIME + 9 }, bob]);
  assert.equal(patch.own.follow.pubkey, ALICE.pubkey);
  assert.equal(patch.own.relay, null);
  assert.deepEqual(patch.profiles, [bob]);
});

// ---- 受信への出し方（actions.js の refresh）----

function openAccount(Socket) {
  globalThis.WebSocket = Socket;
  resetAccount();
  const s = getState();
  const now = Math.floor(Date.now() / 1000);
  update({
    me: { pubkey: ALICE.pubkey },
    followEvent: followBob,
    follows: followsOf(followBob),
    relayEvent,
    relays: { read: ['wss://mine.example/'], write: ['wss://mine.example/'] },
    relayLists: new Map([[BOB.pubkey, bobList]]),
    local: { ...s.local, baseline: now - 1000 },
  });
  return now;
}

test('受信：遅いリレーを待っているあいだも、届いた投稿を出す。そのあいだは「読んでいます」のまま。終わったら「アップデート」', async () => {
  const at = Math.floor(Date.now() / 1000) - 10;
  const quick = signed(BOB, { content: '先に届く', created_at: at });
  const late = signed(CAROL, { content: '遅いリレーにだけある', tags: [['p', ALICE.pubkey]], created_at: at });
  const { Socket } = network({ 'wss://bob.example/': { events: [quick] }, 'wss://mine.example/': { events: [late], delay: 500 } });
  openAccount(Socket);
  const reading = refresh();
  await wait(300);
  assert.ok(getState().notes.has(quick.id));
  assert.equal(getState().sync.status, 'loading');
  assert.ok(!getState().notes.has(late.id));
  await reading;
  assert.ok(getState().notes.has(late.id));
  assert.equal(getState().sync.status, 'done');
});

test('受信：押しているあいだは、途中の分で組み直さない。離したら出す', async () => {
  const note = signed(BOB, { content: '押しているあいだに届く', created_at: Math.floor(Date.now() / 1000) - 10 });
  const { Socket } = network({ 'wss://bob.example/': { events: [note] }, 'wss://mine.example/': { delay: 1200 } });
  openAccount(Socket);
  setPressing(true);
  const reading = refresh();
  await wait(400);
  assert.ok(!getState().notes.has(note.id));
  setPressing(false);
  await wait(400);
  assert.ok(getState().notes.has(note.id));
  assert.equal(getState().sync.status, 'loading');
  await reading;
});

test('受信：続けて呼んでも一つだけ走る。途中で画面が隠れていたら、戻ったときに読み直す', async () => {
  const { Socket } = network({ 'wss://mine.example/': { reply: null } });
  openAccount(Socket);
  const first = refresh();
  assert.equal(refresh(), first);
  noteHidden();
  const note = signed(BOB, { content: '戻ってから届く', created_at: Math.floor(Date.now() / 1000) - 5 });
  globalThis.WebSocket = network({ 'wss://bob.example/': { events: [note] } }).Socket;
  const second = refresh();
  assert.notEqual(second, first);
  const seen = [];
  const stop = subscribe((s) => seen.push(s.sync.status));
  await Promise.all([first, second]);
  stop();
  assert.ok(getState().notes.has(note.id));
  assert.equal(getState().sync.status, 'done');
  assert.ok(!seen.includes('error'), 'やめた方は、画面の状態を変えない');
});

test('「@npub1…」と書いた人の名前：ご自身のリレーになくても、その人の書き込み用リレーから読む。読んだ人と自分は、読み直さない', async () => {
  const carolList = signed(CAROL, { kind: 10002, tags: [['r', 'wss://carol.example']], created_at: TIME });
  const carolProfile = signed(CAROL, { kind: 0, content: '{"name":"きゃろる"}', created_at: TIME });
  const { Socket, asks } = network({ [DIRECTORY]: { events: [carolList] }, 'wss://carol.example/': { events: [carolProfile] } });
  openAccount(Socket);
  await loadName(CAROL.pubkey);
  assert.equal(getState().profiles.get(CAROL.pubkey)?.id, carolProfile.id);
  const count = asks.length;
  await loadName(CAROL.pubkey);
  await loadName(ALICE.pubkey);
  assert.equal(asks.length, count);
});
