import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHEET_SHARE, followVisualViewport, sheetFit } from '../../app/keyboard.js';

test('シートの合わせ方：キーボードが出ていなければ何もしない（既定のまま）', () => {
  assert.equal(sheetFit(null, 659), null);
  assert.equal(sheetFit({ offsetTop: 0, height: 659, scale: 1 }, 659), null);
  // ピンチで拡大しているときは、見えている場所の大きさが画面と違うので合わせない
  assert.equal(sheetFit({ offsetTop: 0, height: 300, scale: 2 }, 659), null);
});

test('シートの合わせ方：キーボードの分だけ下端を上げ、使える高さは見えている場所の 80%', () => {
  assert.deepEqual(sheetFit({ offsetTop: 0, height: 359, scale: 1 }, 659), { keyboard: 300, visible: Math.floor(359 * SHEET_SHARE) });
  // 見えている場所が、上へずれているとき（offsetTop）も、キーボードの分は同じ
  assert.deepEqual(sheetFit({ offsetTop: 40, height: 319, scale: 1 }, 659), { keyboard: 300, visible: Math.floor(319 * SHEET_SHARE) });
});

test('見えている場所が変わるたびに、CSS の変数を入れ直し、キーボードが閉じたら外す', () => {
  const values = new Map();
  const style = {
    setProperty: (name, value) => values.set(name, value),
    removeProperty: (name) => values.delete(name),
  };
  const viewport = new EventTarget();
  Object.assign(viewport, { offsetTop: 0, height: 659, scale: 1 });
  const win = { innerHeight: 659, visualViewport: viewport, document: { documentElement: { style } } };
  followVisualViewport(win);
  assert.equal(values.size, 0);

  viewport.height = 359;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(values.get('--sheet-keyboard'), '300px');
  assert.equal(values.get('--sheet-visible'), `${Math.floor(359 * SHEET_SHARE)}px`);

  viewport.height = 659;
  viewport.dispatchEvent(new Event('resize'));
  assert.equal(values.size, 0);
});

test('見えている場所が使えない環境（古い Safari など）では、何もしない', () => {
  const style = { setProperty: () => assert.fail('no call expected'), removeProperty: () => assert.fail('no call expected') };
  assert.doesNotThrow(() => followVisualViewport({ innerHeight: 659, visualViewport: undefined, document: { documentElement: { style } } }));
});
