import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepFocusedVisible } from '../../app/keyboard.js';

// フォーカスした入力欄を、張り付いた見出しのすぐ下まで戻す（DOM を使わない小さな偽物で確かめる）
function fake({ fieldTop, scrollTop, sticky = true }) {
  const head = { offsetHeight: 50 };
  const sheet = {
    scrollHeight: 900,
    clientHeight: 400,
    scrollTop,
    querySelector: () => head,
    getBoundingClientRect: () => ({ top: 100, bottom: 500, height: 400 }),
  };
  const field = {
    matches: () => true,
    closest: () => sheet,
    getBoundingClientRect: () => ({ top: fieldTop, bottom: fieldTop + 44, height: 44 }),
  };
  const view = {
    innerHeight: 844,
    visualViewport: { offsetTop: 0, height: 844 },
    getComputedStyle: (node) => (node === head ? { position: sticky ? 'sticky' : 'static' } : { getPropertyValue: () => '8px' }),
  };
  const doc = { activeElement: field, defaultView: view, documentElement: {} };
  return { doc, sheet };
}

test('見出しの上に隠れた入力欄を、見出しのすぐ下まで戻す', () => {
  const { doc, sheet } = fake({ fieldTop: 60, scrollTop: 200 });
  keepFocusedVisible(doc);
  assert.equal(sheet.scrollTop, 200 + (60 - (100 + 50 + 8)));
});

test('見えている入力欄は動かさない', () => {
  const { doc, sheet } = fake({ fieldTop: 200, scrollTop: 120 });
  keepFocusedVisible(doc);
  assert.equal(sheet.scrollTop, 120);
});

test('見出しが張り付いていなければ、シートの上端のすぐ下まで', () => {
  const { doc, sheet } = fake({ fieldTop: 60, scrollTop: 200, sticky: false });
  keepFocusedVisible(doc);
  assert.equal(sheet.scrollTop, 200 + (60 - (100 + 8)));
});
