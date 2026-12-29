// 箱の一覧（pattern.inbox）と、人の投稿の一覧。受信は、フィルター・検索・「新しい投稿」の知らせを持つ。
// 検索の入力では、画面全体を組み直さない（入力欄の文字と、キーボードの位置を保つため。行だけを組み直す）。
import { el, icon } from '../dom.js';
import { npubFromHex } from '../bech32.js';
import { glassCapsule, glassCircle, nav, tip, updateLine } from '../components.js';
import { getState } from '../store.js';
import { BOXES, NARROW_KEYS, boxRows, filterRows, inboxRows, nameOf } from '../model.js';
import { copyText, isBookmarked, loadPerson, markRead, markUnread, openCompose, openMention, refresh, setFilter, setFollowing, setBlocked, toggleBookmark } from '../actions.js';
import { articleRow, blockRow, draftRow, noteRow, reactionRow, replaceRows, scheduledRow } from './rows.js';
import { composeButton, onHold } from './compose-button.js';
import { openSheet } from './sheets.js';
import { setReadingOrder } from './reader.js';
import { listHead } from './desk.js';
import { shortNpub } from '../format.js';
import { addressOf, isHex64 } from '../events.js';
import { deskMode, glideListToTop, listScrollY, scrollListToTop } from '../panes.js';
import { onPull } from '../pull.js';
import { canDictate, dictate } from '../dictate.js';

// 受信の絞り込み。選んだ項目だけ文字を出し、ほかはアイコンだけ（CSS）。名前は aria-label で持つ
const FILTERS = Object.freeze([
  ['follow', 'フォロー', 'person'],
  ['addressed', 'あなた宛て', 'at'],
  ['reactions', 'リアクション', 'heart'],
  ['all', 'すべてのイベント', 'list'],
]);

// 受信が空のとき、箱ごとに出す一文（foundation.voice の言い方）
const EMPTY = Object.freeze({
  inbox: 'フォローしている人の投稿と、あなた宛ての返信がここに届きます',
  vip: 'VIPに入れた人の投稿が、ここに出ます',
  sent: '送った投稿が、ここに出ます',
  drafts: '下書きは、ここに残ります',
  scheduled: '予約した投稿は、送る時刻までここに出ます',
  bookmarks: 'ブックマークした投稿が、ここに出ます',
  mutes: 'ブロックした人は、ここに出ます',
});

const SCROLLED_AT = 24; // これより下にいるとき、一覧の組み直しを止める

