// 1件の投稿を読む画面（pattern.reader）。主役は本文。差出人と時刻は上に小さくまとめる。
// 本文は文字として組み立てる（innerHTML は使わない）。リンクは https と nostr: の参照だけ。
// ⌃⌄ で、いま開いている一覧の前後へ移る（置き換えるので、履歴は増えない）。
import { el, icon, replaceAround } from '../dom.js';
import { avatar, glassCircle, nav } from '../components.js';
import { getState, touch } from '../store.js';
import { HEART, keepPlace, nameOf, pictureOf, profileOf, repliesOf, reactionSummary } from '../model.js';
import { isBookmarked, loadThread, markNoteRead, openCompose, parentOf, react, toggleBookmark } from '../actions.js';
import { avatarTransitionName, cleanLine, fullTimeLabel, httpsUrl, photoCells } from '../format.js';
import { cardsOf, isCardSegment, isImageUrl, isVideoUrl, noteIdsOf, previewOf, rowSummaryOf, segmentsOf, videoHintsOf } from '../content.js';
import { articleLink, cardState, forgetMissingCards, invitationLink } from '../article.js';
import { parentRefOf } from '../nip10.js';
import { glyphNode, markNodes, noteHref, noteRow, personHref, textNodes } from './rows.js';
import { composeButton } from './compose-button.js';
import { openSheet } from './sheets.js';
import { checkNip05 } from '../nip05.js';
import { replaceHash } from '../history.js';
import { parseRoute } from '../router.js';
import { deskMode } from '../panes.js';

const SHORT_BODY = 140; // これより短い投稿は、本文を大きく出す（foundation.type）
const LONG_PRESS_MS = 450;

const threads = new Map(); // 投稿の id → 'loading' | 'done'（会話を読んでいる最中か）
let order = []; // いま開いている一覧の、投稿の id の並び（前後へ移るため）

// 一覧（受信・箱・人の投稿）が、表示している順番を知らせる
export function setReadingOrder(ids) {
  const route = parseRoute(location.hash);
  order = route.name === 'note' && isBookmarked(route.id) ? keepPlace(order, ids, route.id) : ids;
}

function stepTo(id, delta) {
  const index = order.indexOf(id);
  const target = index < 0 ? undefined : order[index + delta];
  if (!target) return false;
  const note = getState().notes.get(target);
  replaceHash(noteHref(target, note?.pubkey) ?? `#/e/${target}`, 'none');
  return true;
}

// 一覧と並べているときの ↑↓（shortcuts.js）。何も開いていなければ、一覧の最初の投稿を開く。動いたら true
export function stepReading(delta) {
  const route = parseRoute(location.hash);
  const at = route.name === 'note' ? order.indexOf(route.id) : -1;
  if (at >= 0) return stepTo(route.id, delta);
  const first = order[0];
  if (!first) return false;
  const hash = noteHref(first, getState().notes.get(first)?.pubkey) ?? `#/e/${first}`;
  if (route.name === 'note') replaceHash(hash, 'none');
  else location.hash = hash;
  return true;
}

// 本文に出す写真と動画（https の URL）。本文の下に出すので、本文の文字にはしない
function mediaSrcOf(segment) {
  return segment.type === 'url' && (isImageUrl(segment.href) || isVideoUrl(segment.href)) ? httpsUrl(segment.href) : null;
}

// 本文の参照のうち、手元にある投稿（自分自身は除く）。引用は本文の下に出すので、本文の文字にはしない
function quotedIdsOf(state, note) {
  return noteIdsOf(note.content).filter((id) => id !== note.id && state.notes.has(id));
}

