// リレーごとに1本の接続（sockets.js）：読みは同じ接続に乗せる。上限の低いリレー・断り・無返答・途中で切れる接続でも、ほかの読みを巻き込まない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryRelays } from '../../app/relay.js';
import { retireLines } from '../../app/sockets.js';
import { streamRelays } from '../../app/stream.js';
import { BOB, signed } from './helpers.mjs';

const A = 'wss://a.example';
const B = 'wss://b.example';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const kinds = (from, count) => Array.from({ length: count }, (_, i) => from + i);

// 偽のリレー。読みごとに answer(say, { kind, socket, open }) を呼ぶ。say(種類, …) が返事。kind は頼まれた種類、open は開いている読みの数
function relay(answer) {
  const sockets = [];
  const asked = [];
  const stats = { most: 0 };
  class Socket {
    constructor(url) {
      Object.assign(this, { url, readyState: 0, open: new Set(), log: [] });
      sockets.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    hear(...message) {
      if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(message) });
    }
    send(text) {
      const [type, sub, filter] = JSON.parse(text);
      this.log.push(type);
      if (type === 'CLOSE') this.open.delete(sub);
      if (type !== 'REQ') return;
      this.open.add(sub);
      stats.most = Math.max(stats.most, this.open.size);
      const kind = filter.kinds[0];
      asked.push(kind);
      const say = (name, ...rest) => {
        if (name === 'CLOSED') this.open.delete(sub);
        this.hear(name, sub, ...rest);
      };
      answer(say, { kind, socket: this, open: this.open.size, sub });
    }
    close() {
      this.readyState = 3;
    }
    die() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  const read = (kind, options = {}) => streamRelays([A], [{ kinds: [kind] }], { WebSocketImpl: Socket, timeoutMs: 300, ...options });
  return { Socket, sockets, asked, stats, read };
}
const after = (ms, say, ...message) => setTimeout(() => say(...message), ms);

test('同じリレーへの読みは、中身が違っても、読み方が違っても、1本の接続に乗せる。リレーが違えば別の接続', async () => {
  const { Socket, sockets, read } = relay((say) => after(5, say, 'EOSE'));
  const results = await Promise.all([
    ...kinds(1, 5).map((kind) => read(kind)),
    queryRelays([A, B], [{ kinds: [30] }], { WebSocketImpl: Socket }),
  ]);
  assert.deepEqual(results.map((result) => result.reached), [1, 1, 1, 1, 1, 2]);
  assert.deepEqual(sockets.map((socket) => socket.url).sort(), ['wss://a.example/', 'wss://b.example/']);
  await read(7); // 少し後の読みも、開いている接続を使う
  assert.equal(sockets.length, 2);
  assert.equal(sockets[0].open.size, 0, '終わった読みには CLOSE を送る');
});

test('一度に頼むのは8つまで。残りは順番を待ち、画面が待っている読み（queryRelays）は先に頼む', async () => {
  const { Socket, asked, stats, read } = relay((say) => after(20, say, 'EOSE'));
  const reads = kinds(1, 12).map((kind) => read(kind));
  await wait(10);
  assert.deepEqual(asked, kinds(1, 8));
  const urgent = queryRelays([A], [{ kinds: [99] }], { WebSocketImpl: Socket });
  assert.equal(asked.at(-1), 99);
  assert.ok([...(await Promise.all(reads)), await urgent].every((result) => result.reached === 1));
  assert.ok(stats.most <= 10);
});

for (const [name, refuse] of [
  ['CLOSED', (say) => say('CLOSED', 'error: too many subscriptions')],
  ['読みを言わない NOTICE', (say, { socket, sub }) => (socket.open.delete(sub), socket.hear('NOTICE', 'ERROR: too many concurrent REQs'))],
]) {
  test(`読みの数の上限が低いリレー（${name}）：断られた読みは、空いてから頼み直す。落とさない`, async () => {
    const { sockets, read } = relay((say, ask) => (ask.open > 2 ? after(1, () => refuse(say, ask)) : after(15, say, 'EOSE')));
    const results = await Promise.all(kinds(1, 9).map((kind) => read(kind)));
    assert.ok(results.every((result) => result.reached === 1));
    assert.equal(sockets.length, 1);
  });
}

