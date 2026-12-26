// 隅のゴーストに「これ」と頼まれたとき、いま開いている投稿がどれかを答える（foundation.desktop）。
// 聞かれたときだけ答える。中身は渡さず、投稿の id だけ。取り次ぐのは here.html で、同じブラウザの外へは出ない。
// ゴーストは ghost.atwig.xyz の src/lib/here.ts。答えの形は、そちらと揃える。
import { isDesktop } from './panes.js';

// now は、{ me, kind, id } を返す。一覧などを開いているときは { me } だけ、サインインしていなければ null
export function answerHere(now) {
  if (!isDesktop() || typeof BroadcastChannel === 'undefined') return;
  let left = 0; // この窓から離れた時刻。ゴーストは、呼ばれる直前にいた窓かどうかを、これで見分ける
  window.addEventListener('blur', () => {
    left = Date.now();
  });
  const channel = new BroadcastChannel('twig:here');
  channel.addEventListener('message', (event) => {
    const ask = event.data?.ask;
    if (typeof ask !== 'string') return;
    const opened = now();
    if (opened) channel.postMessage({ here: { ask, ...opened, focused: document.hasFocus(), left } });
  });
}
