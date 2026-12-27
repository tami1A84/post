// 鍵の確認（WebAuthn）が重ならないこと（passkey.js）。ブラウザは、確認が進んでいるあいだの2つ目を断る。ここでは、それを真似る。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { NosskeyManager } from '../../app/vendor/nostr.js';
import { BlockBook } from '../../app/blocks.js';
import { buildNoteTemplate, writeSigned } from '../../app/write.js';

const ID = new Uint8Array(16).fill(5);
const answers = []; // 次の確認の結果。'ok' か 'cancel'
const asked = []; // 出した確認の結果。重なって断られたものは 'refused'
let showing = false;

async function get({ publicKey }) {
  if (showing) {
    asked.push('refused');
    throw new DOMException('A request is already pending.', 'OperationError');
  }
  showing = true;
  await new Promise((resolve) => setTimeout(resolve, 5));
  showing = false;
  const answer = answers.shift() ?? 'ok';
  asked.push(answer);
  if (answer === 'cancel') throw new DOMException('The operation was not allowed.', 'NotAllowedError');
  const first = await crypto.subtle.digest('SHA-256', new Uint8Array(publicKey.extensions.prf.eval.first));
  return { rawId: ID.buffer, getClientExtensionResults: () => ({ prf: { results: { first } } }) };
}

const store = new Map();
const touches = [];
const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
put('localStorage', {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
});
put('location', { hostname: 'post.atwig.xyz', origin: 'https://post.atwig.xyz' });
put('navigator', { credentials: { get } });
put('window', { addEventListener: (type, fn) => touches.push(fn) });

// パスキーから鍵を作り、ブロックの一覧（自分だけに見える部分がある）を用意する
const setup = new NosskeyManager({ storageOptions: { enabled: false } });
const info = await setup.createNostrKey(ID);
setup.setCurrentKeyInfo(info);
const sealed = await setup.nip44Encrypt(info.pubkey, JSON.stringify([['p', 'a'.repeat(64)]]));
store.set('nosskey_keyinfo', JSON.stringify(info));

const passkey = await import('../../app/passkey.js');

// 画面に触れる（pointerup）。まだ開いていない一覧があれば、ここで確認が出る
function touchWithLockedBlocks() {
  store.set(`post:blocks:${info.pubkey}`, JSON.stringify({ id: 'b'.repeat(64), at: 1, open: [], sealed, read: '', hidden: [] }));
  const book = new BlockBook('post', (payload) => passkey.openOwn(payload), () => {});
  book.start(info.pubkey);
  touches.shift()();
  return book;
}

// ↑ を押す（actions.js の sendPost と同じ順）
function send() {
  const template = buildNoteTemplate({ text: 'こんにちは', now: 1700000000 });
  passkey.unlockForWrite().catch(() => {});
  return writeSigned(
    { template, author: info.pubkey, urls: ['wss://relay.example'] },
    { sign: passkey.signWithCurrentKey, publish: async (event, urls) => ({ accepted: urls, rejected: [] }) },
  );
}

beforeEach(() => {
  passkey.clearKeyCache();
  answers.length = 0;
  asked.length = 0;
});

test('確認は1回で、投稿できる', async () => {
  assert.equal((await send()).ok, true);
  assert.deepEqual(asked, ['ok']);
});

test('最初に触れたのが ↑ でも、ブロックの一覧と投稿を、1回の確認で済ませる', async () => {
  const book = touchWithLockedBlocks();
  assert.equal((await send()).ok, true);
  assert.deepEqual(asked, ['ok']);
  assert.equal(book.locked, false);
});

test('ブロックの一覧の確認を閉じても、次の確認で投稿できる（確認は重ならない）', async () => {
  answers.push('cancel', 'ok');
  touchWithLockedBlocks();
  assert.equal((await send()).ok, true);
  assert.deepEqual(asked, ['cancel', 'ok']);
});

test('確認を閉じ続けたら、送らない', async () => {
  answers.push('cancel', 'cancel', 'cancel');
  touchWithLockedBlocks();
  const result = await send();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'sign-cancelled');
  assert.ok(!asked.includes('refused'));
});