// 本文の文字と、そのリンク。写真・動画・カード（記事、予定など）・引用に出したものは文字に出さず、その前後の空白は一つにまとめる
function bodyNodes(state, note) {
  const quoted = new Set(quotedIdsOf(state, note));
  const segments = segmentsOf(note.content);
  const hidden = segments.map((segment) => (segment.type === 'note' ? quoted.has(segment.id) : isCardSegment(segment) || mediaSrcOf(segment) !== null));
  const nodes = [];
  let shownBefore = false;
  segments.forEach((segment, index) => {
    if (hidden[index]) return;
    if (segment.type === 'text') {
      let value = segment.value;
      if (hidden[index + 1]) value = value.replace(/[\s　]+$/u, '');
      if (!shownBefore) value = value.replace(/^[\s　]+/u, '');
      if (!value) return;
      nodes.push(...textNodes(value, note.tags));
      shownBefore = true;
      return;
    }
    shownBefore = true;
    switch (segment.type) {
      case 'url':
        nodes.push(el('a', { class: 'link', href: segment.href, target: '_blank', rel: 'noopener noreferrer', text: segment.value }));
        break;
      case 'mention':
        nodes.push(el('a', { class: 'link', href: personHref(segment.pubkey), text: `@${nameOf(state, segment.pubkey)}` }));
        break;
      case 'note': {
        // 手元にない投稿は、リンクのまま出す（読み込めたら、下の引用に替わる）
        const href = noteHref(segment.id, state.notes.get(segment.id)?.pubkey);
        nodes.push(href ? el('a', { class: 'link', href, text: `${segment.value.slice(0, 18)}…` }) : segment.value);
        break;
      }
      case 'tag':
        nodes.push(el('span', { class: 'stamp', text: segment.value }));
        break;
      default:
        break;
    }
  });
  return nodes;
}

// 引用の中身。動画や、記事・予定などを指す投稿は、受信の行と同じ印を頭に付ける（参照は文字にしないので、印がないと中身が空に見える）
function quoteBody(state, note) {
  const { video, article, event, ref } = rowSummaryOf(note.content);
  return [...markNodes({ video, article, event, ref }), ...textNodes(previewOf(note.content, 90, (pubkey) => nameOf(state, pubkey)), note.tags)];
}

const KIND_NAMES = new Map([
  [30030, '絵文字のセット'],
  [30311, 'ライブ配信'],
  [31924, 'カレンダー'],
  [34550, 'コミュニティ'],
]);

const kindLine = (name, label) => el('span', { class: 'article__kind' }, icon(name), label);
const cardTitle = (status, title, loading, missing, none) => el('span', { class: 'article__title', text: title || (status === 'loading' ? loading : status === 'missing' ? missing : none) });
const cardLine = (text) => (text ? el('span', { class: 'article__summary', text }) : null);

// 記事のカード：サムネイル、タイトル、要約。押すと Safari で記事を開く（リーダー表示で読めるように）。
// 記事を読めていないあいだも、読めなかったときも、カードは押せる
function articleCard(ref, { status, data }) {
  const image = data?.image
    ? el('img', { class: 'article__image', src: data.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onerror: (event) => event.target.remove() })
    : null;
  return el(
    'a',
    { class: 'article', ...articleLink(ref.naddr) },
    image,
    el('span', { class: 'article__text' }, kindLine('article', '記事'), cardTitle(status, data?.title, '記事を読んでいます…', '記事のタイトルを読めませんでした', '（タイトルのない記事）'), cardLine(data?.summary)),
  );
}

// 予定のカード：題、日時、場所。押すと、このアプリのシートで中身を見る。
// 招待状（招待状のアプリで作った予定）は、招待状のアプリで開く。読めていないあいだは招待状か分からないので、シートを開く
function eventCard(ref, { status, data }) {
  const invitation = data?.invitation === true;
  const inside = el(
    'span',
    { class: 'article__text' },
    kindLine('calendar', invitation ? '招待状' : '予定'),
    cardTitle(status, data?.title, '予定を読んでいます…', '予定を読めませんでした', '（題のない予定）'),
    cardLine(data?.when),
    cardLine(data?.location),
  );
  return invitation
    ? el('a', { class: 'article', ...invitationLink(ref.naddr) }, inside)
    : el('button', { class: 'article article--button', type: 'button', onclick: () => openSheet({ kind: 'event', ref }) }, inside);
}