// 行から、読む画面の並び（前後の移動に使う）を作る。リアクションの行は、その投稿の並びに入れる
function readingIds(rows) {
  const ids = [];
  for (const row of rows) {
    const id = row.type === 'note' ? row.id : row.type === 'reaction' ? row.targetId : null;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// 表示オプションで「カテゴリを表示」を消しているときは、カテゴリで絞らない（隠したものでは絞らない）
const categoryOf = (s) => (s.local.view?.categories === false ? 'all' : s.local.filter);
// フィルターの条件のしるし（組み直しの判断に使う）と、一つでも選んでいるか
const narrowKeyOf = (s) => NARROW_KEYS.map((key) => (s.ui.narrow?.[key] ? '1' : '0')).join('');
const narrowed = (s) => narrowKeyOf(s).includes('1');

// 既読と未読の切り替え（右へのスワイプ）。今の状態の名前とアイコンを出す
const readAction = (unread, run) => ({ label: unread ? '既読にする' : '未読にする', icon: unread ? 'check' : 'dot', run });

function rowNodeFor(state, row, { box, isInbox }) {
  if (row.type === 'note') {
    const swipe = {
      right: isInbox || box === 'vip' ? readAction(row.unread, () => (row.unread ? markRead([row.key]) : markUnread([row.key]))) : null,
      left: row.pending || !isHex64(row.id) ? null : { label: isBookmarked(row.id) ? '保存を外す' : '保存', icon: 'bookmark', run: () => toggleBookmark(row.id) },
    };
    return noteRow(state, row, { swipe });
  }
  if (row.type === 'reaction') {
    return reactionRow(state, row, { swipe: { right: readAction(row.unread, () => (row.unread ? markRead([row.readKey]) : markUnread([row.readKey]))), left: null } });
  }
  if (row.type === 'draft') {
    return draftRow(state, row, (draft) => openCompose({ draftId: draft.id, text: draft.text, replyTo: draft.replyTo, quote: draft.quote, mentions: draft.mentions, photoUrl: draft.photoUrl, article: draft.article }));
  }
  if (row.type === 'article') {
    const node = articleRow(state, row);
    if (!row.pending) onHold(node, () => openSheet({ kind: 'article', address: addressOf(row.event) }));
    return node;
  }
  if (row.type === 'scheduled') return scheduledRow(state, row, (item) => openSheet({ kind: 'scheduled', ticket: item.ticket }));
  if (row.type === 'mute') return blockRow(state, row, (pubkey) => setBlocked(pubkey, false));
  return null;
}

// 箱の一覧（受信・VIP・送信済み・下書き・予約・ブックマーク・ブロック）
export function boxView(state, box) {
  const isInbox = box === 'inbox';
  const title = BOXES[box]?.title ?? '';
  const searchable = box !== 'mutes' && box !== 'drafts' && box !== 'scheduled';
  const dated = isInbox || box === 'vip' || box === 'sent' || box === 'bookmarks'; // 題の下に「アップデート」の一行を出す箱
  let search = '';
  let shown = null; // 受信で、今表示している行の鍵（読んでいる位置では、行を入れ替えない）
  const seen = new Set(); // 「未読のみ」のあいだに出した行の鍵（並べているとき、読んだ行を消さないため）
  let mode = ''; // フィルターと検索の組み。変わったら、行を一から組み直し、先頭から見せる

  const status = el('p', { class: 'status', role: 'status' });
  const empty = el('p', { class: 'empty', hidden: true });
  const list = el('div', { class: 'rows' });
  const chipButtons = FILTERS.map(([value, label, iconName]) => [
    value,
    el('button', { class: 'chip', type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-label': label, title: label, onclick: () => setFilter(value) }, icon(iconName), el('span', { class: 'chip__text', text: label })),
  ]);
  const chips = isInbox ? el('div', { class: 'chips', role: 'tablist', 'aria-label': 'フィルター' }, ...chipButtons.map(([, button]) => button)) : null;
  const capsule = isInbox ? glassCapsule({ text: '新しい投稿', label: '新しい投稿を表示', onClick: glideListToTop }) : null;
  if (capsule) {
    capsule.classList.add('new-posts');
    capsule.hidden = true;
  }

  const input = searchable
    ? el('input', { type: 'search', placeholder: '検索', enterkeyhint: 'search', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': `${title}を検索` })
    : null;
  input?.addEventListener('input', () => {
    search = input.value;
    paint(getState());
  });
  const mic = input && canDictate() ? el('button', { class: 'search__mic', type: 'button' }, icon('mic')) : null;
  if (mic) dictate(input, mic, box);

  const rowsOf = (s) => {
    // 一覧と読む画面を並べているとき、「未読のみ」で開いた行がその場で消えると、次へ進めない。絞り込みを替えるまで残す
    if (isInbox && s.ui.unreadOnly && deskMode() === 'three') {
      const options = { filter: categoryOf(s), search, narrow: s.ui.narrow };
      const unread = filterRows(s, inboxRows(s), { ...options, unreadOnly: true });
      for (const row of unread) seen.add(row.key);
      return filterRows(s, inboxRows(s), { ...options, unreadOnly: false }).filter((row) => seen.has(row.key));
    }
    if (isInbox) return filterRows(s, inboxRows(s), { filter: categoryOf(s), unreadOnly: s.ui.unreadOnly, search, narrow: s.ui.narrow });
    return filterRows(s, boxRows(s, box), { search });
  };

  const paint = (s) => {
    status.textContent = dated ? updateLine(s.sync) : '';
    if (chips) chips.hidden = s.local.view?.categories === false;
    for (const [value, button] of chipButtons) button.setAttribute('aria-selected', String(s.local.filter === value));

    const nextMode = `${categoryOf(s)}|${s.ui.unreadOnly}|${narrowKeyOf(s)}|${search}`;
    if (nextMode !== mode) {
      // 別の一覧になるので、先頭から見せる。最初に描くときは動かさない（戻ったときの位置は、main.js が決める）
      if (mode) scrollListToTop('auto');
      mode = nextMode;
      shown = null;
      seen.clear();
    }
    const rows = rowsOf(s);
    let visible = rows;
    if (isInbox && shown && listScrollY() >= SCROLLED_AT) {
      // 読んでいる位置では、行は動かさない。表示している行の今の状態だけを反映し、新しい投稿の数を知らせる
      const byKey = new Map(rows.map((row) => [row.key, row]));
      visible = [...shown].map((key) => byKey.get(key)).filter(Boolean);
      const fresh = rows.filter((row) => !shown.has(row.key)).length;
      capsule.hidden = fresh === 0;
      capsule.textContent = `新しい投稿 ${fresh}件`;
    } else {
      shown = new Set(rows.map((row) => row.key));
      if (capsule) capsule.hidden = true;
    }

    replaceRows(list, visible.map((row) => rowNodeFor(s, row, { box, isInbox })).filter(Boolean));
    setReadingOrder(readingIds(visible));
    empty.hidden = visible.length > 0;
    if (!empty.hidden) {
      if (search) empty.textContent = '見つかりませんでした';
      else if (isInbox && narrowed(s)) empty.textContent = '条件に合う投稿はなく、フィルターを外すと、ここに出ます。';
      else if (isInbox && s.ui.unreadOnly) empty.textContent = '未読はありません';
      else empty.textContent = EMPTY[box] ?? '';
    }
  };

  // パソコン：上に検索と見出しを留め、下のバーは置かない。種類（フォロー・あなた宛てなど）は、左の行き先の列で選ぶ（desk.js）
  const openMore = () => openSheet(isInbox ? { kind: 'inbox-view' } : { kind: 'box-menu', box });
  const desk = () =>
    el(
      'section',
      { class: 'screen screen--plain', 'aria-label': title },
      listHead({ title, status, input, onFilter: isInbox ? () => openSheet({ kind: 'inbox-filter' }) : null, onMore: openMore }),
      el('main', { class: 'page' }, empty, list),
      capsule,
    );

  const phone = () => el(
    'section',
    { class: 'screen screen--plain', 'aria-label': title },
    nav({
      start: glassCircle({ icon: 'back', label: '受信ボックス', href: '#/mailboxes' }),
      title,
      end: glassCircle({ icon: 'more', label: 'その他', onClick: openMore }),
    }),
    el('main', { class: 'page' }, el('h1', { class: 'large-title', text: title }), status, chips, empty, list),
    capsule,
    el(
      'footer',
      { class: 'dock' },
      isInbox ? glassCircle({ icon: 'filter', label: 'フィルター', onClick: () => openSheet({ kind: 'inbox-filter' }) }) : null,
      input ? el('label', { class: 'glass glass--capsule search', title: tip('検索', '/') }, icon('search'), input, mic) : null,
      composeButton({ onClick: () => openCompose() }),
    ),
  );
  const node = deskMode() === 'one' ? phone() : desk();
  if (dated) onPull(node, refresh);

  // 受信で、一番上にいるときだけ、行を新しい状態に組み直す。下にいるときは「新しい投稿」の知らせだけを更新する
  const onScroll = () => {
    if (isInbox && listScrollY() < SCROLLED_AT && capsule && !capsule.hidden) paint(getState());
  };
  // capture：並べているときは、文書ではなく左の一覧がスクロールする
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });

  paint(state);
  return {
    node,
    update: paint,
    destroy: () => window.removeEventListener('scroll', onScroll, { capture: true }),
  };
}

// 人の投稿の一覧（その人の名前とフォロー。VIP・ブロックは「…」から）。開いたら、その人の投稿をリレーから読む
export function personView(state, pubkey) {
  const heading = el('h1', { class: 'large-title' });
  // 省略した Nostr ID。押すと、全部（npub）をコピーする
  const subline = el(
    'button',
    { class: 'person-id', type: 'button', 'aria-label': 'Nostr IDをコピー', onclick: () => void copyText(npubFromHex(pubkey)) },
    el('span', { text: shortNpub(pubkey) }),
    icon('copy'),
  );
  const status = el('p', { class: 'status', role: 'status' });
  const empty = el('p', { class: 'empty', hidden: true });
  const list = el('div', { class: 'rows' });
  let loading = true;
  let failed = false;
  let writing = false;

  const follow = el('button', { class: 'button person-follow', type: 'button', hidden: state.me?.pubkey === pubkey });
  const send = (next) => {
    writing = true;
    const done = setFollowing(pubkey, next); // Face ID は、押した処理の中で準備する
    paint(getState());
    void done.finally(() => {
      writing = false;
      paint(getState());
    });
  };
  follow.addEventListener('click', () => {
    if (!getState().follows.has(pubkey)) {
      send(true);
      return;
    }
    // 外すときは確かめる（連絡先アプリと同じ）
    openSheet({ kind: 'confirm', title: 'フォロー', message: `${nameOf(getState(), pubkey)}のフォローを外しますか？`, label: 'フォローを外す', run: () => send(false) });
  });

  const node = el(
    'section',
    { class: 'screen screen--plain', 'aria-label': 'この人の投稿' },
    nav({
      start: glassCircle({ icon: 'back', label: '戻る', href: '#/box/inbox' }),
      title: '',
      end: glassCircle({ icon: 'more', label: 'その他', onClick: () => openSheet({ kind: 'person-menu', pubkey }) }),
    }),
    el('main', { class: 'page' }, heading, subline, follow, status, empty, list),
    // この人の一覧から書く新規ポストは、この人へのメンションを入れて開く（「メール」で人から新規メールを書くのと同じ）
    el('footer', { class: 'dock' }, composeButton({ onClick: () => openMention(pubkey) })),
  );
  const paint = (s) => {
    heading.textContent = nameOf(s, pubkey);
    const following = s.follows.has(pubkey);
    follow.className = `button person-follow ${following ? 'button--quiet' : 'button--primary'}`;
    follow.textContent = writing ? '送っています…' : following ? 'フォロー中' : 'フォロー';
    follow.disabled = writing;
    status.textContent = loading ? 'リレーから読んでいます…' : failed ? 'リレーから読めませんでした' : '';
    const rows = filterRows(s, boxRows(s, `person:${pubkey}`), {});
    replaceRows(list, rows.map((row) => noteRow(s, row)));
    setReadingOrder(readingIds(rows));
    empty.hidden = loading || rows.length > 0;
    empty.textContent = failed ? 'この人の投稿は、まだ端末にありません。' : 'この人の投稿は、見つかりませんでした。';
  };
  paint(state);
  let alive = true;
  let reading = null;
  const load = () => {
    reading ??= loadPerson(pubkey).then((ok) => {
      reading = null;
      loading = false;
      failed = !ok;
      if (alive) paint(getState());
    });
    return reading;
  };
  // 画面を組み立て終わってから読む
  queueMicrotask(load);
  onPull(node, () => {
    loading = true;
    paint(getState());
    return load();
  });
  return {
    node,
    update: paint,
    destroy: () => {
      alive = false;
    },
  };
}
