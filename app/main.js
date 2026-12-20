// 起動と画面の切り替え。状態が変わるたびに、いまの経路の画面を描く。同じ経路なら、中身だけを組み直す。
// 経路の変化（戻る・進む・置き換え）は history.js が向きを決め、画面の切り替えの動きは、その向きに従う。
import { getState, subscribe } from './store.js';
import { parseRoute } from './router.js';
import { replaceHash, settle, startHistory } from './history.js';
import { clearNotice, refresh, saveNow, startSession } from './actions.js';
import { checkSupport, rememberedMe } from './signin.js';
import { welcomeView } from './screens/welcome.js';
import { mailboxesView } from './screens/mailboxes.js';
import { boxView, personView } from './screens/box.js';
import { readerView } from './screens/reader.js';
import { renderSheets } from './screens/sheets.js';
import { renderCompose } from './screens/compose.js';
import { keysView } from './screens/keys.js';
import { relaysView } from './screens/relays.js';
import * as keys from './keys.js';

const app = document.getElementById('app');
const scrollMemory = new Map(); // 経路 → 離れたときのスクロール位置（戻ったときに、そこへ戻す）
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let mounted = null; // { key, view }
let turning = false; // 画面を切り替えている途中（終わったあとで、たまった描き直しをする）
let queued = false;

function keyOf(route) {
  switch (route.name) {
    case 'box':
      return `box:${route.box}`;
    case 'person':
      return `person:${route.pubkey}`;
    case 'note':
      return `note:${route.id}`;
    default:
      return route.name;
  }
}

// アカウントがないときは初回の画面へ。あるときは、初回の画面と、見つからない場所は受信へ
function guard(route) {
  const signedIn = Boolean(getState().me);
  if (route.name === 'root' || route.name === 'notFound') return signedIn ? '#/box/inbox' : '#/welcome';
  if (route.name === 'welcome') return signedIn ? '#/box/inbox' : null;
  if (['mailboxes', 'box', 'person', 'note', 'keys', 'relays'].includes(route.name)) {
    return signedIn ? null : '#/welcome';
  }
  return null;
}

function buildView(route, state) {
  switch (route.name) {
    case 'mailboxes':
      return mailboxesView(state);
    case 'box':
      return boxView(state, route.box);
    case 'person':
      return personView(state, route.pubkey);
    case 'note':
      return readerView(state, route.id);
    case 'keys':
      return keysView(state);
    case 'relays':
      return relaysView(state);
    default:
      return welcomeView(state);
  }
}

// ステータスバーの帯（theme-color）は、いま開いている画面の地と同じ色にする。受信ボックスなど --bg-grouped の画面は、その色（platform.safari）。
// ライトとダークが変わったときも、書き直す
const schemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
function syncThemeColor(node) {
  const token = node?.classList.contains('screen--grouped') ? '--bg-grouped' : '--bg-plain';
  const color = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const scheme = schemeQuery.matches ? 'dark' : 'light';
  document.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`)?.setAttribute('content', color);
}
schemeQuery.addEventListener('change', () => syncThemeColor(mounted?.view.node));

function mount(route, direction) {
  const key = keyOf(route);
  if (mounted) {
    scrollMemory.set(mounted.key, window.scrollY);
    mounted.view.destroy?.();
  }
  const view = buildView(route, getState());
  app.replaceChildren(view.node);
  mounted = { key, view };
  syncThemeColor(view.node);
  const remembered = direction === 'back' ? scrollMemory.get(key) : undefined;
  window.scrollTo(0, remembered ?? 0);
}

// 操作の結果の一行（「コピーしました」「下書きに残しました」など）。数秒で消える。トーストは使わない（platform.safari）。
// 書きかけの投稿が開いているあいだは、その中に出す（compose.js）ので、ここでは出さない（シートの下に隠れるため）
const NOTICE_MS = 6000;
let shownNotice = '';
let noticeTimer = null;

function renderNotice(message, hidden) {
  const slot = document.getElementById('notice-line');
  if (message !== shownNotice) {
    shownNotice = message;
    clearTimeout(noticeTimer);
    slot.textContent = message;
    if (message) noticeTimer = setTimeout(clearNotice, NOTICE_MS);
  }
  slot.hidden = !message || hidden;
}

// 描く。animate が true のときだけ、向きに合わせて画面を切り替える（戻るボタンのときは、重ねない）
function paint({ animate = false, direction = 'none' } = {}) {
  if (turning) {
    queued = true;
    return;
  }
  const route = parseRoute(location.hash);
  const to = guard(route);
  if (to) {
    replaceHash(to, 'none');
    return;
  }
  renderSheets(getState());
  renderCompose(getState());
  const { ui } = getState();
  renderNotice(ui.notice, Boolean(ui.compose));

  const key = keyOf(route);
  if (mounted && mounted.key === key) {
    mounted.view.update?.(getState());
    return;
  }
  if (animate && !reduceMotion() && typeof document.startViewTransition === 'function') {
    document.documentElement.dataset.direction = direction;
    turning = true;
    const transition = document.startViewTransition(() => mount(route, direction));
    transition.finished.finally(() => {
      turning = false;
      if (queued) {
        queued = false;
        paint();
      }
    });
    return;
  }
  mount(route, direction);
}

function start() {
  startHistory();
  window.addEventListener('hashchange', () => {
    const { direction, animate } = settle();
    paint({ animate, direction });
    // 書き出した秘密鍵は、画面を離れたら消す。描き直しのあとに行う（移動の動きを止めないため）
    queueMicrotask(() => keys.hideRevealed());
  });
  subscribe(() => paint());

  // 端末のアプリを閉じるとき：保存する。戻ってきたとき：読み直す（新しい投稿を取る）。隠れるときは、書き出した秘密鍵も消す
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void saveNow();
      keys.hideRevealed();
    } else {
      void refresh();
    }
  });
  window.addEventListener('pagehide', () => void saveNow());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void refresh();
  });
  // 大きなタイトルが上へ行ったら、上のバーに小さなタイトルを出す（foundation.layout）
  window.addEventListener(
    'scroll',
    () => {
      document.documentElement.toggleAttribute('data-scrolled', window.scrollY > 40);
    },
    { passive: true },
  );

  const remembered = rememberedMe();
  if (remembered) void startSession(remembered.pubkey);
  void checkSupport();
  paint();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
}

start();
