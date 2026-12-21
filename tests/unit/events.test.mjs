import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressOf, isHex64, isValidEvent, isWellFormed, isNewer, newest, parseAddress, tagValues, lastTagValue } from '../../app/events.js';
import { ALICE, signed } from './helpers.mjs';

test('署名の合うイベントだけ、確かな形とみなす', () => {
  const event = signed(ALICE, { content: 'こんにちは' });
  assert.equal(isWellFormed(event), true);
  assert.equal(isValidEvent(event), true);
});

test('内容を書き換えると、id が合わなくなり、確かめに通らない', () => {
  const event = { ...signed(ALICE, { content: 'もとの内容' }), content: '書き換えた内容' };
  assert.equal(isWellFormed(event), false);
  assert.equal(isValidEvent(event), false);
});

test('id は合っていても、署名が別の鍵のものなら通らない', () => {
  const event = signed(ALICE, { content: 'x' });
  const forged = { ...event, sig: signed({ ...ALICE, pubkey: ALICE.pubkey }, { content: 'y' }).sig };
  assert.equal(isValidEvent(forged), false);
});

test('形が違うもの（空・配列・文字列の種類）は通らない', () => {
  assert.equal(isWellFormed(null), false);
  assert.equal(isWellFormed({ ...signed(ALICE), kind: '1' }), false);
  assert.equal(isWellFormed({ ...signed(ALICE), tags: [['e', 1]] }), false);
  assert.equal(isWellFormed({ ...signed(ALICE), pubkey: 'XYZ' }), false);
});

test('64文字の小文字の16進だけを、鍵・id として通す', () => {
  assert.equal(isHex64('a'.repeat(64)), true);
  assert.equal(isHex64('A'.repeat(64)), false);
  assert.equal(isHex64('a'.repeat(63)), false);
  assert.equal(isHex64(undefined), false);
});

test('新しい方が勝つ（作った時刻で比べる）', () => {
  const older = signed(ALICE, { content: 'a', created_at: 100 });
  const newer = signed(ALICE, { content: 'b', created_at: 200 });
  assert.equal(isNewer(newer, older), true);
  assert.equal(isNewer(older, newer), false);
  assert.equal(newest([older, newer]).content, 'b');
});

test('タグの値を取り出す（同じ名前の、すべてと最後の一つ）', () => {
  const event = signed(ALICE, { tags: [['e', 'aa'], ['p', 'bb'], ['e', 'cc']] });
  assert.deepEqual(tagValues(event, 'e'), ['aa', 'cc']);
  assert.equal(lastTagValue(event, 'e'), 'cc');
  assert.equal(lastTagValue(event, 'x'), null);
});

test('住所（a タグと同じ形：種類:公開鍵:d）は、作ってから読み直せる。d が無ければ空、形が違えば読まない', () => {
  const pubkey = 'b'.repeat(64);
  const set = { kind: 30030, pubkey, tags: [['d', 'cats:and:more']] };
  assert.equal(addressOf(set), `30030:${pubkey}:cats:and:more`);
  assert.deepEqual(parseAddress(addressOf(set)), { kind: 30030, pubkey, d: 'cats:and:more' });
  assert.equal(addressOf({ kind: 30030, pubkey, tags: [] }), `30030:${pubkey}:`);
  assert.equal(parseAddress('30030:short:cats'), null);
  assert.equal(parseAddress(undefined), null);
});
