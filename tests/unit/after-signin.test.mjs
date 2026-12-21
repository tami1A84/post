// サインインのあとに開く場所：連絡先からのメンションなど、サインインの前に開かれた深い経路を覚えて、サインインのあとに開く。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberTarget, takeTarget } from '../../app/after-signin.js';

const HEX = 'a'.repeat(64);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    size: () => map.size,
  };
}

test('連絡先からのメンションの経路を覚え、サインインのあとにそこを開く（一度だけ）', () => {
  const storage = memoryStorage();
  rememberTarget(`#/person/${HEX}/compose`, storage);
  assert.equal(takeTarget(storage), `#/person/${HEX}/compose`);
  assert.equal(takeTarget(storage), '#/box/inbox');
});

test('人のページと1件の投稿も覚える', () => {
  const storage = memoryStorage();
  rememberTarget(`#/person/${HEX}`, storage);
  assert.equal(takeTarget(storage), `#/person/${HEX}`);
  rememberTarget(`#/e/${HEX}`, storage);
  assert.equal(takeTarget(storage), `#/e/${HEX}`);
});

test('受信などの浅い経路や、読めない経路は覚えない', () => {
  const storage = memoryStorage();
  for (const hash of ['#/box/inbox', '#/keys', '#/mailboxes', '#/welcome', '#/person/xyz/compose', '#/nowhere']) {
    rememberTarget(hash, storage);
  }
  assert.equal(storage.size(), 0);
  assert.equal(takeTarget(storage), '#/box/inbox');
});

test('保存できないとき・保存の中身が経路でないときは、受信を開く', () => {
  assert.equal(takeTarget(null), '#/box/inbox');
  const storage = memoryStorage();
  storage.setItem('post.afterSignin', 'javascript:alert(1)');
  assert.equal(takeTarget(storage), '#/box/inbox');
  rememberTarget(`#/person/${HEX}/compose`, null);
});
