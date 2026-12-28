// 引っ張って更新（オーナーの依頼、2026-12-29）。「メール」と同じに、一覧の先頭から下へ引っ張ると、題と一覧が下がって回る印が出て、
// 読み終わるまで場所を空けておき、終わったら戻る（foundation.motion）。上と下のボタンは動かさない。見た目は app.css の .pull-mark。
// 働くのは、ホーム画面から開いたときだけ。Safari などのタブには、ページごと読み直す同じ動きがもとからあり、重なるため（platform.safari）。
import { el } from './dom.js';
import { listScrollY } from './panes.js';

const PULL_PX = 120; // 指をこの長さだけ下げたら読み直す
const SHOW_PX = 50; // ここから印の線が一本ずつ出る（それまでは、題がまだ印の場所にいる）
const SPOKES = 8;
const MIN_MS = 700; // すぐに読み終わっても、印はこの長さだけ回す（一瞬で消えて、ちらつかないように）
const MAX_MS = 8000; // 遅いリレーがあっても、場所を空けておくのはここまで。そのあとも、題の下の一行には「読んでいます」が出る

export const canPull = () => globalThis.navigator?.standalone === true;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 指の動きを、iPhone のゴムのような伸びと同じ割合に縮める（引っ張るほど重くなる）
const stretch = (dy) => (1 - 1 / ((dy * 0.55) / window.innerHeight + 1)) * window.innerHeight;

function pullMark() {
  const mark = el('span', { class: 'pull-mark', 'aria-hidden': 'true' });
  for (let n = 1; n <= SPOKES; n += 1) {
    const spoke = el('span');
    spoke.style.setProperty('--spoke', String(n));
    mark.append(spoke);
  }
  return mark;
}

// node（画面）を引っ張ったら run を呼び、run が終わるまで印を回す。一度の動きで呼ぶのは一回だけ。離すのは待たない。
// node の data-pull：drag（指に付いて動く）、hold（離したあと、読み終わるのを待つ）、なし（もとの位置）
export function onPull(node, run) {
  if (!canPull()) return;
  const mark = pullMark();
  node.append(mark);
  let reading = false;
  let stop = null; // 追っている指をやめる

  const close = () => {
    delete node.dataset.pull;
  };
  const read = async () => {
    reading = true;
    mark.dataset.turning = '';
    const done = (async () => run())().catch(() => {}); // 読めなかったことは、題の下の一行に出る
    await Promise.race([Promise.all([done, wait(MIN_MS)]), wait(MAX_MS)]);
    reading = false;
    if (node.dataset.pull === 'hold') close(); // まだ指で引っ張っているときは、離したときに戻す
  };

  const begin = (event) => {
    stop?.();
    // 2本の指と、拡大して見ているとき（キーボードでずれているときも）は、ブラウザに任せる
    const { scale = 1, offsetTop = 0 } = window.visualViewport ?? {};
    if (event.touches.length !== 1 || listScrollY() !== 0 || scale > 1.01 || offsetTop > 0) return;
    // 指の位置は画面の上で測る（clientY は、文書が動いた分だけずれることがある）
    const { screenX, screenY } = event.touches[0];
    let dragging = false;
    let asked = false;
    const move = (moved) => {
      const dx = moved.touches[0].screenX - screenX;
      const dy = moved.touches[0].screenY - screenY;
      if (!dragging) {
        if (dx === 0 && dy === 0) return;
        if (dy <= Math.abs(dx) || reading) {
          // 横の動き（行のスワイプ、フィルター）と、ふつうのスクロール。読み終わる前に下へ読み進めたら、空けた場所は閉じる
          if (-dy > Math.abs(dx)) close();
          stop();
          return;
        }
        dragging = true;
        delete mark.dataset.turning;
        node.dataset.pull = 'drag';
      }
      // 最初の動きから止めておくと、iPhone は文書を動かさない（ゴムの伸びと、二重に動かないように）
      if (moved.cancelable) moved.preventDefault();
      const pulled = Math.max(0, dy);
      node.style.setProperty('--pull', `${stretch(pulled).toFixed(1)}px`);
      if (asked) return;
      mark.style.setProperty('--pull-progress', Math.min(1, Math.max(0, (pulled - SHOW_PX) / (PULL_PX - SHOW_PX))).toFixed(3));
      if (pulled < PULL_PX) return;
      asked = true;
      void read();
    };
    // 途中で一覧が組み直されると、触れた行は画面から外れる。外れても指の動きは届くように、触れた要素そのもので聞く
    const { target } = event;
    stop = () => {
      target.removeEventListener('touchmove', move);
      target.removeEventListener('touchend', stop);
      target.removeEventListener('touchcancel', stop);
      stop = null;
      if (!dragging) return;
      if (reading) node.dataset.pull = 'hold';
      else close();
    };
    target.addEventListener('touchmove', move, { passive: false });
    target.addEventListener('touchend', stop, { passive: true });
    target.addEventListener('touchcancel', stop, { passive: true });
  };
  node.addEventListener('touchstart', begin, { passive: true });
  // 触れてから足した touchmove だけでは、iPhone は preventDefault を待たない。画面のほうに、先に置いておく
  node.addEventListener('touchmove', () => {}, { passive: false });
  // 印が消え終わったら、回すのをやめる
  mark.addEventListener('transitionend', () => {
    if (!node.dataset.pull) delete mark.dataset.turning;
  });
}
