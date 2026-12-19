// 画面の履歴。戻る（ボタンと、左端からのスワイプ）が同じ履歴を戻るように、項目に印を付ける。
// 印は history.state に入れる：{ i: 順番, from: 来た元の場所（#/…）か null }。
// 戻るボタンは、一つ前が今より浅い画面なら履歴を戻る。そうでなければ、今の項目を親の画面に置き換える（履歴は増やさない）。
// 画面の向き（押し出す・戻す）は、履歴の順番で決める。左スワイプの戻りは、ブラウザの動きに任せ、こちらは重ねない。
import { isShallowerThan } from './router.js';

const TURN_MS = 1000;
let index = 0; // 今の項目の順番
let here = ''; // 今の項目の場所（hash）
let replacing = null; // 置き換えの途中。次の hashchange で印を引き継ぐ
let turning = false; // 一つ戻っている途中。続けて押しても、二つ戻らないように
let turnTimer = null;

// 起動のとき。今の項目に印を付ける（再読み込みのあとは、残っている印をそのまま使う）
export function startHistory() {
  const state = history.state;
  index = typeof state?.i === 'number' ? state.i : 0;
  here = location.hash;
  history.replaceState({ i: index, from: state?.from ?? null }, '');
}

// hashchange のたびに呼ぶ。画面の向き（'back' | 'forward' | 'none'）と、切り替えに動きを重ねるか（animate）を返す
export function settle() {
  const ours = turning; // 戻るボタンで動かしたときだけ true
  turning = false;
  clearTimeout(turnTimer);
  const left = here;
  here = location.hash;
  if (replacing) {
    const { i, from, direction } = replacing;
    replacing = null;
    index = i;
    history.replaceState({ i, from }, '');
    return { direction, animate: direction !== 'none' };
  }
  const state = history.state;
  if (typeof state?.i === 'number') {
    // 履歴を戻った・進んだ。印はそのまま
    const direction = state.i < index ? 'back' : state.i > index ? 'forward' : 'none';
    index = state.i;
    return { direction, animate: ours };
  }
  // リンクや location.hash で新しく作られた項目。来た元の場所を覚える
  index += 1;
  history.replaceState({ i: index, from: left || null }, '');
  return { direction: 'forward', animate: true };
}

// 戻るボタン。一つ前が今より浅い画面なら、その履歴を戻る。そうでなければ、親の画面に置き換える
export function goBack(parentHash) {
  if (turning) return;
  const from = history.state?.from ?? null;
  if (isShallowerThan(from, location.hash)) {
    turning = true;
    turnTimer = setTimeout(() => {
      turning = false;
    }, TURN_MS);
    history.back();
    return;
  }
  replaceHash(parentHash, 'back');
}

// 今の項目を別の場所に置き換える（履歴は増やさない）。ログイン・ログアウト・取り込みのあとに使う
export function replaceHash(hash, direction = 'none') {
  if (location.hash === hash) return;
  replacing = { i: index, from: history.state?.from ?? null, direction };
  location.replace(hash);
}
