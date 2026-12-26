// パソコンのキーボード（foundation.desktop）。使うのは、↑↓・Enter・Esc・/・n だけ（送る Ctrl+Enter は compose.js）。
// Enter は、選んでいる行（リンクかボタン）を開く、ブラウザの動きのまま。Esc でシートを閉じるのも、<dialog> の動きのまま。
import { pickRow } from './panes.js';
import { stepReading } from './screens/reader.js';

const TYPING = 'input, textarea, select, video, [contenteditable="true"]';
const ROWS = 'a.row, button.row, a.cell';

// 押したキーから、すること（next・prev・back・search・compose・leave）を決める。何もしないときは null
export function actionFor(event, { typing = false, dialog = false } = {}) {
  if (dialog || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (typing) return event.key === 'Escape' ? 'leave' : null;
  switch (event.key) {
    case 'ArrowDown':
      return 'next';
    case 'ArrowUp':
      return 'prev';
    case 'Escape':
      return 'back';
    case '/':
      return 'search';
    case 'n':
      return 'compose';
    default:
      return null;
  }
}

// 次に選ぶ行の番号。何も選んでいないときは start（見えている最初の行）から。端では止まる
export function nextIndex(length, current, delta, start = 0) {
  if (length === 0) return -1;
  if (current < 0) return Math.min(Math.max(start, 0), length - 1);
  return Math.min(Math.max(current + delta, 0), length - 1);
}

let lastSign = null; // 最後に選んだ行（読む画面から戻ったとき、そこから続ける）
const signOf = (row) => row.dataset.key ?? row.dataset.id ?? row.getAttribute('href');

// 一覧のある場所：3列なら一覧の列、2列なら右の画面、1枚ならその画面
const area = () => document.querySelector('.pane--list') ?? document.querySelector('.pane--main') ?? document.getElementById('app');

function moveFocus(list, delta) {
  const rows = [...list.querySelectorAll(ROWS)];
  const active = rows.indexOf(document.activeElement);
  const remembered = active < 0 && lastSign ? rows.findIndex((row) => signOf(row) === lastSign) : -1;
  const visible = rows.findIndex((row) => row.getBoundingClientRect().top >= 0);
  const row = rows[nextIndex(rows.length, active, delta, remembered >= 0 ? remembered : visible)];
  if (!row) return false;
  lastSign = signOf(row);
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
  return true;
}

// 並べているときは、右に開く投稿を一つずつ替える。投稿のない一覧（受信ボックス・下書きなど）は、行を選ぶだけ
function move(delta) {
  const pane = document.querySelector('.pane--list');
  if (pane?.querySelector('a.row')) {
    const moved = stepReading(delta);
    pane.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
    return moved;
  }
  const list = area();
  // 読む画面だけのときは、↑↓ を文書のスクロールに任せる
  if (!pane && list.querySelector('.reader')) return false;
  return moveFocus(list, delta);
}

function run(action, target) {
  switch (action) {
    case 'next':
      return move(1);
    case 'prev':
      return move(-1);
    case 'back': {
      const back = area().querySelector('.nav a.glass--circle[href]');
      back?.click();
      return Boolean(back);
    }
    case 'search': {
      const input = area().querySelector('.search input');
      input?.focus();
      input?.select();
      return Boolean(input);
    }
    case 'compose': {
      // 画面にある新規ポストのボタンを押すのと同じ（人の一覧では、その人へのメンションが入る）
      const button = document.querySelector('#app [aria-label="新規ポスト"]');
      button?.click();
      return Boolean(button);
    }
    case 'leave':
      target.blur();
      return true;
    default:
      return false;
  }
}

export function startShortcuts() {
  document.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : document.body;
    const action = actionFor(event, { typing: target.matches(TYPING), dialog: Boolean(document.querySelector('dialog[open]')) });
    if (action && run(action, target)) event.preventDefault();
  });
  // 押した行を覚える（同じ投稿の行が二つあるときの印と、戻ったあとの ↑↓ の始まり）
  document.addEventListener(
    'click',
    (event) => {
      const row = event.target instanceof Element ? event.target.closest('.row') : null;
      if (!row) return;
      lastSign = signOf(row);
      pickRow(row);
    },
    true,
  );
}
