// パソコンの画面を、列に分けるための部品（foundation.desktop）。
// 分けるのは、マウスやトラックパッドで使う画面だけ。iPhone と iPad は、ここの条件に当たらない。
//   three：行き先・一覧・読む画面の3列。一覧は .pane--list の中で、読む画面は文書（body）でスクロールする
//   two  ：行き先と、一覧か読む画面の2列。右は文書がスクロールする
//   one  ：1枚（iPhone と同じ組み立て）
import { pageScrollY, scrollPageToTop } from './scroll-lock.js';

export const DESKTOP = '(hover: hover) and (pointer: fine)';
export const TWO = `${DESKTOP} and (min-width: 40em)`;
export const THREE = `${DESKTOP} and (min-width: 64em)`;

const matches = (query) => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
export const isDesktop = () => matches(DESKTOP);
export const deskMode = () => (matches(THREE) ? 'three' : matches(TWO) ? 'two' : 'one');

// 3列のときの、一覧（スクロールする要素）。3列でなければ null
export const listScroller = () => document.querySelector('.pane--list > .screen');

export function listScrollY() {
  const scroller = listScroller();
  return scroller ? scroller.scrollTop : pageScrollY();
}

export function scrollListToTop(behavior) {
  const scroller = listScroller();
  if (scroller) scroller.scrollTo({ top: 0, behavior });
  else scrollPageToTop(behavior);
}

// 押して先頭へ戻す（上のバーの小さなタイトル、「新しい投稿」）。動きを減らす設定のときは、滑らせない
export const glideListToTop = () => scrollListToTop(matches('(prefers-reduced-motion: reduce)') ? 'auto' : 'smooth');

// 右に開いている投稿。一覧の、その行に印（aria-current）を付ける
let openId = null;
let pickedRow = null; // 押した行（同じ投稿の行が二つあるとき、押したほうに印を付ける）

const signOf = (row) => row.dataset.key ?? row.dataset.id ?? null;

export function pickRow(row) {
  pickedRow = signOf(row);
}

export function setOpenNote(id) {
  openId = id;
  const scroller = listScroller();
  if (scroller) markOpenRow(scroller);
}

export function markOpenRow(container) {
  const same = [...container.querySelectorAll('[data-note]')].filter((row) => {
    row.removeAttribute('aria-current');
    return openId !== null && row.dataset.note === openId;
  });
  const row = same.find((item) => signOf(item) === pickedRow) ?? same[0] ?? null;
  row?.setAttribute('aria-current', 'true');
  return row;
}
