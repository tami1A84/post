// メールボックス（pattern.mailboxes）：箱を選ぶだけの画面。受信の戻るボタンからここへ来る（いちばん上の親）。
// 件数を出すのは、受信のあなた宛ての未読と、下書き・予約の数だけ（フォローしている人の未読は数えない）。
import { el, icon } from '../dom.js';
import { glassCapsule, homeScreenNotice, nav, refreshCircle, tip, updateLine } from '../components.js';
import { BOXES, draftCount, nameOf, scheduledCount, unreadCount } from '../model.js';
import { openCompose, refresh } from '../actions.js';
import { onPull } from '../pull.js';
import { openSheet } from './sheets.js';

let collapsed = false; // アカウントの下の箱をたたんでいるか（画面を開き直すと、また開く）

function cell(state, id) {
  const meta = BOXES[id];
  const end = [];
  if (id === 'inbox') {
    const count = unreadCount(state);
    if (count > 0) {
      end.push(el('span', { class: 'seal-dot', 'aria-hidden': 'true' }), el('span', { class: 'cell__count', text: String(count), 'aria-label': `あなた宛ての未読 ${count}件` }));
    }
  }
  if (id === 'drafts' || id === 'scheduled') {
    const count = id === 'drafts' ? draftCount(state) : scheduledCount(state);
    if (count > 0) end.push(el('span', { class: 'cell__count', text: String(count) }));
  }
  return el(
    'a',
    { class: 'cell', href: `#/box/${id}` },
    icon(meta.icon, 'cell__icon'),
    el('span', { class: 'cell__title', text: meta.title }),
    el('span', { class: 'cell__end' }, ...end, icon('chevron', 'chev')),
  );
}

// 表示する箱（箱の並びは端末の記録に従う）。group は a（受信・VIP）か b（残り）
function boxesIn(state, group) {
  return state.local.boxes.filter((box) => box.visible && BOXES[box.id].group === group).map((box) => box.id);
}

export function mailboxesView(state) {
  let last = state;
  // 上と下のバーと本文の入れ物は一度だけ作り、中身だけを組み直す（引っ張って更新の途中で、動きが切れないように）
  const main = el('main', { class: 'page' });
  const again = refreshCircle(refresh);

  const build = (s) => {
    last = s;
    if (again) again.disabled = s.sync.status === 'loading';
    // 自分の見出しは名前だけを出す。名前がないときは npub でなく「ユーザー名」
    const name = s.me ? nameOf(s, s.me.pubkey, { fallback: 'ユーザー名' }) : '';
    main.replaceChildren(
      el('h1', { class: 'large-title', text: '受信ボックス' }),
      el('p', { class: 'status', role: 'status', text: updateLine(s.sync) }),
      el('div', { class: 'group' }, ...boxesIn(s, 'a').map((id) => cell(s, id))),
      el(
        'div',
        { class: 'account' },
        el('button', { class: 'account__name', type: 'button', text: name, onclick: () => openSheet({ kind: 'account' }) }),
        el(
          'button',
          {
            class: 'account__toggle',
            type: 'button',
            'aria-expanded': String(!collapsed),
            'aria-label': collapsed ? 'アカウントの箱を開く' : 'アカウントの箱をたたむ',
            onclick: () => {
              collapsed = !collapsed;
              build(last);
            },
          },
          icon(collapsed ? 'down' : 'up', 'chev'),
        ),
      ),
      ...(collapsed ? [] : [el('div', { class: 'group' }, ...boxesIn(s, 'b').map((id) => cell(s, id)))]),
    );
  };

  const node = el(
    'section',
    { class: 'screen screen--plain', 'aria-label': '受信ボックス' },
    nav({
      end: [again, glassCapsule({ text: '編集', label: '受信ボックスを編集', onClick: () => openSheet({ kind: 'boxes' }) })],
    }),
    main,
    el(
      'footer',
      { class: 'dock' },
      el('button', { class: 'glass glass--circle dock__end', type: 'button', 'aria-label': '新規ポスト', title: tip('新規ポスト', 'N'), onclick: () => openCompose() }, icon('compose')),
    ),
    // ホーム画面への案内は、閉じたあとは出さない（端末に覚える。homeScreenNotice が判断する）
    homeScreenNotice(),
  );

  build(state);
  onPull(node, refresh);
  return { node, update: build };
}