// そのほかの naddr：種類と題だけ。このアプリから開く先はないので、押せない
function addressCard(ref, { status, data }) {
  const known = KIND_NAMES.get(ref.kind);
  return el(
    'div',
    { class: 'article' },
    el(
      'span',
      { class: 'article__text' },
      kindLine('link', known ?? 'このアプリで表示できない内容'),
      cardTitle(status, data?.title || (ref.kind === 30030 ? cleanLine(ref.identifier, 80) : ''), '読んでいます…', '題を読めませんでした', '（題のない内容）'),
    ),
  );
}

const CARDS = { article: articleCard, event: eventCard, address: addressCard };

// 本文の naddr は、本文の下にカードで出す
function cardNodes(content) {
  return cardsOf(content).map((ref) => CARDS[ref.type](ref, cardState(ref)));
}

// 返信の先（1件だけ。押すとその投稿を読む）。読めていないあいだは、読んでいる最中だけ一行出す
function quoteNode(state, note, status) {
  const parentId = parentRefOf(note).replyId;
  if (!parentId) return null;
  const parent = state.notes.get(parentId);
  if (!parent) return status === 'loading' ? el('p', { class: 'quote quote--pending', role: 'status', text: '返信先を読んでいます…' }) : null;
  return el('a', { class: 'quote', href: noteHref(parent.id, parent.pubkey) ?? undefined }, `${nameOf(state, parent.pubkey)}：`, ...quoteBody(state, parent));
}

// 差出人：アバターと名前（押すとその人の投稿の一覧）、確認済みのアドレス（確認できたときだけ）、時刻
function fromNode(state, note, id) {
  const profile = profileOf(state, note.pubkey);
  const verified = checkNip05(note.pubkey, profile.nip05, () => touch()) === true;
  const name = nameOf(state, note.pubkey, { verified });
  return el(
    'header',
    { class: 'from' },
    el(
      'a',
      { class: 'from__link', href: personHref(note.pubkey) },
      avatar({ picture: pictureOf(state, note.pubkey), name, size: 'reader', transition: avatarTransitionName(id) }),
      el('span', { class: 'from__text' }, el('span', { class: 'from__name', text: name }), verified ? el('span', { class: 'from__nip05', text: profile.nip05 }) : null),
    ),
    el('time', { class: 'from__time', datetime: new Date(note.created_at * 1000).toISOString(), text: fullTimeLabel(note.created_at) }),
  );
}

const photoImage = (src, onload) => el('img', { src, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onload });

// 動画：最初の絵の上に再生の印を重ねる。印（面の全体）を押すと再生する。
// 1本は、その場で再生する。並びのマスは小さいので playsinline を付けず、iPhone の全画面で再生させる（閉じたら、印に戻す）。
// 読めない・再生できない形式のときは、元の動画へのリンクに替える（本文に URL を出さないので、ここが唯一の行き先）
function videoNode({ src, poster, ratio }, { className, label, inline, onshape }) {
  const video = el('video', {
    // iPhone の Safari は、再生するまで最初の絵を出さない。少しだけ先の位置を指すと出す
    src: poster || src.includes('#') ? src : `${src}#t=0.001`,
    poster,
    preload: 'metadata',
    playsinline: inline,
    onloadedmetadata: onshape,
  });
  if (inline && ratio) video.style.aspectRatio = `auto ${ratio[0]} / ${ratio[1]}`;
  const start = () => {
    video.controls = true;
    play.hidden = true;
    video.focus({ preventScroll: true });
    // 再生を断られても、標準の操作が出ているので、そこから再生できる。読めないときは error で替える
    video.play()?.catch(() => {});
  };
  const play = el('button', { class: 'video__play', type: 'button', 'aria-label': label, onclick: start }, el('span', { class: 'video__mark' }, icon('play')));
  const frame = el('div', { class: className }, video, play);
  if (!inline) {
    video.addEventListener('webkitendfullscreen', () => {
      video.pause();
      video.controls = false;
      play.hidden = false;
    });
  }
  video.addEventListener('error', () => {
    frame.replaceChildren(
      el('a', { class: 'video__missing', href: src, target: '_blank', rel: 'noopener noreferrer' }, icon('video'), el('span', { text: '再生できませんでした。元の動画を開く' })),
    );
  });
  return frame;
}

