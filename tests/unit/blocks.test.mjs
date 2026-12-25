// ブロックの一覧（blocks.js と write.js の writeBlocks）。NIP-44 の本物の暗号で、自分だけが読める部分に入ることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlockBook, blockedPeople, changeBlocks, emptyBlocks, needsOpening, parseBlocks, parsePrivate, takeEvent, withOpened } from '../../app/blocks.js';
import { KIND, writeBlocks } from '../../app/write.js';
import { nip44Decrypt, nip44Encrypt } from '../../app/nip44.js';
import { ALICE, BOB, CAROL, keyFrom, signed } from './helpers.mjs';

const NOW = 1_700_000_100;
const DAVE = keyFrom('4'.repeat(64));
const URLS = ['wss://a.example', 'wss://b.example'];
const seal = (text) => nip44Encrypt(ALICE.seedHex, ALICE.pubkey, text);
const open = (payload) => nip44Decrypt(ALICE.seedHex, ALICE.pubkey, payload);
const listOf = (tags, content = '', created_at = NOW - 10) => signed(ALICE, { kind: KIND.blocks, tags, content, created_at });

function depsWith({ events = [], reached = 2 }, sent = []) {
  return {
    query: async () => ({ events, reached }),
    sign: async (template) => signed(ALICE, template),
    publish: async (event) => {
      sent.push(event);
      return { accepted: ['wss://a.example'], rejected: [] };
    },
    open,
    seal,
    now: () => NOW,
  };
}

test('ブロックした人は、暗号化した部分にだけ入る。公開のタグと、知らないタグは残す', async () => {
  const latest = listOf([['p', BOB.pubkey], ['t', 'spoiler']], await seal(JSON.stringify([['word', 'ネタバレ'], ['p', CAROL.pubkey]])));
  const sent = [];
  const result = await writeBlocks({ author: ALICE.pubkey, urls: URLS, add: [DAVE.pubkey] }, depsWith({ events: [latest] }, sent));
  assert.equal(result.ok, true);
  assert.deepEqual(sent[0].tags, latest.tags);
  assert.equal(JSON.stringify(sent[0]).includes(DAVE.pubkey), false);
  assert.deepEqual(JSON.parse(await open(sent[0].content)), [['word', 'ネタバレ'], ['p', CAROL.pubkey], ['p', DAVE.pubkey]]);
  assert.equal(result.plain, await open(sent[0].content));
});

test('解除は、公開の部分と暗号化した部分の両方から外す。だれもいなくなれば、暗号化した部分は空にする', async () => {
  const latest = listOf([['p', BOB.pubkey]], await seal(JSON.stringify([['p', BOB.pubkey]])));
  const sent = [];
  await writeBlocks({ author: ALICE.pubkey, urls: URLS, remove: [BOB.pubkey] }, depsWith({ events: [latest] }, sent));
  assert.deepEqual(sent[0].tags, []);
  assert.equal(sent[0].content, '');
  assert.ok(sent[0].created_at > latest.created_at);
});

test('公開の部分にもういる人をブロックしても、送らない', async () => {
  const sent = [];
  const result = await writeBlocks({ author: ALICE.pubkey, urls: URLS, add: [BOB.pubkey] }, depsWith({ events: [listOf([['p', BOB.pubkey]])] }, sent));
  assert.deepEqual([result.ok, result.changed, sent.length], [true, false, 0]);
});

test('読めない・半分以上のリレーが答えずに見つからない・古い版しか返らないときは、書かない', async () => {
  const older = listOf([['p', BOB.pubkey]]);
  const known = listOf([['p', BOB.pubkey], ['p', CAROL.pubkey]], '', NOW - 1);
  const attempt = async (reply, extra = {}) => {
    const sent = [];
    const result = await writeBlocks({ author: ALICE.pubkey, urls: URLS, add: [DAVE.pubkey], ...extra }, depsWith(reply, sent));
    assert.equal(sent.length, 0);
    return result.reason;
  };
  assert.equal(await attempt({ reached: 0 }), 'no-read');
  assert.equal(await attempt({ reached: 1 }), 'no-read');
  assert.equal(await attempt({ events: [older] }, { known }), 'no-read');
  assert.equal(await attempt({ events: [] }, { known }), 'no-read');
});

test('暗号化した部分を開けないときは、書かない（ほかの人の項目を消さないため）', async () => {
  for (const content of ['壊れた中身', await seal('{"p":1}')]) {
    const sent = [];
    const result = await writeBlocks({ author: ALICE.pubkey, urls: URLS, add: [DAVE.pubkey] }, depsWith({ events: [listOf([], content)] }, sent));
    assert.deepEqual([result.reason, sent.length], ['no-open', 0]);
  }
});

