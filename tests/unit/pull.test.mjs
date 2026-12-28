// 引っ張って更新（app/pull.js）：先頭から下へ引っ張ったときだけ、一度の動きで一回、読み直す
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

let pane = null; // 3列のときの、スクロールする一覧
globalThis.document = { querySelector: () => pane };
globalThis.window = { scrollY: 0 };
Object.defineProperty(globalThis, 'navigator', { value: { standalone: true }, configurable: true });
const { onPull } = await import('../../app/pull.js');

const touchEvent = (type, ...points) => Object.assign(new Event(type), { touches: points.map(([screenX, screenY]) => ({ screenX, screenY })) });

let screen;
let row;
let runs;
// 画面（screen）の中の行（row）に触れる。touchstart は画面に伝わり、そのあとの動きは、触れた行に届く
function start(...points) {
  const event = touchEvent('touchstart', ...points);
  Object.defineProperty(event, 'target', { value: row });
  screen.dispatchEvent(event);
}
const move = (x, y) => row.dispatchEvent(touchEvent('touchmove', [x, y]));
const end = (type = 'touchend') => row.dispatchEvent(touchEvent(type));

beforeEach(() => {
  pane = null;
  window.scrollY = 0;
  navigator.standalone = true;
  screen = new EventTarget();
  row = new EventTarget();
  runs = 0;
  onPull(screen, () => {
    runs += 1;
  });
});

test('先頭から120px引っ張ったら読み直す。離すのは待たず、一度の動きで一回だけ', () => {
  start([100, 200]);
  move(100, 260);
  window.scrollY = -40; // iPhone のゴムのような伸び
  move(100, 319);
  assert.equal(runs, 0);
  move(100, 320);
  assert.equal(runs, 1);
  move(100, 600);
  end();
  assert.equal(runs, 1);
  start([100, 200]);
  move(100, 330);
  assert.equal(runs, 2);
});

test('途中で離したとき、上へ動かしたときは、読み直さない', () => {
  for (const type of ['touchend', 'touchcancel']) {
    start([100, 200]);
    move(100, 300);
    end(type);
    move(100, 500);
  }
  start([100, 400]);
  move(100, 100);
  assert.equal(runs, 0);
});

test('途中から先頭へ戻るスクロールは数えず、先頭に着いてからの分だけを数える', () => {
  window.scrollY = 500;
  start([100, 100]);
  move(100, 400);
  window.scrollY = 1;
  move(100, 500);
  window.scrollY = 0;
  move(100, 600);
  assert.equal(runs, 0);
  move(100, 620);
  assert.equal(runs, 1);
});

test('横に動き始めたとき（行のスワイプ、フィルター）と、2本の指（拡大）では、読み直さない', () => {
  start([100, 200]);
  move(130, 205);
  move(130, 500);
  end();
  start([100, 200], [200, 300]);
  move(100, 500);
  end();
  start([100, 200]);
  start([100, 200], [200, 300]); // 引っ張る途中で、2本目の指が触れた
  move(100, 500);
  assert.equal(runs, 0);
});

test('一覧の列がスクロールするときは、その位置を見る', () => {
  pane = { scrollTop: 300 };
  start([100, 200]);
  move(100, 500);
  assert.equal(runs, 0);
  pane.scrollTop = 0;
  move(100, 620);
  assert.equal(runs, 1);
});

test('ホーム画面から開いていないときは働かない（Safari などの、ページを読み直す動きと重ねない）', () => {
  for (const standalone of [false, undefined]) {
    navigator.standalone = standalone;
    screen = new EventTarget();
    onPull(screen, () => assert.fail('読み直した'));
    start([100, 200]);
    move(100, 500);
    end();
  }
});
