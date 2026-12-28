// 引っ張って更新（オーナーの依頼、2026-12-29）。一覧の先頭からさらに下へ引っ張ったら、読み直す（foundation.motion）。
// 画面を動かすのは、iPhone のゴムのような伸びに任せ、ここでは指の動きを見るだけ。読んでいることは、題の下の一行に出る。
// 働くのは、ホーム画面から開いたときだけ。Safari などのタブには、ページごと読み直す同じ動きがもとからあり、重なるため（platform.safari）。
import { listScrollY } from './panes.js';

const PULL_PX = 120; // 先頭に着いてから、指をこの長さだけ下げたら読み直す
const TURN_PX = 10; // ここまで動いたら、縦か横かを決める

export const canPull = () => globalThis.navigator?.standalone === true;

// node（画面）を引っ張ったら run を呼ぶ。一度の動きで呼ぶのは一回だけ。離すのは待たない（「メール」と同じ）
export function onPull(node, run) {
  if (!canPull()) return;
  let stop = null; // 追っている指をやめる
  const begin = (event) => {
    stop?.();
    if (event.touches.length !== 1) return; // 2本の指は、拡大
    // 指の位置は画面の上で測る（clientY は、ゴムのように伸びた分だけずれることがある）
    const { screenX, screenY } = event.touches[0];
    let from = screenY;
    let vertical = false;
    const move = (moved) => {
      const touch = moved.touches[0];
      const dx = Math.abs(touch.screenX - screenX);
      const dy = Math.abs(touch.screenY - screenY);
      if (!vertical && Math.max(dx, dy) >= TURN_PX) {
        if (dx > dy) {
          stop(); // 行のスワイプや、フィルターの横の動き
          return;
        }
        vertical = true;
      }
      if (listScrollY() > 0) {
        from = touch.screenY; // 先頭に着くまでは、ふつうのスクロール
        return;
      }
      if (touch.screenY - from < PULL_PX) return;
      stop();
      run();
    };
    // 途中で一覧が組み直されると、触れた行は画面から外れる。外れても指の動きは届くように、触れた要素そのもので聞く
    const { target } = event;
    stop = () => {
      target.removeEventListener('touchmove', move);
      target.removeEventListener('touchend', stop);
      target.removeEventListener('touchcancel', stop);
      stop = null;
    };
    target.addEventListener('touchmove', move, { passive: true });
    target.addEventListener('touchend', stop, { passive: true });
    target.addEventListener('touchcancel', stop, { passive: true });
  };
  node.addEventListener('touchstart', begin, { passive: true });
}
