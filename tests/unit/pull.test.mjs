// 引っ張って更新（app/pull.js）：先頭から下へ引っ張ったときだけ、一度の動きで一回、読み直す。
// 印は、引っ張るほど出て、読み終わるまで回り、終わったら（失敗しても、遅くても）消える
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

class FakeNode extends EventTarget {
  constructor() {
    super();
    const values = {};
    Object.assign(this, { children: [], dataset: {}, className: '', style: { values, setProperty: (name, value) => (values[name] = value) } });
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  setAttribute() {}
}
let pane = null; // 3列のときの、スクロールする一覧
globalThis.Node = FakeNode;
globalThis.document = { querySelector: () => pane, createElement: () => new FakeNode() };
globalThis.window = { scrollY: 0, innerHeight: 800 };
Object.defineProperty(globalThis, 'navigator', { value: { standalone: true }, configurable: true });
const { onPull } = await import('../../app/pull.js');

const touchEvent = (type, ...points) => Object.assign(new Event(type, { cancelable: true }), { touches: points.map(([screenX, screenY]) => ({ screenX, screenY })) });

let screen;
let row;
let runs;
let finish; // 読み終わる（または、失敗する）
let fail;
const mark = () => screen.children[0];
const progress = () => Number(mark().style.values['--pull-progress']);
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const pass = async (ms) => {
  mock.timers.tick(ms);
  await settle();
};
// 画面（screen）の中の行（row）に触れる。touchstart は画面に伝わり、そのあとの動きは、触れた行に届く
function start(...points) {
  const event = touchEvent('touchstart', ...points);
  Object.defineProperty(event, 'target', { value: row });
  screen.dispatchEvent(event);
}
// 動かす。文書のスクロールを止めたら true
function move(x, y) {
  const event = touchEvent('touchmove', [x, y]);
  row.dispatchEvent(event);
  return event.defaultPrevented;
}
const end = (type = 'touchend') => row.dispatchEvent(touchEvent(type));

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout'] });
  pane = null;
  window.scrollY = 0;
  delete window.visualViewport;
  navigator.standalone = true;
  screen = new FakeNode();
  row = new EventTarget();
  runs = 0;
  onPull(screen, () => {
    runs += 1;
    return new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  });
});

test('引っ張ると、題と一覧が指より遅れて下がり、印の線が順に出る。120pxで一度だけ読み直す', () => {
  start([100, 200]);
  assert.equal(move(100, 203), true); // 最初の動きから、文書の動きを止める
  assert.equal(screen.dataset.pull, 'drag');
  assert.equal(progress(), 0);
  move(100, 285);
  assert.equal(progress(), 0.5);
  const half = parseFloat(screen.style.values['--pull']);
  assert.ok(half > 40 && half < 85, String(half));
  move(100, 319);
  assert.equal(runs, 0);
  assert.equal(mark().dataset.turning, undefined);
  move(100, 320);
  assert.equal(runs, 1);
  assert.equal(progress(), 1);
  assert.equal(mark().dataset.turning, '');
  move(100, 600);
  assert.equal(runs, 1);
});

test('離すと、場所を空けて待ち、読み終わったら戻る', async () => {
  start([100, 200]);
  move(100, 330);
  end();
  assert.equal(screen.dataset.pull, 'hold');
  await pass(3000);
  assert.equal(screen.dataset.pull, 'hold');
  finish();
  await settle();
  assert.equal(screen.dataset.pull, undefined);
  assert.equal(mark().dataset.turning, ''); // 消え終わるまでは回す
  mark().dispatchEvent(new Event('transitionend'));
  assert.equal(mark().dataset.turning, undefined);
  start([100, 200]);
  move(100, 330);
  assert.equal(runs, 2);
});

test('すぐに読み終わっても、少しのあいだは印を回す', async () => {
  start([100, 200]);
  move(100, 330);
  end();
  finish();
  await pass(300);
  assert.equal(screen.dataset.pull, 'hold');
  await pass(500);
  assert.equal(screen.dataset.pull, undefined);
});

test('読めなかったときも、遅いリレーを待っているときも、印は消える', async () => {
  start([100, 200]);
  move(100, 330);
  end();
  fail(new Error('読めない'));
  await pass(1000);
  assert.equal(screen.dataset.pull, undefined);
  start([100, 200]);
  move(100, 330);
  end();
  await pass(7000);
  assert.equal(screen.dataset.pull, 'hold');
  await pass(1500);
  assert.equal(screen.dataset.pull, undefined);
});

test('引っ張ったまま読み終わったら、離したときに戻る', async () => {
  start([100, 200]);
  move(100, 330);
  finish();
  await pass(1000);
  assert.equal(screen.dataset.pull, 'drag');
  end();
  assert.equal(screen.dataset.pull, undefined);
});

test('読んでいるあいだに下へ読み進めたら、空けた場所を閉じ、スクロールは止めない。もう一度引っ張っても、二重には読まない', async () => {
  start([100, 200]);
  move(100, 330);
  end();
  start([100, 200]);
  assert.equal(move(100, 400), false);
  end();
  assert.equal(runs, 1);
  assert.equal(screen.dataset.pull, 'hold');
  start([100, 400]);
  assert.equal(move(100, 380), false);
  assert.equal(screen.dataset.pull, undefined);
  end();
  assert.equal(screen.dataset.pull, undefined);
});

test('途中で離したら、読み直さずに戻る', () => {
  for (const type of ['touchend', 'touchcancel']) {
    start([100, 200]);
    move(100, 300);
    end(type);
    assert.equal(screen.dataset.pull, undefined);
    assert.equal(move(100, 500), false);
  }
  assert.equal(runs, 0);
});

test('ふつうのスクロール、横の動き（行のスワイプ、フィルター）、2本の指、拡大中は、止めない', () => {
  const cases = [
    () => (start([100, 400]), [100, 100]), // 上へ
    () => (start([100, 200]), [130, 205]), // 横へ
    () => ((window.scrollY = 500), start([100, 200]), [100, 500]), // 一覧の途中
    () => ((window.scrollY = -20), start([100, 200]), [100, 500]), // ゴムの伸びが戻る途中
    () => (start([100, 200], [200, 300]), [100, 500]),
    () => (start([100, 200]), start([100, 200], [200, 300]), [100, 500]), // 途中で2本目の指が触れた
    () => ((window.visualViewport = { scale: 2, offsetTop: 0 }), start([100, 200]), [100, 500]),
    () => ((window.visualViewport = { scale: 1, offsetTop: 80 }), start([100, 200]), [100, 500]), // キーボードでずれている
  ];
  for (const [index, begin] of cases.entries()) {
    window.scrollY = 0;
    delete window.visualViewport;
    const [x, y] = begin();
    assert.equal(move(x, y), false, String(index));
    move(x, y + 300);
    end();
    assert.equal(screen.dataset.pull, undefined, String(index));
  }
  assert.equal(runs, 0);
});

test('一覧の列がスクロールするときは、その位置を見る', () => {
  pane = { scrollTop: 300 };
  start([100, 200]);
  move(100, 500);
  end();
  assert.equal(runs, 0);
  pane.scrollTop = 0;
  start([100, 200]);
  move(100, 500);
  assert.equal(runs, 1);
});

test('ホーム画面から開いていないときは働かない（Safari などの、ページを読み直す動きと重ねない）', () => {
  for (const standalone of [false, undefined]) {
    navigator.standalone = standalone;
    screen = new FakeNode();
    onPull(screen, () => assert.fail('読み直した'));
    assert.equal(screen.children.length, 0);
    start([100, 200]);
    assert.equal(move(100, 500), false);
    end();
  }
});
