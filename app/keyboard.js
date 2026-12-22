// キーボードが出たとき、シート（<dialog class="sheet">）を、見えている場所（visualViewport）の中に収める（共通部品、foundation.family）。
// iPhone の Safari は、キーボードが出てもレイアウトの高さを変えない。シートの下端がキーボードの下に隠れ、
// 画面の下のほうを上へずらして見せることもある。そこで、シートの下端を見えている場所の下端（キーボードの上）に合わせ、
// 高さも見えている場所に合わせる。キーボードが出ていない（見えている場所が画面と同じ）ときは、CSS の既定のまま。
// さらに、キーボードが出る途中で Safari がシートの中を先にスクロールするので、見えている場所が変わるたびと、
// キーボードが出きったあとに、フォーカスした入力欄がシートの中で見える位置までスクロールを直す（オーナーの指摘、2026-12-22）。
// 同じ部品を持つアプリ（連絡先・ポスト）は同じ中身にする。
export const SHEET_SHARE = 0.8; // app.css の .sheet の max-height（80dvh）と揃える

// キーボードの分（シートの下端を上げる量）と、シートに使える高さ（px）。キーボードが出ていなければ null。
// ピンチで拡大しているときは、見えている場所の大きさが画面と違うので、合わせない
export function sheetFit(viewport, screenHeight) {
  if (!viewport || viewport.scale !== 1) return null;
  const keyboard = Math.round(screenHeight - viewport.offsetTop - viewport.height);
  if (keyboard <= 0) return null;
  return { keyboard, visible: Math.floor(viewport.height * SHEET_SHARE) };
}

const FIELD = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"]';

// フォーカスした入力欄が、開いているシートの中で見えるようにスクロールを直す（見出しが張り付いていれば、その下）
export function keepFocusedVisible(doc = document) {
  const field = doc.activeElement;
  if (!field || typeof field.matches !== 'function' || !field.matches(FIELD)) return;
  const sheet = field.closest('dialog[open]');
  if (!sheet || sheet.scrollHeight <= sheet.clientHeight) return;
  const view = doc.defaultView || window;
  const head = sheet.querySelector('.sheet-head, .sheet__head');
  const headHeight = head && view.getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0;
  const gap = parseFloat(view.getComputedStyle(doc.documentElement).getPropertyValue('--gap-sm')) || 8;
  const box = sheet.getBoundingClientRect();
  const r = field.getBoundingClientRect();
  const viewport = view.visualViewport;
  const top = box.top + headHeight + gap;
  const bottom = Math.min(box.bottom, viewport ? viewport.offsetTop + viewport.height : view.innerHeight) - gap;
  if (r.top < top || r.height > bottom - top) sheet.scrollTop += r.top - top;
  else if (r.bottom > bottom) sheet.scrollTop += r.bottom - bottom;
}

// 見えている場所が変わるたびに、シートの位置と高さを CSS の変数に入れ（app.css の .sheet が使う）、入力欄を見える位置に戻す
export function followVisualViewport(win = window) {
  const viewport = win.visualViewport;
  if (!viewport) return;
  const doc = win.document;
  const style = doc.documentElement.style;
  const settle = () => {
    if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(() => keepFocusedVisible(doc));
  };
  const apply = () => {
    const fit = sheetFit(viewport, win.innerHeight);
    if (fit) {
      style.setProperty('--sheet-keyboard', `${fit.keyboard}px`);
      style.setProperty('--sheet-visible', `${fit.visible}px`);
    } else {
      style.removeProperty('--sheet-keyboard');
      style.removeProperty('--sheet-visible');
    }
    settle();
  };
  viewport.addEventListener('resize', apply);
  viewport.addEventListener('scroll', apply);
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('focusin', () => {
      settle();
      // キーボードが出きったあとにも、もう一度
      win.setTimeout(() => keepFocusedVisible(doc), 350);
    });
  }
  apply();
}
