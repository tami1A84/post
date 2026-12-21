import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nip04Decrypt, nip04Encrypt } from '../../app/nip04.js';
import { publicKeyOf } from '../../app/local-sign.js';

const alice = '0'.repeat(62) + '0b';
const bob = '0'.repeat(62) + '0c';
const eve = '0'.repeat(62) + '0d';

test('NIP-04：相手の公開鍵と自分の秘密鍵で暗号化し、相手は同じ鍵で読める（日本語も）', async () => {
  const text = '{"method":"pay_invoice","memo":"ランチ代 ☕"}';
  const payload = await nip04Encrypt(alice, publicKeyOf(bob), text);
  assert.match(payload, /^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(await nip04Decrypt(bob, publicKeyOf(alice), payload), text);
});

test('NIP-04：鍵が違う人は読めない（例外になる）', async () => {
  const payload = await nip04Encrypt(alice, publicKeyOf(bob), 'secret text');
  await assert.rejects(nip04Decrypt(eve, publicKeyOf(alice), payload));
});

test('NIP-04：形が合わない暗号文は例外になる', async () => {
  await assert.rejects(nip04Decrypt(bob, publicKeyOf(alice), 'not-a-payload'), /nip04-format/);
  await assert.rejects(nip04Decrypt(bob, publicKeyOf(alice), undefined), /nip04-format/);
});

test('NIP-04：同じ文でも、毎回違う暗号文になる（iv が毎回変わる）', async () => {
  const one = await nip04Encrypt(alice, publicKeyOf(bob), 'same');
  const two = await nip04Encrypt(alice, publicKeyOf(bob), 'same');
  assert.notEqual(one, two);
});
