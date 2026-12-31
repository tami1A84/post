// 一覧の行。受信・箱の中身・返信の一覧で同じ形を使う（pattern.inbox）。
// 行は、リンクか、ボタンか、ただの要素のどれか。投稿の本文は、文字として出す（innerHTML は使わない）。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { avatarTransitionName, scheduleLabel, timeLabel } from '../format.js';
import { isVideoUrl, rowSummaryOf } from '../content.js';
import { neventFromHex } from '../bech32.js';
import { isHex64 } from '../events.js';
import { ownArticleLink } from '../article.js';
import { writeUrlsOf } from '../relay-list.js';
import { markOpenRow } from '../panes.js';
import { customEmojiOf, emojiSegmentsOf, nameOf, pictureOf, reactionKeyOf, replyTargetOf, showPhotos } from '../model.js';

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

// 投稿の本文の頭と印。本文の中の人の参照は「@名前」で出す
function noteSummary(state, note, max) {
  return rowSummaryOf(note.content, max, (pubkey) => nameOf(state, pubkey));
}

// 行を、スワイプで操作できるようにする（ガイド：右で既読、左でブックマーク）。
// 動かすと、行の下から、その操作の名前とアイコンが出る（色は --tint と --label-on-tint。ライトもダークも読める）。
// 画面の左端から20px以内で始まった横の動きは、Safari の戻るジェスチャーに譲る。戻り値は、行を包んだ要素
export function attachSwipe(node, { right = null, left = null }) {
  const wrap = el('div', { class: 'swipe' });
  const panelRight = right ? actionPanel('right', right) : null;
  const panelLeft = left ? actionPanel('left', left) : null;
  let startX = null;
  let startY = null;
  let dx = 0;
  let active = false;
  let moved = false;
  // 動かせる長さ（＝操作が決まる長さ）は、名前とアイコンの全部が見えるところまで。短くても 96px
  let reach = 96;
  const showPanels = (offset) => {
    if (panelRight) panelRight.hidden = offset <= 0;
    if (panelLeft) panelLeft.hidden = offset >= 0;
  };
  const reachOf = (panel) => {
    const box = wrap.getBoundingClientRect();
    const parts = [...panel.children].map((child) => child.getBoundingClientRect());
    const far = panel === panelRight ? Math.max(...parts.map((part) => part.right)) - box.left : box.right - Math.min(...parts.map((part) => part.left));
    return Math.max(96, Math.ceil(far + 16));
  };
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
    if (!moved) return;
    // 操作がない向きには動かさない
    const panel = dx > 0 ? panelRight : panelLeft;
    if (!panel) {
      node.style.transform = '';
      showPanels(0);
      return;
    }
    showPanels(dx);
    reach = reachOf(panel);
    const offset = Math.max(-reach, Math.min(reach, dx));
    node.style.transform = `translateX(${offset}px)`;
  });
  const reset = () => {
    active = false;
    node.style.transform = '';
    showPanels(0);
  };
  node.addEventListener('pointerup', () => {
    if (!active) return;
    const pulled = dx;
    const needed = reach;
    reset();
    // 名前とアイコンの全部が見えるところまで動かして離したときだけ、操作する（途中で離したら戻る）
    if (pulled > 0 && panelRight && pulled >= needed) right.run();
    else if (pulled < 0 && panelLeft && -pulled >= needed) left.run();
  });
  node.addEventListener('pointercancel', reset);
  // リンクの行を、マウスで動かしたとき、ブラウザの「つかんで動かす」に取られて、スワイプが止まらないように
  node.addEventListener('dragstart', (event) => event.preventDefault());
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
  wrap.append(node);
  for (const panel of [panelRight, panelLeft]) if (panel) wrap.append(panel);
  return wrap;
}

// 行の下に出す、操作の名前とアイコン（動かした向きの面だけ見える）
function actionPanel(side, { label, icon: name }) {
  return el('div', { class: `swipe__back swipe__back--${side}`, 'aria-hidden': 'true', hidden: true }, icon(name), el('span', { class: 'swipe__label', text: label }));
}

// 本文や引用の文字と、その中のカスタム絵文字の画像（NIP-30）を、並べた節点にする。文字として組み立てる
export function textNodes(text, tags) {
  return emojiSegmentsOf(text, tags).map((segment) => (segment.type === 'emoji' ? glyphNode(`:${segment.shortcode}:`, segment) : segment.value));
}

