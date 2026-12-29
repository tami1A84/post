// 新規ポストのボタンの長押し：長文記事のメニューを一度だけ出し、指を離しても、押したことにはしない
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

const store = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage ??= store;
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.window = new EventTarget();
const { HOLD_MS, onHold } = await import('../../app/screens/compose-button.js');
mock.timers.enable({ apis: ['setTimeout'] });

let opened; // 短い投稿を開いた回数（ふつうに押したとき）
let menus; // メニューを出した回数
let button;
beforeEach(() => {
  opened = 0;
  menus = 0;
  button = new EventTarget();
  button.addEventListener('click', () => (opened += 1));
  onHold(button, () => (menus += 1));
});

const event = (type, more = {}) => Object.assign(new Event(type, { cancelable: true }), { pointerType: 'touch', button: 0, clientX: 300, clientY: 700, ...more });
// ブラウザと同じく、window（capture）が先に受け取り、止められなければボタンへ届く
function fire(type, more) {
  const first = event(type, more);
  let stopped = false;
  first.stopImmediatePropagation = () => (stopped = true);
  window.dispatchEvent(first);
  if (stopped) return first;
  const second = event(type, more);
  button.dispatchEvent(second);
  return second;
}

test('ふつうに押すと短い投稿。メニューは出ない', () => {
  fire('pointerdown');
  mock.timers.tick(HOLD_MS - 50);
  fire('pointerup');
  fire('click');
  mock.timers.tick(5000);
  assert.deepEqual([opened, menus], [1, 0]);
});

test('長く押すとメニュー。離したときの click では短い投稿を開かず、次に押したときは開く', () => {
  fire('pointerdown');
  mock.timers.tick(HOLD_MS);
  assert.equal(menus, 1);
  fire('pointermove', { clientX: 303 });
  fire('pointerup');
  assert.equal(fire('click').defaultPrevented, true);
  assert.deepEqual([opened, menus], [0, 1]);
  fire('pointerdown');
  fire('pointerup');
  fire('click');
  assert.deepEqual([opened, menus], [1, 1]);
});

test('離したときに click が来ない端末でも、そのあとの読み上げなどからの click は効く', () => {
  fire('pointerdown');
  mock.timers.tick(HOLD_MS);
  fire('pointerup');
  mock.timers.tick(1000);
  fire('click');
  assert.deepEqual([opened, menus], [1, 1]);
});

test('指が動いたとき・途中で取り消されたときは、出さない', () => {
  fire('pointerdown');
  fire('pointermove', { clientY: 680 });
  mock.timers.tick(HOLD_MS);
  fire('pointerdown');
  fire('pointercancel');
  mock.timers.tick(HOLD_MS);
  assert.equal(menus, 0);
});

test('右クリックとメニューキー：ブラウザのメニューの代わりに出す。長押しと重なっても一度だけ', () => {
  fire('pointerdown', { pointerType: 'mouse', button: 2 });
  assert.equal(fire('contextmenu').defaultPrevented, true);
  mock.timers.tick(HOLD_MS);
  assert.equal(menus, 1);
  assert.equal(fire('contextmenu').defaultPrevented, true); // キーボード（指もマウスも押していない）
  assert.equal(menus, 2);
  fire('pointerdown');
  mock.timers.tick(HOLD_MS);
  fire('contextmenu');
  fire('pointerup');
  assert.equal(menus, 3);
});
