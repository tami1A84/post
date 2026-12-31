import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directionBetween, parseRoute } from '../../app/router.js';
import { matchesFilter, normalizeRelayUrl } from '../../app/relay.js';
import { parentRefOf, replyTagsFor } from '../../app/nip10.js';
import { canCreatePasskey } from '../../app/origin.js';
import { parseAddress, fetchNip05, checkNip05, forgetNip05 } from '../../app/nip05.js';
import { neventFromHex } from '../../app/bech32.js';
import { ALICE, BOB, signed } from './helpers.mjs';

const ID = 'e'.repeat(64);

test('経路：受信・メールボックス・箱・人・投稿を読む', () => {
  assert.deepEqual(parseRoute('#/welcome'), { name: 'welcome' });
  assert.deepEqual(parseRoute('#/mailboxes'), { name: 'mailboxes' });
  assert.deepEqual(parseRoute('#/box/vip'), { name: 'box', box: 'vip' });
  assert.deepEqual(parseRoute('#/inbox'), { name: 'box', box: 'inbox' });
  assert.deepEqual(parseRoute(`#/person/${BOB.pubkey}`), { name: 'person', pubkey: BOB.pubkey });
  // 連絡先から：その人へのメンションを入れた新規ポストを開く（issue #20）
  assert.deepEqual(parseRoute(`#/person/${BOB.pubkey}/compose`), { name: 'person', pubkey: BOB.pubkey, compose: true });
  assert.deepEqual(parseRoute(`#/person/${BOB.pubkey}/other`), { name: 'notFound' });
  assert.deepEqual(parseRoute('#/person/npub1x/compose'), { name: 'notFound' });
  assert.deepEqual(parseRoute(`#/e/${neventFromHex(ID, { author: BOB.pubkey, kind: 1 })}`), { name: 'note', id: ID });
  assert.deepEqual(parseRoute(`#/e/${ID}`), { name: 'note', id: ID });
  assert.deepEqual(parseRoute('#/box/nope'), { name: 'notFound' });
  assert.deepEqual(parseRoute('#/e/npub1xyz'), { name: 'notFound' });
  assert.deepEqual(parseRoute(''), { name: 'root' });
});

test('画面の向き：深い画面へは進む（押し出す）、浅い画面へは戻る', () => {
  assert.equal(directionBetween({ name: 'mailboxes' }, { name: 'box', box: 'inbox' }), 'forward');
  assert.equal(directionBetween({ name: 'box', box: 'inbox' }, { name: 'mailboxes' }), 'back');
  assert.equal(directionBetween({ name: 'box', box: 'inbox' }, { name: 'note', id: ID }), 'forward');
  assert.equal(directionBetween(null, { name: 'box', box: 'inbox' }), 'init');
});

test('リレーの URL は wss だけ通す（認証情報つき、ws、https は捨てる）', () => {
  assert.equal(normalizeRelayUrl('wss://relay.example'), 'wss://relay.example/');
  assert.equal(normalizeRelayUrl('ws://relay.example'), null);
  assert.equal(normalizeRelayUrl('https://relay.example'), null);
  assert.equal(normalizeRelayUrl('wss://user:pw@relay.example'), null);
  assert.equal(normalizeRelayUrl('not a url'), null);
});

test('リレーからの応答は、頼んだ条件（ids・kinds・authors・時刻・タグ）に合うものだけ残す', () => {
  const event = signed(BOB, { kind: 7, tags: [['e', ID]], created_at: 100 });
  assert.equal(matchesFilter({ kinds: [7], authors: [BOB.pubkey] }, event), true);
  assert.equal(matchesFilter({ kinds: [1] }, event), false);
  assert.equal(matchesFilter({ since: 200 }, event), false);
  assert.equal(matchesFilter({ '#e': [ID] }, event), true);
  assert.equal(matchesFilter({ '#e': ['f'.repeat(64)] }, event), false);
});

