// 起動と画面の切り替え。状態が変わるたびに、いまの経路の画面を描く。同じ経路なら、中身だけを組み直す。
// 経路の変化（戻る・進む・置き換え）は history.js が向きを決め、画面の切り替えの動きは、その向きに従う。
import { getState, subscribe } from './store.js';
import { parseRoute } from './router.js';
import { replaceHash, settle, startHistory } from './history.js';
import { clearNotice, leaveAccount, noteHidden, noteShown, openMention, setPressing, saveNow, startSession } from './actions.js';
import { checkSupport, rememberedMe } from './signin.js';
import { welcomeView } from './screens/welcome.js';
import { mailboxesView } from './screens/mailboxes.js';
import { boxView, personView } from './screens/box.js';
import { emptyReader, readerView } from './screens/reader.js';
import { renderSheets } from './screens/sheets.js';
import { renderCompose } from './screens/compose.js';
import { keysView } from './screens/keys.js';
import * as keys from './keys.js';
import { el } from './dom.js';
import { THREE, TWO, deskMode, listScrollY, setOpenNote } from './panes.js';
import { deskFrame } from './screens/desk.js';
import { startShortcuts } from './shortcuts.js';
import { pageScrollY } from './scroll-lock.js';
import { followVisualViewport } from './keyboard.js';
import { answerHere } from './here.js';
import { watchOtherTabs } from './other-tab.js';
import { followSigner } from './signer-sheets.js';
import { rememberTarget } from './after-signin.js';

const app = document.getElementById('app');
const scrollMemory = new Map(); // 経路 → 離れたときのスクロール位置（戻ったときに、そこへ戻す）
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// 画面を置く場所。ふだんは一つ（single）。パソコンでは、上の帯と行き先の列（desk）のとなりに置く（foundation.desktop）。
// 2列なら右の画面（mainPane）、3列なら一覧（listPane）と読む画面（readPane）。
// mounted は { key, view }
const single = { host: app, mounted: null };
const mainPane = { host: el('div', { class: 'pane--main' }), mounted: null };
const listPane = { host: el('div', { class: 'pane pane--list' }), mounted: null };
const readPane = { host: el('div', { class: 'pane--read' }), mounted: null };
let desk = null; // 上の帯と行き先の列（パソコンで、初めて要るときに作る）
let mode = 'one'; // 'one' | 'two' | 'three'（panes.js）
let listRoute = { name: 'box', box: 'inbox' }; // 最後に開いた一覧
let readRoute = null; // 3列のとき、右に開いている投稿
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
  if (['mailboxes', 'box', 'person', 'note', 'keys'].includes(route.name)) {
    if (signedIn) return null;
    // 連絡先からのメンションなどは、サインインのあとに開く（after-signin.js）
    rememberTarget(location.hash);
    return '#/welcome';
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
    default:
      return welcomeView(state);
  }
}

const scrollOf = (slot) => (slot === listPane ? slot.mounted.view.node.scrollTop : pageScrollY());

function unmount(slot) {
  if (!slot.mounted) return;
  scrollMemory.set(slot.mounted.key, scrollOf(slot));
  slot.mounted.view.destroy?.();
  slot.mounted = null;
}

function mount(slot, route, direction) {
  const key = keyOf(route);
  unmount(slot);
  const view = buildView(route, getState());
  slot.host.replaceChildren(view.node);
  slot.mounted = { key, view };
  const top = (direction === 'back' ? scrollMemory.get(key) : undefined) ?? 0;
  if (slot === listPane) {
    view.node.scrollTop = top;
    slot.host.toggleAttribute('data-scrolled', view.node.scrollTop > 40);
  } else window.scrollTo(0, top);
}

// 同じ経路なら中身だけを組み直し、違えば画面を替える
function show(slot, route, direction) {
  if (slot.mounted?.key === keyOf(route)) slot.mounted.view.update?.(getState());
  else mount(slot, route, direction);
}

// 1枚・2列・3列を切り替える（ウインドウの幅が変わったとき、サインインの前後）
function arrange(next) {
  if (next === mode) return;
  for (const slot of [single, mainPane, listPane, readPane]) unmount(slot);
  readPane.host.replaceChildren();
  if (next !== 'one') desk ??= deskFrame();
  const panes = { one: [], two: [mainPane.host], three: [listPane.host, readPane.host] }[next];
  app.replaceChildren(...(next === 'one' ? [] : [desk.bar, desk.side, ...panes]));
  if (next === 'one') delete document.documentElement.dataset.desk;
  else document.documentElement.dataset.desk = next;
  document.documentElement.removeAttribute('data-scrolled');
  mode = next;
}

