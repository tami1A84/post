// パソコンの画面（foundation.desktop）：キーの割り当てと、スタイルが iPhone に当たらないこと。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DESKTOP, THREE, TWO } from '../../app/panes.js';

// 画面のファイルは、読み込むときに今の場所を見るので、先に置く
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
const { actionFor, nextIndex } = await import('../../app/shortcuts.js');

const key = (name, more = {}) => ({ key: name, ...more });

test('キー：↑↓・Esc・/・n だけに応える', () => {
  assert.equal(actionFor(key('ArrowDown')), 'next');
  assert.equal(actionFor(key('ArrowUp')), 'prev');
  assert.equal(actionFor(key('Escape')), 'back');
  assert.equal(actionFor(key('/')), 'search');
  assert.equal(actionFor(key('n')), 'compose');
  for (const other of ['Enter', ' ', 'j', 'k', 'r', 'N', 'PageDown', 'Tab']) assert.equal(actionFor(key(other)), null);
});

test('キー：組み合わせ・変換の途中・シートの後ろでは、何もしない', () => {
  for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }]) assert.equal(actionFor(key('n', more)), null);
  assert.equal(actionFor(key('Escape'), { dialog: true }), null);
});

test('キー：文字を打っているあいだは、Esc で入力をやめるだけ', () => {
  assert.equal(actionFor(key('n'), { typing: true }), null);
  assert.equal(actionFor(key('ArrowDown'), { typing: true }), null);
  assert.equal(actionFor(key('Escape'), { typing: true }), 'leave');
});

test('行を選ぶ：見えている最初の行から始め、端で止まる', () => {
  assert.equal(nextIndex(0, -1, 1), -1);
  assert.equal(nextIndex(5, -1, 1, 2), 2);
  assert.equal(nextIndex(5, -1, 1, -1), 0);
  assert.equal(nextIndex(5, 1, 1), 2);
  assert.equal(nextIndex(5, 4, 1), 4);
  assert.equal(nextIndex(5, 0, -1), 0);
});

test('CSS：パソコンのスタイルは、マウスの画面にだけ読む（iPhone に当たらない）', async () => {
  const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
  const html = await read('index.html');
  assert.ok(html.includes(`<link rel="stylesheet" href="app/desktop.css" media="${DESKTOP}">`));
  const css = (await read('app/app.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/:hover|\.pane|data-desk/.test(css), false);
  assert.ok(TWO.startsWith(DESKTOP) && THREE.startsWith(DESKTOP));
});

test('CSS：desktop.css も、色と余白を変数で書く', async () => {
  const css = (await readFile(new URL('../../app/desktop.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(rgb|hsl)a?\(/.test(css.replace(/#app\b/g, '')), false);
  const pixels = [...css.matchAll(/(\d*\.?\d+)px\b/g)].map((match) => match[1]);
  assert.deepEqual(pixels.filter((value) => !['0.5', '1', '2'].includes(value)), []);
});