test('一つしか受けないリレーが遅くても、順番を待っているあいだは時間切れにしない（一度だけ延ばす）', async () => {
  const { read } = relay((say, { open }) => (open > 1 ? after(1, say, 'CLOSED', 'blocked: max subscriptions reached') : after(60, say, 'EOSE')));
  const results = await Promise.all(kinds(1, 7).map((kind) => read(kind)));
  assert.ok(results.every((result) => result.reached === 1));
});

test('一つの読みが断られても（CLOSED・認証の求め）、ほかの読みは続ける', async () => {
  const { sockets, read } = relay((say, { kind, socket }) => {
    if (kind === 4) {
      socket.hear('AUTH', 'challenge');
      say('CLOSED', 'auth-required: sign in first');
    } else after(20, say, 'EOSE');
  });
  const [refused, other] = await Promise.all([read(4), read(1)]);
  assert.deepEqual([refused.reached, other.reached], [0, 1]);
  assert.equal(sockets.length, 1);
});

test('返事のない読みは、時間切れで終える。ほかの読みは待たせず、やめた読みには CLOSE を送る', async () => {
  const controller = new AbortController();
  const { sockets, read } = relay((say, { kind }) => kind === 1 && after(20, say, 'EOSE'));
  const quiet = read(2, { timeoutMs: 60 });
  const stopped = read(3, { signal: controller.signal });
  const start = Date.now();
  assert.equal((await read(1)).reached, 1);
  assert.ok(Date.now() - start < 60);
  controller.abort();
  assert.deepEqual([(await quiet).reached, (await stopped).reached], [0, 0]);
  assert.equal(sockets[0].open.size, 0);
  assert.equal(sockets.length, 1);
});

test('頼んでから何も聞こえない接続は、切れているかもしれないので、次の読みは新しくつなぐ', async () => {
  let dead = true;
  const { sockets, read } = relay((say) => dead || say('EOSE'));
  assert.equal((await read(1, { timeoutMs: 30 })).reached, 0);
  dead = false;
  assert.equal((await read(1)).reached, 1);
  assert.deepEqual(sockets.map((socket) => socket.readyState), [3, 1]);
});

test('途中で切れたら、つなぎ直して一度だけ頼み直す。届いていたものは二重にしない。また切れたら、読めなかったことにする', async () => {
  const note = signed(BOB, { content: '一度だけ' });
  for (const [deaths, reached] of [[1, 1], [9, 0]]) {
    let died = 0;
    const { sockets, read } = relay((say, { socket }) => {
      say('EVENT', note);
      if (died >= deaths) say('EOSE');
      else if (!socket.dying) {
        socket.dying = true;
        died += 1;
        setTimeout(() => socket.die(), 5);
      }
    });
    const shown = [];
    const results = await Promise.all([read(1, { onEvents: (events) => shown.push(...events) }), read(1)]);
    assert.deepEqual(results.map((result) => [result.reached, result.events.length]), [[reached, 1], [reached, 1]]);
    assert.equal(shown.length, 1);
    assert.equal(sockets.length, 2);
  }
});

test('つながらないリレーは、時間切れまで待たずに終える。くり返しつながない', async () => {
  let tries = 0;
  class Broken {
    constructor() {
      tries += 1;
      setTimeout(() => (this.onerror?.(), this.onclose?.()), 5);
    }
    close() {}
  }
  const start = Date.now();
  const results = await Promise.all(kinds(1, 3).map((kind) => streamRelays([A], [{ kinds: [kind] }], { WebSocketImpl: Broken })));
  assert.ok(results.every((result) => result.reached === 0));
  assert.ok(Date.now() - start < 1000);
  assert.equal(tries, 1);
});

test('画面に戻ったとき（retireLines）：これからの読みは新しくつなぐ。前の接続の読みは、そのまま終わらせてから閉じる', async () => {
  const { Socket, sockets, read } = relay((say) => after(30, say, 'EOSE'));
  const before = read(1);
  await wait(10);
  retireLines(Socket);
  const next = read(2);
  assert.deepEqual([(await before).reached, (await next).reached], [1, 1]);
  assert.deepEqual(sockets.map((socket) => socket.readyState), [3, 1]);
});