// 3列：一覧を替えても、右の投稿は開いたまま
function paintThree(route, direction) {
  // 右の投稿の印は、一覧を組み直す前に替える（組み直したときに、同じ行に付くように）
  setOpenNote(readRoute?.id ?? null);
  show(listPane, listRoute, direction);
  setOpenNote(readRoute?.id ?? null);
  if (readRoute) {
    show(readPane, readRoute, route.name === 'note' ? direction : 'none');
    return;
  }
  unmount(readPane);
  if (!readPane.host.hasChildNodes()) readPane.host.append(emptyReader());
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
  // 連絡先から（#/person/<公開鍵>/compose）：その人の投稿の一覧に置き換え、その人へのメンションを入れた新規ポストを開く。
  // 置き換えるので、戻ったり読み直したりしても、新規ポストは開き直さない。
  // 起動の直後（端末の保存を読む前）は名前が分からないので、保存を読み終えるまで待つ（その間は一覧だけを出す）
  if (route.name === 'person' && route.compose && getState().sync.status !== 'idle') {
    replaceHash(`#/person/${route.pubkey}`, 'none');
    openMention(route.pubkey);
    return;
  }
  renderSheets(getState());
  renderCompose(getState());
  const { ui } = getState();
  renderNotice(ui.notice, Boolean(ui.compose));

  arrange(route.name === 'welcome' ? 'one' : deskMode());
  if (mode !== 'one' && route.name === 'mailboxes') {
    replaceHash('#/box/inbox', 'none'); // 受信ボックスは、いつも左にある
    return;
  }
  if (route.name === 'note') readRoute = route;
  else if (route.name === 'welcome') {
    listRoute = { name: 'box', box: 'inbox' };
    readRoute = null;
  } else {
    listRoute = route;
    if (mode !== 'three') readRoute = null;
  }
  if (mode !== 'one') desk.update(getState(), listRoute);
  if (mode === 'three') {
    paintThree(route, direction);
    return;
  }
  if (mode === 'two') {
    show(mainPane, route, direction);
    return;
  }

  if (single.mounted?.key === keyOf(route)) {
    single.mounted.view.update?.(getState());
    return;
  }
  if (animate && !reduceMotion() && typeof document.startViewTransition === 'function') {
    document.documentElement.dataset.direction = direction;
    turning = true;
    const transition = document.startViewTransition(() => mount(single, route, direction));
    transition.finished.finally(() => {
      turning = false;
      if (queued) {
        queued = false;
        paint();
      }
    });
    return;
  }
  mount(single, route, direction);
}

// 隅のゴーストに答える、いま開いている投稿（here.js）。3列のときは、一覧を替えても右に開いたままの投稿
function opened() {
  const me = getState().me?.pubkey;
  if (!me) return null;
  const route = parseRoute(location.hash);
  const note = route.name === 'note' ? route : mode === 'three' ? readRoute : null;
  return note ? { me, kind: 'post', id: note.id } : { me };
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
      noteHidden();
      void saveNow();
      keys.hideRevealed();
    } else {
      void noteShown();
    }
  });
  window.addEventListener('pagehide', () => void saveNow());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void noteShown();
  });
  // 押しているあいだは、同期の途中の分で一覧を組み直さない（actions.js）
  for (const [type, pressed] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]]) {
    window.addEventListener(type, () => setPressing(pressed), { passive: true, capture: true });
  }
  // 大きなタイトルが上へ行ったら、上のバーに小さなタイトルを出す（foundation.layout）
  window.addEventListener(
    'scroll',
    () => {
      if (mode === 'three') listPane.host.toggleAttribute('data-scrolled', listScrollY() > 40);
      else document.documentElement.toggleAttribute('data-scrolled', pageScrollY() > 40);
    },
    { passive: true, capture: true }, // 並べているときは、文書ではなく一覧の列のスクロールを見る
  );

  // パソコン：ウインドウの幅が変わったら、列の数を替える（foundation.desktop）
  for (const query of [TWO, THREE]) window.matchMedia(query).addEventListener('change', () => paint());
  // 並べて読んでいるあいだに一覧から別の投稿を開いたら、置き換える（一つずつ履歴に残すと、戻るのに何度も押すことになるため）
  listPane.host.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const href = event.target.closest?.('a.row')?.getAttribute('href');
    // 記事の行は、アプリの外のページ（/a/…）を開くので、そのまま
    if (!href?.startsWith('#') || parseRoute(location.hash).name !== 'note') return;
    event.preventDefault();
    replaceHash(href, 'none');
  });
  startShortcuts();

  // キーボードが出ても、シートを見えている場所に収め、入力欄を見える位置に戻す（共通部品、foundation.family）
  followVisualViewport();
  followSigner();
  // サインアウトなら、読み直す前に、このタブでもアカウントを片づける（離れるときの saveNow が、消した分を書き戻さないように）
  const reload = () => location.reload();
  watchOtherTabs(() => getState().me?.pubkey ?? null, (next) => (next ? reload() : void leaveAccount().finally(reload)));

  answerHere(opened);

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