test('初めてのブロックは、新しい一覧を作る', async () => {
  const sent = [];
  await writeBlocks({ author: ALICE.pubkey, urls: URLS, add: [BOB.pubkey] }, depsWith({}, sent));
  assert.deepEqual(sent[0].tags, []);
  assert.deepEqual(parsePrivate(await open(sent[0].content)), [['p', BOB.pubkey]]);
});

test('一覧：新しい版だけを受け取り、開くまでは前に開いた人も隠したままにする', async () => {
  const first = listOf([['p', BOB.pubkey]], 'sealed-1', NOW);
  let list = takeEvent(emptyBlocks(), first, ALICE.pubkey);
  assert.equal(needsOpening(list), true);
  list = withOpened(list, 'sealed-1', [['p', CAROL.pubkey]]);
  assert.equal(needsOpening(list), false);
  assert.deepEqual([...blockedPeople(list)], [BOB.pubkey, CAROL.pubkey]);
  assert.equal(takeEvent(list, listOf([], '', NOW - 1), ALICE.pubkey), list);
  assert.equal(takeEvent(list, signed(BOB, { kind: KIND.blocks, created_at: NOW + 9 }), ALICE.pubkey), list);
  const next = takeEvent(list, listOf([], 'sealed-2', NOW + 1), ALICE.pubkey);
  assert.equal(needsOpening(next), true);
  assert.deepEqual([...blockedPeople(next)], [CAROL.pubkey]);
  assert.equal(needsOpening(takeEvent(list, listOf([['t', 'x']], 'sealed-1', NOW + 1), ALICE.pubkey)), false); // 公開の部分だけの変更
  assert.deepEqual([...blockedPeople(takeEvent(list, listOf([], '', NOW + 1), ALICE.pubkey))], []);
});

test('端末に残したものが壊れていても、空の一覧から始める', () => {
  for (const text of [null, '', '[]', 'null', '{"open":[1],"hidden":"x"}']) assert.deepEqual([...blockedPeople(parseBlocks(text))], []);
});

test('変えるところがなければ、下書きは作らない', () => {
  assert.equal(changeBlocks(null, [], { remove: [BOB.pubkey] }, NOW), null);
  assert.equal(changeBlocks(null, [['p', BOB.pubkey]], { add: [BOB.pubkey] }, NOW), null);
});

// 画面に触れたとき（pointerup）に、一度だけ鍵を求める
function browser() {
  const saved = new Map();
  let touch = null;
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
  globalThis.window = { addEventListener: (_, fn) => (touch = fn) };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { saved, tap: () => (touch?.(), (touch = null), settle()), waiting: () => touch !== null };
}

test('一覧が変わったら、次に触れたときに1回だけ開く。次の起動では、開き直さない', async () => {
  const page = browser();
  let opens = 0;
  let changes = 0;
  const make = () => new BlockBook('test', (p) => (opens++, open(p)), () => changes++);
  const event = listOf([['p', ALICE.pubkey]], await seal(JSON.stringify([['p', BOB.pubkey]])));
  const book = make();
  book.start(ALICE.pubkey);
  assert.equal(page.waiting(), false);
  book.take([event]);
  assert.equal(opens, 0);
  await page.tap();
  assert.deepEqual([opens, changes, [...book.people]], [1, 1, [BOB.pubkey]]); // 自分は隠さない
  const again = make();
  again.start(ALICE.pubkey);
  again.take([event]);
  assert.deepEqual([opens, page.waiting(), again.has(BOB.pubkey)], [1, false, true]);
  again.take([]); // 読めなかったときは、前の一覧のまま
  assert.equal(again.has(BOB.pubkey), true);
  again.forget(ALICE.pubkey);
  assert.deepEqual([page.saved.size, again.has(BOB.pubkey)], [0, false]);
});

test('Face ID を閉じたら、一覧がまた変わるまで求めない。壊れた中身も、繰り返し求めない', async () => {
  const page = browser();
  let opens = 0;
  const cancel = Object.assign(new Error('closed'), { name: 'NotAllowedError' });
  const book = new BlockBook('test', async () => (opens++, Promise.reject(cancel)), () => {});
  book.start(ALICE.pubkey);
  book.take([listOf([], 'sealed-1', NOW)]);
  await page.tap();
  assert.deepEqual([opens, book.locked, page.waiting()], [1, true, false]);
  book.take([listOf([['t', 'x']], 'sealed-1', NOW + 1)]);
  assert.equal(page.waiting(), false);
  book.take([listOf([], 'sealed-2', NOW + 2)]);
  assert.equal(page.waiting(), true);
  await assert.rejects(book.open(), cancel);
  const broken = new BlockBook('test2', async () => 'not json', () => {});
  broken.start(ALICE.pubkey);
  broken.take([listOf([['p', BOB.pubkey]], 'sealed-3', NOW)]);
  await broken.open();
  assert.deepEqual([broken.locked, broken.has(BOB.pubkey)], [false, true]);
});
