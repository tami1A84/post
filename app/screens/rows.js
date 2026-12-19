// 一覧の行。受信・箱の中身・返信の一覧で同じ形を使う（pattern.inbox）。
// 行は、リンクか、ボタンか、ただの要素のどれか。投稿の本文は、文字として出す（innerHTML は使わない）。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { avatarTransitionName, timeLabel } from '../format.js';
import { hasImage } from '../content.js';
import { neventFromHex } from '../bech32.js';
import { isHex64 } from '../events.js';
import { nameOf, profileOf, symbolOf } from '../model.js';

// 投稿へのリンク（#/e/…）。投稿の id が16進でないもの（送信中）はリンクにしない
export function noteHref(id, author) {
  if (!isHex64(id)) return null;
  try {
    return `#/e/${neventFromHex(id, { author })}`;
  } catch {
    return `#/e/${id}`;
  }
}

export function personHref(pubkey) {
  return `#/person/${pubkey}`;
}

// 本文の頭（行の2行目。CSS で2行に省く）。改行は空白にする
export function headOf(content, max = 160) {
  return String(content ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// 行の見出し（名前）：自分の投稿は「自分」
function authorName(state, pubkey) {
  return pubkey === state.me?.pubkey ? '自分' : nameOf(state, pubkey);
}

// 行を、スワイプで操作できるようにする（ガイド：右で既読、左でブックマーク）。
// 画面の左端から20px以内で始まった横の動きは、Safari の戻るジェスチャーに譲る
export function attachSwipe(node, { right, left }) {
  let startX = null;
  let startY = null;
  let dx = 0;
  let active = false;
  let moved = false;
  node.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.clientX < 20) return;
    startX = event.clientX;
    startY = event.clientY;
    dx = 0;
    active = true;
    moved = false;
  });
  node.addEventListener('pointermove', (event) => {
    if (!active) return;
    dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!moved && Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
      active = false;
      return;
    }
    if (Math.abs(dx) > 8) moved = true;
    if (moved) node.style.transform = `translateX(${Math.max(-96, Math.min(96, dx))}px)`;
  });
  const finish = () => {
    if (!active) return;
    active = false;
    node.style.transform = '';
    if (dx > 72) right?.();
    else if (dx < -72) left?.();
  };
  node.addEventListener('pointerup', finish);
  node.addEventListener('pointercancel', () => {
    active = false;
    node.style.transform = '';
  });
  // スワイプのあとの「押した」は、開かないようにする
  node.addEventListener(
    'click',
    (event) => {
      if (!moved) return;
      event.preventDefault();
      event.stopPropagation();
      moved = false;
    },
    true,
  );
}

// 投稿の行（受信・送信済み・VIP・ブックマーク・人の投稿、返信）。row は model.js の行
export function noteRow(state, row, { swipe = null } = {}) {
  const { event, id, author, unread, pending, addressed, label, mine } = row;
  const profile = profileOf(state, author);
  const name = mine ? '自分' : nameOf(state, author);
  const parentPubkey = event.tags.find((tag) => tag[0] === 'p' && isHex64(tag[1]) && tag[1] !== author)?.[1] ?? null;
  const replyLine = label === 'reply' && parentPubkey ? `返信先：${authorName(state, parentPubkey)}` : label === 'reply' ? '返信' : null;
  const photo = hasImage(event.content);
  const body = headOf(event.content);
  const href = noteHref(id, author);
  const stamp = addressed
    ? icon(label === 'reply' ? 'reply' : 'at', 'icon--stamp')
    : null;
  const dot = unread
    ? el('span', { class: 'dot', role: 'img', 'aria-label': '未読' })
    : el('span', { class: 'dot dot--off', 'aria-hidden': 'true' });
  const content = el(
    'span',
    { class: 'row__text' },
    el(
      'span',
      { class: 'row__top' },
      el('span', { class: unread ? 'row__name row__name--unread' : 'row__name', text: name }),
      stamp ? el('span', { class: 'row__stamp', 'aria-label': label === 'reply' ? '返信' : 'メンション' }, stamp) : null,
      el('time', { class: 'row__time', datetime: new Date(event.created_at * 1000).toISOString(), text: timeLabel(event.created_at) }),
      el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron')),
    ),
    replyLine ? el('span', { class: 'row__reply', text: replyLine }) : null,
    pending ? el('span', { class: 'row__pending', role: 'status', text: '送信中' }) : null,
    el('span', { class: 'row__body' }, body || '（本文なし）', photo ? el('span', { class: 'row__photo', text: '　写真' }) : null),
  );
  const children = [
    dot,
    avatar({ picture: profile.picture, name, transition: avatarTransitionName(id) }),
    content,
  ];
  const classes = ['row', unread ? 'row--unread' : '', pending ? 'row--pending' : ''].filter(Boolean).join(' ');
  const node = href
    ? el('a', { class: classes, href, 'data-id': id }, ...children)
    : el('div', { class: classes, 'data-id': id }, ...children);
  if (swipe) attachSwipe(node, swipe);
  return node;
}