const wideMedia = new Set(); // 縦長でないと分かった写真と動画（開き直しても、並びの形が変わらないように覚えておく）

// 本文に写真や動画の URL があれば、本文の下に出す（https だけ）。写真は、押すと全画面で開く。動画は、押すと再生する。
// 1つは幅いっぱいで全体を、2つ以上は、角丸のひとつの面に、細いすき間で、本文の順に並べる（並べ方は photoCells）。
// 2つのマスは縦長。縦長でないものが混ざっていたら、読めたときに正方形へ替える
function mediaNode(note) {
  const hints = videoHintsOf(note.tags);
  const items = segmentsOf(note.content).flatMap((segment) => {
    const src = mediaSrcOf(segment);
    if (!src) return [];
    if (!isVideoUrl(segment.href)) return [{ src, video: false }];
    const { poster, ratio } = hints.get(segment.href) ?? {};
    return [{ src, video: true, poster: httpsUrl(poster), ratio }];
  });
  if (items.length === 0) return null;
  if (items.length === 1) {
    const [item] = items;
    if (item.video) return videoNode(item, { className: 'reader__video', label: '動画を再生', inline: true });
    return el('a', { class: 'reader__photo', href: item.src, target: '_blank', rel: 'noopener noreferrer' }, photoImage(item.src));
  }
  const tall = items.length === 2 && !items.some(({ src }) => wideMedia.has(src));
  const grid = el('div', { class: tall ? 'photos photos--tall' : 'photos' });
  const noteShape = (src) => (event) => {
    const { naturalWidth, naturalHeight, videoWidth, videoHeight } = event.currentTarget;
    if ((naturalWidth ?? videoWidth) < (naturalHeight ?? videoHeight)) return;
    wideMedia.add(src);
    grid.classList.remove('photos--tall');
  };
  const mixed = items.some(({ video }) => video);
  photoCells(items.length).forEach((cell, index) => {
    const item = items[index];
    const className = `photos__item photos__item--${cell}`;
    const place = mixed ? `${items.length}件のうち${index + 1}件目` : `${items.length}枚のうち${index + 1}枚目`;
    grid.append(
      item.video
        ? videoNode(item, { className, label: `動画を再生 ${place}`, inline: false, onshape: noteShape(item.src) })
        : el('a', { class: className, href: item.src, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `写真 ${place}` }, photoImage(item.src, noteShape(item.src))),
    );
  });
  return grid;
}

// 本文の参照のうち手元にある投稿は、引用として本文の下に出す（押すと、その投稿を読む画面へ）
function quotedNodes(state, note) {
  return quotedIdsOf(state, note).map((id) => {
    const quoted = state.notes.get(id);
    return el('a', { class: 'quote', href: noteHref(quoted.id, quoted.pubkey) ?? undefined }, `${nameOf(state, quoted.pubkey)}：`, ...quoteBody(state, quoted));
  });
}

const satsText = (value) => value.toLocaleString('ja-JP');

