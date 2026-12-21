import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetNwcUri, loadNwcUri, nwcStatus, saveNwcUri } from '../../app/nwc-store.js';
import { NwcError } from '../../app/nwc.js';
import { publicKeyOf } from '../../app/local-sign.js';

const ME = publicKeyOf('0'.repeat(62) + '21');
const OTHER = publicKeyOf('0'.repeat(62) + '22');
const WALLET = publicKeyOf('0'.repeat(62) + '23');
const SECRET = 'cd'.repeat(32);
const URI = `nostr+walletconnect://${WALLET}?relay=${encodeURIComponent('wss://nwc.example.com/relay')}&secret=${SECRET}`;

// localStorage の代わり。getItem・setItem・removeItem だけ持つ
class MemoryStorage {
  constructor() {
    this.items = new Map();
  }
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    this.items.set(key, String(value));
  }
  removeItem(key) {
    this.items.delete(key);
  }
}

test('保存して読み直せる（前後の空白は外す）', () => {
  const storage = new MemoryStorage();
  saveNwcUri(ME, `  ${URI}\n`, storage);
  assert.equal(loadNwcUri(ME, storage), URI);
});

test('形が違う接続情報は保存しない（invalid-uri）', () => {
  const storage = new MemoryStorage();
  assert.throws(
    () => saveNwcUri(ME, 'https://example.com/not-a-wallet', storage),
    (error) => error instanceof NwcError && error.code === 'invalid-uri',
  );
  assert.equal(storage.items.size, 0);
});

test('保存できないときは save-failed で、何も残さない', () => {
  const storage = new MemoryStorage();
  storage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  assert.throws(
    () => saveNwcUri(ME, URI, storage),
    (error) => error instanceof NwcError && error.code === 'save-failed',
  );
  assert.equal(storage.items.size, 0);
});

test('接続情報は人ごとに分かれ、ほかの人の分は読めない', () => {
  const storage = new MemoryStorage();
  saveNwcUri(ME, URI, storage);
  assert.equal(loadNwcUri(OTHER, storage), null);
  assert.ok(storage.items.has(`post.nwc.${ME}`));
});

test('外すと、読めなくなる', () => {
  const storage = new MemoryStorage();
  saveNwcUri(ME, URI, storage);
  forgetNwcUri(ME, storage);
  assert.equal(loadNwcUri(ME, storage), null);
  assert.deepEqual(nwcStatus(ME, storage), { connected: false, host: null });
});

test('壊れた値は、使わずに null にする', () => {
  const storage = new MemoryStorage();
  storage.setItem(`post.nwc.${ME}`, 'garbage');
  assert.equal(loadNwcUri(ME, storage), null);
  assert.deepEqual(nwcStatus(ME, storage), { connected: false, host: null });
});

test('読めない保存先では、null として扱い、例外を外へ出さない', () => {
  const storage = new MemoryStorage();
  storage.getItem = () => {
    throw new Error('SecurityError');
  };
  assert.equal(loadNwcUri(ME, storage), null);
});

test('画面に出す状態はホスト名だけで、秘密を含まない', () => {
  const storage = new MemoryStorage();
  saveNwcUri(ME, URI, storage);
  const status = nwcStatus(ME, storage);
  assert.deepEqual(status, { connected: true, host: 'nwc.example.com' });
  assert.equal(JSON.stringify(status).includes(SECRET), false);
  assert.equal(JSON.stringify(status).includes(WALLET), false);
});
