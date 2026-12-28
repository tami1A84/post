// 開いている <dialog>（新規ポスト・シート・ポップオーバー）の後ろで、受信などの一覧が動かないようにする。
// showModal() だけでは、iPhone の Safari は後ろのページを動かすので、文書（body）を固定して止める。
// 止めているあいだ window.scrollY は 0 になるため、位置は pageScrollY() で読む（止める前の位置を返す）。
// 止めた人（新規ポストと、シートの場所）ごとに数え、一人も残らなくなったら、元の位置へ戻す。

const holders = new Set();
let frozen = null; // { y, style }：止めたときの位置と、body の元の style

const STYLE_KEYS = ['position', 'top', 'left', 'right', 'width'];

export function lockScroll(holder) {
  if (holders.has(holder)) return;
  holders.add(holder);
  if (frozen) return;
  const { body } = document;
  const y = window.scrollY;
  frozen = { y, style: Object.fromEntries(STYLE_KEYS.map((key) => [key, body.style[key]])) };
  Object.assign(body.style, { position: 'fixed', top: `${-y}px`, left: '0', right: '0', width: '100%' });
}

export function unlockScroll(holder) {
  if (!holders.delete(holder) || holders.size > 0 || !frozen) return;
  const { y, style } = frozen;
  frozen = null;
  Object.assign(document.body.style, style);
  window.scrollTo(0, y);
}

// いまの文書の位置。止めているあいだは、止める前の位置
export function pageScrollY() {
  return frozen ? frozen.y : window.scrollY;
}

// 文書を先頭へ戻す。止めているあいだ（シートで絞り込みを替えたときなど）は、後ろの一覧をその場で先頭にし、閉じても先頭のままにする
export function scrollPageToTop(behavior) {
  if (!frozen) {
    window.scrollTo({ top: 0, behavior });
    return;
  }
  frozen.y = 0;
  document.body.style.top = '0px';
  window.dispatchEvent(new Event('scroll')); // 文書は動かないので、上のバーの小さなタイトルなどに知らせる
}
