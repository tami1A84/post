// パソコンの画面（foundation.desktop）：キーの割り当てと、スタイルが iPhone に当たらないこと。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DESKTOP, SIDE_BY_SIDE } from '../../app/panes.js';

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

test('CSS：重ねたときの反応と並べる形は、マウスの画面の中だけに書く（iPhone に当たらない）', async () => {
  const css = await readFile(new URL('../../app/app.css', import.meta.url), 'utf8');
  const start = css.indexOf(`@media ${DESKTOP} {`);
  assert.ok(start > 0);
  const end = css.indexOf('\n}\n', start);
  const outside = css.slice(0, start) + css.slice(end);
  assert.equal(/:hover|\.pane|data-split/.test(outside.replace(/\/\*[\s\S]*?\*\//g, '')), false);
  assert.ok(SIDE_BY_SIDE.startsWith(DESKTOP));
});
