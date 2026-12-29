// 新規ポストのボタン。押すと新規ポスト、長く押すと「長文記事」を選ぶ小さなメニュー（オーナーの依頼、2026-12-29）。
// パソコンでは、マウスで長く押すか、右クリック。キーボードでは、ボタンを選んで、メニューキーか Shift+F10（どちらも contextmenu が届く）。
// 目に見える案内は足さず、マウスを重ねたときと読み上げで伝える（title）。
import { el, icon } from '../dom.js';
import { tip } from '../components.js';
import { openSheet } from './sheets.js';

export const HOLD_MS = 450;
const SLOP = 10; // 指が揺れても、これより動かなければ、押し続けていると見なす（px）
const CAPTURE = { capture: true };
const CLICK_WAIT_MS = 500; // 指を離してから、click が届くまで待つ長さ

export function composeButton({ onClick, className = 'glass glass--circle' }) {
  const button = el(
    'button',
    { class: `${className} compose-button`, type: 'button', 'aria-label': '新規ポスト', title: `${tip('新規ポスト', 'N')}。長く押すと長文記事`, onclick: onClick },
    icon('compose'),
  );
  onHold(button, () => openSheet({ kind: 'compose-menu' }));
  return button;
}

// 長く押したとき（と、右クリック・メニューキー）に、一度だけ run を呼ぶ。そのあと指を離しても、押したことにはしない。
// 押しているあいだにボタンが組み直されても終わりが分かるように、終わりは window で見る
export function onHold(button, run) {
  let press = null; // { x, y, timer, fired }
  const fire = () => {
    if (press) {
      if (press.fired) return;
      press.fired = true;
      clearTimeout(press.timer);
      ignoreRelease();
    }
    run();
  };
  const end = () => {
    if (press) clearTimeout(press.timer);
    press = null;
    window.removeEventListener('pointermove', move, CAPTURE);
    for (const type of ['pointerup', 'pointercancel']) window.removeEventListener(type, end, CAPTURE);
  };
  const move = (event) => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLOP) end();
  };
  button.addEventListener('pointerdown', (event) => {
    end();
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, timer: setTimeout(fire, HOLD_MS), fired: false };
    window.addEventListener('pointermove', move, CAPTURE);
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, end, CAPTURE);
  });
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    fire();
  });
}

// 長押しの指を離したときの click を捨てる。捨てないと、新規ポストが開いたり、出たばかりのメニューの外を押したことになって閉じたりする
function ignoreRelease() {
  const drop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    stop();
  };
  const released = () => setTimeout(stop, CLICK_WAIT_MS);
  const stop = () => {
    window.removeEventListener('click', drop, CAPTURE);
    window.removeEventListener('pointerdown', stop, CAPTURE);
    for (const type of ['pointerup', 'pointercancel']) window.removeEventListener(type, released, CAPTURE);
  };
  window.addEventListener('click', drop, CAPTURE);
  window.addEventListener('pointerdown', stop, CAPTURE);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, released, CAPTURE);
}