// 絵文字の一つ：文字、またはカスタム絵文字の画像（https だけ。リファラは送らず、遅らせて読む）
export function glyphNode(key, custom) {
  if (!custom) return el('span', { class: 'glyph', text: key });
  return el('img', { class: 'emoji-img', src: custom.url, alt: key, width: 18, height: 18, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
}

// 行の頭の印：写真・動画・リンク・記事・予定・引用（予定と記事のほかの naddr は、リンクの印）。文字では出さず、同じ灰色の線のアイコンで出す。
// 文字は2行で切れるので、印は本文の頭に置く（オーナーの指示、2026-12-20）
export function markNodes({ photo, video, link, article, event, ref, quote }) {
  const marks = [];
  if (photo) marks.push(['image', '写真']);
  if (video) marks.push(['video', '動画']);
  if (link || ref) marks.push(['link', 'リンク']);
  if (article) marks.push(['article', '記事']);
  if (event) marks.push(['calendar', '予定']);
  if (quote) marks.push(['quote', '引用']);
  return marks.map(([name, label]) => el('span', { class: 'row__attach', role: 'img', 'aria-label': label }, icon(name)));
}

// 行の本文の節点：印を先に、そのあとに文字（rowSummaryOf の text）。文字も印もなければ空の配列
function summaryNodes(summary, tags) {
  return [...markNodes(summary), ...(summary.text ? textNodes(summary.text, tags) : [])];
}

const bodyOrFallback = (summary, tags) => {
  const nodes = summaryNodes(summary, tags);
  return nodes.length ? nodes : ['（本文なし）'];
};

// 行の写真の欄。「連絡先の写真を表示」がオフのときは、欄ごとなくす（写真も頭文字の丸も出さず、文字は左に詰まる）
function photoSlot(state, props) {
  return showPhotos(state) ? [avatar(props)] : [];
}

// 一覧の行を入れ替える。キーボードで選んでいる行と、並べているときの開いている行の印は、入れ替えても残す
export function replaceRows(list, nodes) {
  const active = list.contains(document.activeElement) ? document.activeElement : null;
  const sign = active?.dataset.key ?? active?.dataset.id ?? null;
  list.replaceChildren(...nodes);
  if (sign) [...list.querySelectorAll('.row')].find((row) => (row.dataset.key ?? row.dataset.id) === sign)?.focus({ preventScroll: true });
  markOpenRow(list);
}

// 投稿の行（受信・送信済み・VIP・ブックマーク・人の投稿、返信）。row は model.js の行。
// 返信には「返信先」の行を出す。parent が false なら出さない（読む画面の「返信 N件」は、どれもその投稿への返信なので）
export function noteRow(state, row, { swipe = null, parent = true } = {}) {
  const { event, id, author, unread, pending, addressed, label, mine } = row;
  const name = mine ? '自分' : nameOf(state, author);
  const parentPubkey = replyTargetOf(state, event);
  const replyLine = !row.reply || !parent ? null : parentPubkey ? `返信先：${authorName(state, parentPubkey)}` : '返信';
  const bodyNodes = summaryNodes(noteSummary(state, event), event.tags);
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
    el('span', { class: 'row__body' }, ...(bodyNodes.length ? bodyNodes : ['（本文なし）'])),
  );
  const children = [
    dot,
    ...photoSlot(state, { picture: pictureOf(state, author), name, transition: avatarTransitionName(id) }),
    content,
  ];
  const classes = ['row', unread ? 'row--unread' : '', pending ? 'row--pending' : ''].filter(Boolean).join(' ');
  const node = href
    ? el('a', { class: classes, href, 'data-id': id, 'data-note': id }, ...children)
    : el('div', { class: classes, 'data-id': id }, ...children);
  return swipe ? attachSwipe(node, swipe) : node;
}

// ご自身の記事の行（送信済み）。記事の印とタイトルを出し、押すと記事のページ（/a/<naddr>）を開く
export function articleRow(state, row) {
  const { event, title, pending, at } = row;
  const link = pending ? null : ownArticleLink(event, writeUrlsOf(state.relays));
  return el(
    link ? 'a' : 'div',
    { class: pending ? 'row row--pending' : 'row row--article', 'data-key': row.key, title: pending ? undefined : '長く押すと、この記事を直せます', ...link },
    el('span', { class: 'dot dot--off', 'aria-hidden': 'true' }),
    ...photoSlot(state, { picture: pictureOf(state, event.pubkey), name: '自分' }),
    el(
      'span',
      { class: 'row__text' },
      el(
        'span',
        { class: 'row__top' },
        el('span', { class: 'row__name', text: '自分' }),
        el('time', { class: 'row__time', datetime: new Date(at * 1000).toISOString(), text: timeLabel(at) }),
        el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron')),
      ),
      pending ? el('span', { class: 'row__pending', role: 'status', text: '送信中' }) : null,
      el('span', { class: 'row__body' }, ...markNodes({ article: true }), title || '（タイトルのない記事）'),
    ),
  );
}

// リアクションの行：同じ投稿へのリアクションを1行にまとめる（名前は2人まで、絵文字は3種類まで）
export function reactionRow(state, row, { swipe = null } = {}) {
  const people = row.items.map((item) => item.pubkey);
  const names = people.slice(0, 2).map((pubkey) => nameOf(state, pubkey));
  const others = people.length - names.length;
  const who = others > 0 ? `${names.join('、')}ほか${others}人` : names.join('、');
  const glyphs = [];
  const seen = new Set();
  for (const item of row.items) {
    const key = reactionKeyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    glyphs.push({ key, custom: customEmojiOf(item) });
    if (glyphs.length === 3) break;
  }
  const target = row.target;
  const quote = target ? noteSummary(state, target, 80) : null;
  const quoteNodes = quote ? summaryNodes(quote, target.tags) : [];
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
    el('span', { class: 'row__reactions' }, ...glyphs.map((glyph) => glyphNode(glyph.key, glyph.custom))),
    quoteNodes.length ? el('span', { class: 'row__quote' }, ...quoteNodes) : null,
  );
  const firstPicture = first ? pictureOf(state, first) : '';
  const children = [dot, ...photoSlot(state, { picture: firstPicture, name: avatarName }), content];
  const classes = ['row', 'row--reaction', row.unread ? 'row--unread' : ''].filter(Boolean).join(' ');
  const node = href ? el('a', { class: classes, href, 'data-key': row.key, 'data-note': row.targetId }, ...children) : el('div', { class: classes, 'data-key': row.key }, ...children);
  return swipe ? attachSwipe(node, swipe) : node;
}