test('返信のタグ：親の root を引き継ぎ、親そのものを reply にする（NIP-10）', () => {
  const root = { id: 'a'.repeat(64), pubkey: ALICE.pubkey, tags: [] };
  const middle = signed(BOB, { tags: [['e', root.id, '', 'root']], content: '途中' });
  const parent = { id: middle.id, pubkey: BOB.pubkey, tags: middle.tags };
  assert.deepEqual(parentRefOf(middle), { rootId: root.id, replyId: root.id });
  const tags = replyTagsFor(parent);
  assert.deepEqual(tags.filter((tag) => tag[0] === 'e'), [['e', root.id, '', 'root'], ['e', parent.id, '', 'reply']]);
  assert.ok(tags.some((tag) => tag[0] === 'p' && tag[1] === BOB.pubkey));
});

test('返信の印：引用やメンションとして指した投稿は、返信先にしない', () => {
  const quoted = 'a'.repeat(64);
  const parent = 'b'.repeat(64);
  const refOf = (...tags) => parentRefOf({ tags });
  const none = { rootId: null, replyId: null };
  assert.deepEqual(refOf(['p', ALICE.pubkey]), none);
  assert.deepEqual(refOf(['q', quoted]), none);
  assert.deepEqual(refOf(['e', quoted, '', 'mention']), none);
  assert.deepEqual(refOf(['e', quoted], ['q', quoted]), none);
  // 印のない古い返信は、今までどおり。引用が混ざっていても、返信先は変わらない
  assert.deepEqual(refOf(['e', parent]), { rootId: parent, replyId: parent });
  assert.deepEqual(refOf(['e', parent], ['e', quoted, '', 'mention']), { rootId: parent, replyId: parent });
  // 引用した投稿に返信すると、その投稿が会話の根になる（引用元の会話には入らない）
  const quote = signed(BOB, { content: '引用', tags: [['e', quoted, '', 'mention']] });
  assert.deepEqual(replyTagsFor(quote), [['e', quote.id, '', 'root'], ['p', BOB.pubkey]]);
});

test('パスキーを作ってよいのは localhost と、本番のドメイン（www.npost.xyz）だけ', () => {
  assert.equal(canCreatePasskey('localhost'), true);
  assert.equal(canCreatePasskey('www.npost.xyz'), true);
  assert.equal(canCreatePasskey('npost.xyz'), false);
  assert.equal(canCreatePasskey('post-azure-iota.vercel.app'), false);
  assert.equal(canCreatePasskey('192.168.1.5'), false);
  assert.equal(canCreatePasskey('example.com'), false);
  assert.equal(canCreatePasskey('x.npost.xyz'), false);
});

test('確認済みアドレス：name@domain だけを通す。名前は小文字にする', () => {
  assert.deepEqual(parseAddress('Sakura@Example.JP'), { name: 'sakura', domain: 'example.jp' });
  assert.equal(parseAddress('no-at-sign'), null);
  assert.equal(parseAddress('a@localhost'), null);
});

test('NIP-05：公開のファイルに、同じ公開鍵があれば確認できる。取得に失敗したら確認できない', async () => {
  const pubkey = BOB.pubkey;
  const good = async (url) => {
    assert.equal(url, 'https://example.jp/.well-known/nostr.json?name=sakura');
    return { ok: true, json: async () => ({ names: { sakura: pubkey } }) };
  };
  assert.equal(await fetchNip05(pubkey, 'sakura@example.jp', good), true);
  const other = async () => ({ ok: true, json: async () => ({ names: { sakura: 'f'.repeat(64) } }) });
  assert.equal(await fetchNip05(pubkey, 'sakura@example.jp', other), false);
  const broken = async () => {
    throw new Error('offline');
  };
  assert.equal(await fetchNip05(pubkey, 'sakura@example.jp', broken), false);
});

test('NIP-05：確認が終わるまでは出さず、終わったら結果を知らせて、次からは覚えている', async () => {
  forgetNip05();
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ names: { x: BOB.pubkey } }) });
  try {
    let answer = null;
    assert.equal(checkNip05(BOB.pubkey, 'x@ok.example', (ok) => (answer = ok)), false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(answer, true);
    assert.equal(checkNip05(BOB.pubkey, 'x@ok.example'), true);
  } finally {
    globalThis.fetch = original;
    forgetNip05();
  }
});
