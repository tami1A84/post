// パソコンの画面の枠（foundation.desktop）：いちばん上の帯、行き先の列、一覧の見出し。
// 組み立ては「メール」の Web 版を手本にする（オーナーの依頼、2026-12-26）。中身と言葉は、iPhone の受信ボックスと同じ。
import { el, icon } from '../dom.js';
import { avatar, tip } from '../components.js';
import { openCompose, openMention, setFilter } from '../actions.js';
import { BOXES, draftCount, nameOf, pictureOf, scheduledCount, unreadCount } from '../model.js';
import { openSheet } from './sheets.js';

// 受信の下に並べる種類（iPhone では、受信の上の丸いボタン）。「すべてのイベント」は、受信そのものが受け持つ
const KINDS = Object.freeze([
  ['follow', 'フォロー', 'person'],
  ['addressed', 'あなた宛て', 'at'],
  ['reactions', 'リアクション', 'heart'],
]);

const SIDE_KEY = 'post.side-closed'; // 行き先の列をたたんでいるか（この端末だけ）

function readClosed() {
  try {
    return localStorage.getItem(SIDE_KEY) === '1';
  } catch {
    return false;
  }
}

export const tool = (name, label, onclick, extra = {}) => el('button', { class: 'tool', type: 'button', 'aria-label': label, title: label, onclick, ...extra }, icon(name));

// 一覧の見出し：検索、題と更新の一行、右に更新（again。ない箱もある）、フィルター、「…」。一覧をスクロールしても、上に留まる
export function listHead({ title, status, input = null, again = null, onFilter = null, onMore }) {
  return el(
    'header',
    { class: 'list-head' },
    input ? el('label', { class: 'search', title: tip('検索', '/') }, icon('search'), input) : null,
    el(
      'div',
      { class: 'list-head__row' },
      el('div', { class: 'list-head__text' }, el('h1', { class: 'large-title', text: title }), status),
      again,
      onFilter ? tool('filter', 'フィルター', onFilter) : null,
      tool('more', 'その他', onMore),
    ),
  );
}

function count(state, id) {
  if (id === 'inbox') {
    const unread = unreadCount(state);
    return unread > 0 ? [el('span', { class: 'seal-dot', 'aria-hidden': 'true' }), el('span', { class: 'side__count', text: String(unread), 'aria-label': `あなた宛ての未読 ${unread}件` })] : [];
  }
  const number = id === 'drafts' ? draftCount(state) : id === 'scheduled' ? scheduledCount(state) : 0;
  return number > 0 ? [el('span', { class: 'side__count', text: String(number) })] : [];
}

// 受信の種類を選ぶ：受信を開き、その種類に絞る
const choose = (filter) => (event) => {
  event.preventDefault();
  if (location.hash !== '#/box/inbox') location.hash = '#/box/inbox';
  setFilter(filter);
};

function sideItem({ href, name, text, current, end = [], child = false, onclick }) {
  return el(
    'a',
    { class: child ? 'side__item side__item--child' : 'side__item', href, 'aria-current': current ? 'page' : undefined, onclick },
    icon(name),
    el('span', { class: 'side__text', text }),
    ...end,
  );
}

// 枠を作る。main.js が一度だけ呼び、状態が変わるたびに update を呼ぶ。route は、いま開いている一覧
export function deskFrame() {
  let closed = readClosed();
  let route = null;
  const side = el('nav', { class: 'pane pane--side', id: 'side', 'aria-label': '受信ボックス' });
  const toggle = tool('side', '', () => {
    closed = !closed;
    try {
      localStorage.setItem(SIDE_KEY, closed ? '1' : '0');
    } catch {
      // 覚えられなくても、開け閉めはできる
    }
    fold();
  }, { 'aria-controls': 'side' });
  const fold = () => {
    document.documentElement.toggleAttribute('data-side-closed', closed);
    toggle.setAttribute('aria-expanded', String(!closed));
    const label = closed ? '受信ボックスを開く' : '受信ボックスをたたむ';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  };
  fold();

  const account = el('button', { class: 'desk-bar__me', type: 'button', 'aria-label': 'アカウント', title: 'アカウント', onclick: () => openSheet({ kind: 'account' }) });
  const bar = el(
    'header',
    { class: 'desk-bar' },
    toggle,
    el('img', { class: 'desk-bar__icon', src: 'icons/icon-192.png', alt: '' }),
    el('span', { class: 'desk-bar__name', text: 'ポスト' }),
    // 人の一覧を開いているときは、その人へのメンションを入れて書く（iPhone の一覧のボタンと同じ）
    el('button', { class: 'tool', type: 'button', 'aria-label': '新規ポスト', title: tip('新規ポスト', 'N'), onclick: () => (route?.name === 'person' ? openMention(route.pubkey) : openCompose()) }, icon('compose')),
    account,
  );

  let shownMe = '';
  const update = (state, nextRoute) => {
    route = nextRoute;
    const box = route?.name === 'box' ? route.box : null;
    const kinds = state.local.view?.categories !== false;
    const filter = kinds ? state.local.filter : 'all';
    const items = state.local.boxes
      .filter((item) => item.visible)
      .flatMap(({ id }) => {
        const inbox = id === 'inbox';
        const item = sideItem({
          href: `#/box/${id}`,
          name: BOXES[id].icon,
          text: BOXES[id].title,
          current: box === id && (!inbox || filter === 'all'),
          end: count(state, id),
          onclick: inbox && kinds ? choose('all') : undefined,
        });
        if (!inbox || !kinds) return [item];
        return [item, ...KINDS.map(([value, text, name]) => sideItem({ href: '#/box/inbox', name, text, child: true, current: box === 'inbox' && filter === value, onclick: choose(value) }))];
      });
    // キーで選んでいる行き先は、組み直しても残す
    const focused = [...side.children].indexOf(document.activeElement);
    side.replaceChildren(...items, el('button', { class: 'side__edit', type: 'button', 'aria-label': '受信ボックスを編集', onclick: () => openSheet({ kind: 'boxes' }) }, '編集'));
    if (focused >= 0) side.children[focused]?.focus({ preventScroll: true });

    const me = state.me?.pubkey ?? '';
    const name = me ? nameOf(state, me, { fallback: 'ユーザー名' }) : '';
    const picture = me ? pictureOf(state, me) : '';
    if (`${name}\n${picture}` !== shownMe) {
      shownMe = `${name}\n${picture}`;
      account.replaceChildren(avatar({ picture, name, size: 'me' }));
    }
  };
  return { bar, side, update };
}