// 本文がなく、写真か動画だけの下書きや予約の、本文の代わりの文
export const mediaOnlyText = (url) => (isVideoUrl(url) ? '（動画のみ）' : '（写真のみ）');

// 下書きを一行で表す文（一覧の行と、削除する下書きを選ぶシート）
export const draftHead = (draft) => headOf(draft.article?.title) || headOf(draft.text) || (draft.photoUrl ? mediaOnlyText(draft.photoUrl) : '（本文なし）');

// 下書きの行（押すと、新規ポストのシートで続きを書ける）
export function draftRow(state, row, onOpen) {
  const draft = row.draft;
  const title = draft.article ? (draft.article.edit ? '公開した記事の直し' : '記事の下書き') : draft.replyTo ? '返信の下書き' : '新しい投稿';
  return el(
    'button',
    { class: 'row row--draft', type: 'button', onclick: () => onOpen(draft) },
    el('span', { class: 'dot dot--off', 'aria-hidden': 'true' }),
    ...(showPhotos(state) ? [el('span', { class: 'avatar avatar--row avatar--fallback', 'aria-hidden': 'true', text: '下' })] : []),
    el(
      'span',
      { class: 'row__text' },
      el('span', { class: 'row__top' }, el('span', { class: 'row__name', text: title }), el('time', { class: 'row__time', text: timeLabel(row.at) }), el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron'))),
      el('span', { class: 'row__body', text: draftHead(draft) }),
    ),
  );
}

// 予約の行（押すと、取り消しなどのシートを開く）。1行目に送る時刻、返信なら「返信先」、下に本文の頭
export function scheduledRow(state, row, onOpen) {
  const { draft, event, state: status } = row.item;
  const late = status === 'missed' ? '送れませんでした' : row.at <= Date.now() / 1000 ? '送信中' : null;
  return el(
    'button',
    { class: 'row row--draft', type: 'button', onclick: () => onOpen(row.item) },
    el('span', { class: 'dot dot--off', 'aria-hidden': 'true' }),
    ...(showPhotos(state) ? [el('span', { class: 'avatar avatar--row avatar--fallback', 'aria-hidden': 'true', text: '予' })] : []),
    el(
      'span',
      { class: 'row__text' },
      el('span', { class: 'row__top' }, el('span', { class: 'row__name', text: scheduleLabel(row.at) }), el('span', { class: 'row__chevron', 'aria-hidden': 'true' }, icon('chevron'))),
      draft.replyTo ? el('span', { class: 'row__reply', text: `返信先：${authorName(state, draft.replyTo.pubkey)}` }) : null,
      late ? el('span', { class: 'row__pending', role: 'status', text: late }) : null,
      el('span', { class: 'row__body' }, ...bodyOrFallback(noteSummary(state, event), event.tags)),
    ),
  );
}

// ブロックの行：名前と「ブロック中」。押すと、解除の確認を出す
export function blockRow(state, row, onUnblock) {
  const name = nameOf(state, row.pubkey);
  return el(
    'div',
    { class: 'row row--mute' },
    ...photoSlot(state, { picture: pictureOf(state, row.pubkey), name }),
    el('span', { class: 'row__text' }, el('span', { class: 'row__top' }, el('span', { class: 'row__name', text: name })), el('span', { class: 'row__body', text: 'ブロック中' })),
    el('button', { class: 'button button--text', type: 'button', onclick: () => onUnblock(row.pubkey), text: '解除' }),
  );
}
