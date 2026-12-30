// 読みと書き込みに使うリレーの決め方（relay-list.js）。インデクサーは、読みにも書き込みにも使わない（オーナーの決定、2026-12-19）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INDEXER_RELAY, INDEXER_RELAYS, fetchRelayList, readUrlsOf, relaysFor, writeUrlsOf } from '../../app/relay-list.js';
import { retireLines } from '../../app/sockets.js';
import { ALICE, signed } from './helpers.mjs';

test('読みには、ご自身の読み込み用リレーと yabu.me を使う。インデクサーは使わない', () => {
  const urls = readUrlsOf({ read: ['wss://relay.example.test', INDEXER_RELAY], write: ['wss://write.example.test'] });
  assert.deepEqual(urls, ['wss://relay.example.test/', 'wss://yabu.me/']);
});

test('書き込みには、ご自身の書き込み用リレーと yabu.me を使う。インデクサーには送らない', () => {
  const urls = writeUrlsOf({ read: ['wss://read.example.test'], write: ['wss://write.example.test', INDEXER_RELAY] });
  assert.deepEqual(urls, ['wss://write.example.test/', 'wss://yabu.me/']);
});

test('関係リストがないときは、読みも書きも yabu.me だけ', () => {
  assert.deepEqual(readUrlsOf(undefined), ['wss://yabu.me/']);
  assert.deepEqual(writeUrlsOf({ read: [], write: [] }), ['wss://yabu.me/']);
});

// 5か所の調べ先の代わり。answers は、ホスト名 → { events, delay, silent, broken }。書いていない先は、空で返事をする
function indexers(answers) {
  const sockets = [];
  class Socket {
    constructor(url) {
      this.host = new URL(url).hostname;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      setTimeout(() => {
        if (answers[this.host]?.broken) return this.onerror?.();
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(text) {
      const [type, sub] = JSON.parse(text);
      this.sent.push(type);
      const { events = [], delay = 0, silent = false } = answers[this.host] ?? {};
      if (type !== 'REQ' || silent) return;
      setTimeout(() => {
        for (const event of events) this.onmessage?.({ data: JSON.stringify(['EVENT', sub, event]) });
        this.onmessage?.({ data: JSON.stringify(['EOSE', sub]) });
      }, delay);
    }
    close() {
      this.readyState = 3;
    }
  }
  return { Socket, sockets };
}
const listAt = (created_at, url) => signed(ALICE, { kind: 10002, tags: [['r', url]], created_at });

test('調べ先は、ほかの7つのアプリと同じ5か所', () => {
  assert.deepEqual(INDEXER_RELAYS, [
    'wss://directory.yabu.me',
    'wss://yabu.me',
    'wss://purplepag.es',
    'wss://user.kindpag.es',
    'wss://indexer.coracle.social',
  ]);
});

test('directory.yabu.me が返事をしなくても、ほかの調べ先の一覧を使い、時間切れまで待たない。調べ先には何も書かない', async () => {
  const { Socket, sockets } = indexers({ 'directory.yabu.me': { silent: true }, 'purplepag.es': { events: [listAt(100, 'wss://a.example.test')] } });
  const start = Date.now();
  const list = await fetchRelayList(ALICE.pubkey, { WebSocketImpl: Socket });
  assert.deepEqual(list?.write, ['wss://a.example.test/']);
  assert.ok(Date.now() - start < 1000, `${Date.now() - start}ms`);
  retireLines(Socket); // 読みが残っていなければ、ここで閉じる
  assert.ok(sockets.every((socket) => socket.readyState === 3), '返事のない読みも、残さない');
  assert.ok(sockets.every((socket) => socket.sent.every((type) => type === 'REQ' || type === 'CLOSE')));
});

test('directory.yabu.me と yabu.me につながらなくても、ほかの調べ先の一覧を使う', async () => {
  const { Socket } = indexers({ 'directory.yabu.me': { broken: true }, 'yabu.me': { broken: true }, 'user.kindpag.es': { events: [listAt(100, 'wss://a.example.test')] } });
  assert.deepEqual((await fetchRelayList(ALICE.pubkey, { WebSocketImpl: Socket }))?.write, ['wss://a.example.test/']);
});

test('調べ先ごとに版が違えば、いちばん新しいものを使う', async () => {
  const { Socket } = indexers({
    'directory.yabu.me': { events: [listAt(100, 'wss://old.example.test')] },
    'yabu.me': { events: [listAt(200, 'wss://older.example.test')] },
    'indexer.coracle.social': { events: [listAt(300, 'wss://new.example.test')] },
  });
  assert.deepEqual((await fetchRelayList(ALICE.pubkey, { WebSocketImpl: Socket })).write, ['wss://new.example.test/']);
});

test('書く前の読み（careful）は、古い一覧が先に届いても、遅れて届く新しい一覧を待つ', async () => {
  const { Socket } = indexers({
    'yabu.me': { events: [listAt(100, 'wss://old.example.test')] },
    'directory.yabu.me': { events: [listAt(200, 'wss://new.example.test')], delay: 700 },
    'purplepag.es': { silent: true },
  });
  assert.deepEqual((await relaysFor(ALICE.pubkey, { WebSocketImpl: Socket })).write, ['wss://old.example.test/']);
  assert.deepEqual((await relaysFor(ALICE.pubkey, { careful: true, WebSocketImpl: Socket })).write, ['wss://new.example.test/']);
});
