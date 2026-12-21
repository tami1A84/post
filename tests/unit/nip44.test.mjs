// NIP-44 v2 の公式のテストベクター（https://github.com/paulmillr/nip44 の nip44.vectors.json を、そのまま fixtures に置いた）。
// 手で写さない。有効なものは同じ結果になり、無効なものは必ず例外になる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  conversationKey,
  messageKeys,
  nip44Decrypt,
  nip44DecryptWithKey,
  nip44Encrypt,
  nip44EncryptWithKey,
  paddedLength,
} from '../../app/nip44.js';
import { publicKeyOf } from '../../app/local-sign.js';

const vectors = JSON.parse(readFileSync(new URL('./fixtures/nip44.vectors.json', import.meta.url), 'utf8')).v2;
const bytes = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (data) => Buffer.from(data).toString('hex');
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

test('NIP-44：会話の鍵（ECDH と HKDF-extract）は、公式のベクターと同じ', () => {
  for (const v of vectors.valid.get_conversation_key) {
    assert.equal(hex(conversationKey(v.sec1, v.pub2)), v.conversation_key);
  }
});

test('NIP-44：1 通ごとの鍵（HKDF-expand）は、公式のベクターと同じ', () => {
  const { conversation_key: key, keys } = vectors.valid.get_message_keys;
  for (const v of keys) {
    const derived = messageKeys(bytes(key), bytes(v.nonce));
    assert.equal(hex(derived.chachaKey), v.chacha_key);
    assert.equal(hex(derived.chachaNonce), v.chacha_nonce);
    assert.equal(hex(derived.hmacKey), v.hmac_key);
  }
});

test('NIP-44：詰め物の長さは、公式の表と同じ', () => {
  for (const [length, padded] of vectors.valid.calc_padded_len) {
    assert.equal(paddedLength(length), padded, `length ${length}`);
  }
});

test('NIP-44：暗号化と復号は、公式のベクターと同じ（短い平文）', async () => {
  for (const v of vectors.valid.encrypt_decrypt) {
    assert.equal(hex(conversationKey(v.sec1, publicKeyOf(v.sec2))), v.conversation_key);
    assert.equal(nip44EncryptWithKey(bytes(v.conversation_key), v.plaintext, bytes(v.nonce)), v.payload);
    assert.equal(nip44DecryptWithKey(bytes(v.conversation_key), v.payload), v.plaintext);
  }
});

test('NIP-44：長い平文（同じ文字を 65535 回など）も、公式のベクターと同じ', () => {
  for (const v of vectors.valid.encrypt_decrypt_long_msg) {
    const plaintext = v.pattern.repeat(v.repeat);
    assert.equal(sha256Hex(plaintext), v.plaintext_sha256);
    const payload = nip44EncryptWithKey(bytes(v.conversation_key), plaintext, bytes(v.nonce));
    assert.equal(sha256Hex(payload), v.payload_sha256);
    assert.equal(nip44DecryptWithKey(bytes(v.conversation_key), payload), plaintext);
  }
});

test('NIP-44：公式の無効なベクターは、どれも例外になる（長さ、鍵、版、改ざん、詰め物）', () => {
  for (const length of vectors.invalid.encrypt_msg_lengths) {
    assert.throws(() => nip44EncryptWithKey(bytes('11'.repeat(32)), 'x'.repeat(length), bytes('22'.repeat(32))));
  }
  for (const v of vectors.invalid.get_conversation_key) {
    assert.throws(() => conversationKey(v.sec1, v.pub2), undefined, v.note);
  }
  for (const v of vectors.invalid.decrypt) {
    assert.throws(() => nip44DecryptWithKey(bytes(v.conversation_key), v.payload), undefined, v.note);
  }
});

test('NIP-44：送った相手は読める（公開鍵の組から、どちらの側でも）。毎回 nonce が違うので、暗号文も違う', async () => {
  const alice = '0'.repeat(62) + '0a';
  const bob = '0'.repeat(62) + '0b';
  const first = await nip44Encrypt(alice, publicKeyOf(bob), 'こんにちは');
  const second = await nip44Encrypt(alice, publicKeyOf(bob), 'こんにちは');
  assert.notEqual(first, second);
  assert.equal(await nip44Decrypt(bob, publicKeyOf(alice), first), 'こんにちは');
  assert.equal(await nip44Decrypt(alice, publicKeyOf(bob), second), 'こんにちは');
});
