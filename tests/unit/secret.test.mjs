import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSecret } from '../../app/secret.js';
import { parseBackup } from '../../app/backup.js';
import { nsecFromHex } from '../../app/bech32.js';
import { ALICE } from './helpers.mjs';

const SEED = '1'.repeat(64);

test('秘密鍵：nsec と 64 文字の16進を読み、公開鍵を導く。それ以外は null', () => {
  const fromHex = parseSecret(SEED);
  assert.equal(fromHex.pubkey, ALICE.pubkey);
  assert.equal(fromHex.bytes.length, 32);
  const fromNsec = parseSecret(nsecFromHex(SEED));
  assert.equal(fromNsec.pubkey, ALICE.pubkey);
  assert.equal(parseSecret('hello'), null);
  assert.equal(parseSecret('0'.repeat(64)), null);
  assert.equal(parseSecret(''), null);
});

test('バックアップ：形が違うファイルは、format のエラーにする', () => {
  assert.equal(parseBackup('not json', 'cred').error, 'format');
  assert.equal(parseBackup('{"unexpected":true}', 'cred').error, 'format');
});

test('バックアップ：パスキーを渡すときは同じパスキーのものだけ、渡さないとき（バックアップのファイルで入る）はパスキーを問わない', () => {
  const info = JSON.stringify({ credentialId: 'ab'.repeat(16), pubkey: ALICE.pubkey, salt: '6e6f7374722d70776b' });
  assert.equal(parseBackup(info, 'ab'.repeat(16)).keyInfo.pubkey, ALICE.pubkey);
  assert.equal(parseBackup(info, 'cd'.repeat(16)).error, 'credential');
  assert.equal(parseBackup(info).keyInfo.pubkey, ALICE.pubkey);
  assert.equal(parseBackup('not json').error, 'format');
});