// リアクションの一行（「♡ 12　🎉 3」）。押すと、誰がしたかのシート。
// 自分が送った ZAP（払いが済んだ分の合計。この端末の記録）は、行の終わりに「₿100」と出す（金額の書き方は BIP 177：sats とは書かず、整数の前に ₿）。読み上げは「自分が送った ZAP ₿100」（見えている数字だけでは、何の数か分からないため）。
// 橙にはしない（1行に橙は1か所。自分のハートが橙になるため）。リアクションがなくても、送っていれば行は出す（押しても、リアクションのシートは開かない）
function reactionsNode(state, id) {
  const summary = reactionSummary(state, id);
  const sats = state.local.zaps?.[id] ?? 0;
  if (summary.total === 0 && sats === 0) return null;
  const items = [];
  summary.counts.forEach(([key, count], index) => {
    if (index) items.push('　');
    items.push(glyphNode(key, summary.glyphs.get(key)), ` ${count}`);
  });
  if (sats > 0) {
    if (items.length) items.push('　');
    // 見えるのは ₿ と数字だけ。読み上げの名前は、この枠に付ける（アイコンは読み上げから外れるため）
    items.push(el('span', { role: 'img', 'aria-label': `自分が送った ZAP ₿${satsText(sats)}` }, icon('bitcoin', 'reactions__zap'), satsText(sats)));
  }
  if (summary.total === 0) return el('div', { class: 'reactions' }, ...items);
  const label = sats > 0 ? `リアクション ${summary.total}件を見る。自分が送った ZAP ₿${satsText(sats)}` : `リアクション ${summary.total}件を見る`;
  return el('button', { class: 'reactions', type: 'button', 'aria-label': label, onclick: () => openSheet({ kind: 'reactors', id }) }, ...items);
}

function repliesNode(state, id) {
  const rows = repliesOf(state, id);
  if (rows.length === 0) return null;
  return el(
    'section',
    { class: 'replies', 'aria-labelledby': 'replies-title' },
    el('h2', { class: 'h2', id: 'replies-title', text: `返信 ${rows.length}件` }),
    el('div', { class: 'rows' }, ...rows.map((row) => noteRow(state, row, { parent: false }))),
  );
}

