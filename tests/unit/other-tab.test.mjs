import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchOtherTabs } from '../../app/other-tab.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const KEY = 'nosskey_keyinfo';

function tab(t, me) {
  const store = new Map([[KEY, JSON.stringify({ pubkey: A })]]);
  const reloads = [];
  let listen;
  const before = { window: globalThis.window, localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage') };
  globalThis.window = { addEventListener: (_, listener) => (listen = listener) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => store.get(key) ?? null } });
  t.after(() => {
    globalThis.window = before.window;
    if (before.localStorage) Object.defineProperty(globalThis, 'localStorage', before.localStorage);
    else delete globalThis.localStorage;
  });
  watchOtherTabs(() => me, (next) => reloads.push(next));
  return { store, reloads, tell: (key) => listen({ key }) };
}

test('ほかのタブ：サインアウト、別の人への切り替え、保存の全消しで読み直す', (t) => {
  const { store, reloads, tell } = tab(t, A);
  store.delete(KEY);
  tell(KEY);
  store.set(KEY, JSON.stringify({ pubkey: B }));
  tell(KEY);
  store.clear();
  tell(null);
  assert.deepEqual(reloads, [null, B, null]);
});

test('ほかのタブ：同じ人のまま、関係のない保存、サインインしていないタブでは、何もしない', (t) => {
  const { store, reloads, tell } = tab(t, A);
  tell(KEY);
  store.set('other', '1');
  tell('other');
  assert.deepEqual(reloads, []);
});

test('ほかのタブ：サインインしていないタブは、読み直さない。署名アプリで入っているときは、その記録を見る', (t) => {
  const out = tab(t, null);
  out.store.delete(KEY);
  out.tell(KEY);
  assert.deepEqual(out.reloads, []);
  const signer = tab(t, B);
  signer.store.set('atwig:signer', JSON.stringify({ pubkey: B }));
  signer.tell('atwig:signer');
  assert.deepEqual(signer.reloads, []);
  signer.store.delete('atwig:signer');
  signer.tell('atwig:signer');
  assert.deepEqual(signer.reloads, [A]);
});