// リアクションの行：同じ投稿へのリアクションを1行にまとめる（名前は2人まで、絵文字は3種類まで）
export function reactionRow(state, row, { swipe = null } = {}) {
  const people = row.items.map((item) => item.pubkey);
  const names = people.slice(0, 2).map((pubkey) => nameOf(state, pubkey));
  const others = people.length - names.length;
  const who = others > 0 ? `${names.join('、')}ほか${others}人` : names.join('、');
  const symbols = [...new Set(row.items.map((item) => symbolOf(item.content)))].slice(0, 3);
  const target = row.target;
  const quote = target ? headOf(target.content, 80) : '';
  const href = noteHref(row.targetId, target?.pubkey);
  const dot = row.unread ? el('span', { class: 'dot', role: 'img', 'aria-label': '未読' }) : el('span', { class: 'dot dot--off', 'aria-hidden': 'true' });
  const avatarName = names[0] ?? '';
  const first = row.items[0]?.pubkey;
  const content = el(
    'span',
    { class: 'row__text' },
    el(
      'span',
      { class: 'row__top' },
      el('span', { class: row.unread ? 'row__name row__name--unread' : 'row__name', text: who }),
      el('span', { class: 'row__stamp', 'aria-label': 'リアクション' }, icon('heart', 'icon--stamp')),
      el('time', { class: 'row__time', datetime: new Date(row.at * 1000).toISOString(), text: timeLabel(row.at) }),
      el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron')),
    ),
    el('span', { class: 'row__reactions', text: symbols.join(' ') }),
    quote ? el('span', { class: 'row__quote', text: quote }) : null,
  );
  const firstPicture = first ? profileOf(state, first).picture : '';
  const children = [dot, avatar({ picture: firstPicture, name: avatarName }), content];
  const classes = ['row', 'row--reaction', row.unread ? 'row--unread' : ''].filter(Boolean).join(' ');
  const node = href ? el('a', { class: classes, href, 'data-key': row.key }, ...children) : el('div', { class: classes, 'data-key': row.key }, ...children);
  if (swipe) attachSwipe(node, swipe);
  return node;
}

// 下書きの行（押すと、新規ポストのシートで続きを書ける）
export function draftRow(state, row, onOpen) {
  const draft = row.draft;
  const title = draft.replyTo ? '返信の下書き' : '新しい投稿';
  return el(
    'button',
    { class: 'row row--draft', type: 'button', onclick: () => onOpen(draft) },
    el('span', { class: 'dot dot--off', 'aria-hidden': 'true' }),
    el('span', { class: 'avatar avatar--row avatar--fallback', 'aria-hidden': 'true', text: '下' }),
    el(
      'span',
      { class: 'row__text' },
      el('span', { class: 'row__top' }, el('span', { class: 'row__name', text: title }), el('time', { class: 'row__time', text: timeLabel(row.at) }), el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron'))),
      el('span', { class: 'row__body', text: headOf(draft.text) || '（本文なし）' }),
    ),
  );
}

// ミュートの行：名前と「ミュート中」。押すと、解除の確認を出す
export function muteRow(state, row, onUnmute) {
  const profile = profileOf(state, row.pubkey);
  const name = nameOf(state, row.pubkey);
  return el(
    'div',
    { class: 'row row--mute' },
    avatar({ picture: profile.picture, name }),
    el('span', { class: 'row__text' }, el('span', { class: 'row__top' }, el('span', { class: 'row__name', text: name })), el('span', { class: 'row__body', text: 'ミュート中' })),
    el('button', { class: 'button button--text', type: 'button', onclick: () => onUnmute(row.pubkey), text: '解除' }),
  );
}