// ハートは、押すとハートを付け外しする。長く押すと、絵文字を選ぶシート
function heartButton(state, id) {
  const mine = reactionSummary(state, id).mine !== null;
  const pending = state.ui.reactionPending.get(id);
  const liked = pending !== undefined ? pending !== null : mine;
  let pressTimer = null;
  let longPressed = false;
  const button = el(
    'button',
    {
      class: 'toolbar__button',
      type: 'button',
      'aria-label': liked ? 'リアクション済み' : 'リアクション',
      title: 'リアクション（長く押すと選べます）',
      'aria-pressed': String(liked),
      onclick: () => {
        if (longPressed) {
          longPressed = false;
          return;
        }
        react(id, HEART);
      },
    },
    icon('heart', liked ? 'heart--on' : ''),
  );
  button.addEventListener('pointerdown', () => {
    longPressed = false;
    pressTimer = setTimeout(() => {
      longPressed = true;
      openSheet({ kind: 'react', id });
    }, LONG_PRESS_MS);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, () => clearTimeout(pressTimer));
  return button;
}

const moreButton = (className, onclick) => el('button', { class: className, type: 'button', 'aria-label': 'その他の操作', title: 'その他の操作', onclick }, icon('more'));

// パソコンの、読む画面の上の帯：真ん中に操作。1列のときだけ、左に戻る、右に前後
function toolbar({ back = null, tools = [], stepper = null }) {
  return el('header', { class: 'nav nav--tools' }, el('span', { class: 'nav__slot' }, back), ...tools, el('span', { class: 'nav__slot nav__slot--end' }, stepper));
}

// パソコンで、まだ何も選んでいないときの、読む画面。操作は薄く見せて、押せなくする
export function emptyReader() {
  const tools = ['bookmark', 'heart', 'reply', 'more'].map((name) => el('button', { class: 'toolbar__button', type: 'button', disabled: true, 'aria-hidden': 'true' }, icon(name)));
  return el('section', { class: 'screen screen--plain pane__none' }, toolbar({ tools }), el('p', { class: 'pane__empty', text: '投稿が選択されていません' }));
}

// 上（戻る、前後）・本文の並び・下（ツールバー）。media は本文の写真と動画（画面を開いているあいだ、同じ節点を使い続ける）
function build(state, id, media) {
  const note = state.notes.get(id);
  const status = threads.get(id);
  const index = order.indexOf(id);
  const prevId = index > 0 ? order[index - 1] : null;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : null;
  const stepper = el(
    'span',
    { class: 'glass glass--capsule stepper' },
    el('button', { class: 'stepper__button', type: 'button', 'aria-label': '前の投稿', title: '前の投稿', disabled: !prevId, onclick: () => stepTo(id, -1) }, icon('up')),
    el('button', { class: 'stepper__button', type: 'button', 'aria-label': '次の投稿', title: '次の投稿', disabled: !nextId, onclick: () => stepTo(id, 1) }, icon('down')),
  );
  const back = glassCircle({ icon: 'back', label: '受信', href: '#/box/inbox' });
  const mode = deskMode();
  const head = mode === 'one' ? nav({ start: back, end: note ? stepper : null }) : toolbar({ back: mode === 'two' ? back : null, stepper: mode === 'two' ? stepper : null });
  if (!note) {
    const text = status === 'done' ? '投稿を読めませんでした。少し待ってから、開き直してください。' : '読んでいます…';
    return { head, content: [el('p', { class: 'empty', role: 'status', text })], dock: null };
  }

  const bookmarked = isBookmarked(id);
  const bookmark = el(
    'button',
    { class: 'toolbar__button', type: 'button', 'aria-label': 'ブックマーク', title: 'ブックマーク', 'aria-pressed': String(bookmarked), onclick: () => toggleBookmark(id) },
    icon('bookmark', bookmarked ? 'is-on' : ''),
  );
  const reply = el('button', { class: 'toolbar__button', type: 'button', 'aria-label': '返信', title: '返信', onclick: () => openCompose({ replyTo: parentOf(note) }) }, icon('reply'));
  const compose = composeButton({ className: 'glass glass--circle dock__end', onClick: () => openCompose() });

  const more = () => openSheet({ kind: 'note-menu', id });
  const body = bodyNodes(state, note);
  const content = [
    quoteNode(state, note, status),
    fromNode(state, note, id),
    body.length ? el('article', { class: note.content.length <= SHORT_BODY ? 'reader__body reader__body--short' : 'reader__body' }, ...body) : null,
    media,
    ...cardNodes(note.content),
    ...quotedNodes(state, note),
    reactionsNode(state, id),
    mode === 'one' ? moreButton('more', more) : null,
    repliesNode(state, id),
  ];
  // パソコン：操作は、下のバーではなく、上の帯にまとめる（foundation.desktop）
  if (mode !== 'one') {
    const tools = [bookmark, heartButton(state, id), reply, moreButton('toolbar__button', more)];
    return { head: toolbar({ back: mode === 'two' ? back : null, tools, stepper: mode === 'two' ? stepper : null }), content, dock: null };
  }
  const dock = el('footer', { class: 'dock' }, el('span', { class: 'glass glass--capsule toolbar' }, bookmark, heartButton(state, id), reply), compose);
  return { head, content, dock };
}

// 読む画面。開いたら、その投稿を既読にし、会話（返信・リアクション・投稿の先）を読みに行く
export function readerView(state, id) {
  const node = el('section', { class: 'screen screen--plain', 'aria-label': '投稿' });
  threads.set(id, 'loading');
  forgetMissingCards(); // 前に読めなかったカードは、開き直したら、もう一度読みに行く
  // 描き終えてから行う（描く途中で状態が変わると、画面を二重に組み直すため）
  queueMicrotask(() => {
    markNoteRead(id);
    loadThread(id)
      .catch(() => {})
      .finally(() => {
        threads.set(id, 'done');
        touch();
      });
  });
  // 本文の写真と動画は、一度だけ作り、組み直すときも外さない（返信やリアクションが届いても、再生が止まらないように）
  const main = el('main', { class: 'page reader' });
  let media = null;
  const paint = (s) => {
    const note = s.notes.get(id);
    if (note) media ??= mediaNode(note);
    const { head, content, dock } = build(s, id, media);
    replaceAround(main, content, media);
    replaceAround(node, [head, main, dock], main);
  };
  paint(state);
  return { node, update: paint };
}
