// 新規ポストのシート（pattern.compose）。<dialog> を showModal() で開く。開閉は状態（ui.compose）に従う。
// 本文の入力は、この画面の中で持つ（入力のたびに状態を組み直すと、キーボードと文字が乱れるため）。
// 「@」の候補は、フォローしている人の名前。選ぶと本文に「@名前」を入れ、送るときに nostr:npub と p タグへ変える。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { getState } from '../store.js';
import { closeCompose, sendPost } from '../actions.js';
import { nameOf, profileOf } from '../model.js';
import { headOf } from './rows.js';
import { openSheet } from './sheets.js';
import { lockScroll, unlockScroll } from '../scroll-lock.js';

const MAX_SUGGEST = 6;
const MENTION = /(^|\s)@([^\s@]{0,40})$/;

let view = null; // { token, dialog, textarea, send, suggest, mentions, query, dispose }

// 状態の ui.compose が変わったときに呼ぶ（開く・閉じる）。入力の中身は、同じ token のあいだは触らない
export function renderCompose(state) {
  const compose = state.ui.compose;
  if (!compose) {
    if (view) closeView();
    return;
  }
  if (!view || view.token !== compose.token) {
    if (view) closeView();
    openView(compose, state);
  }
  view.notice.textContent = state.ui.notice ?? '';
  if (view.query !== null) showSuggest(getState());
}

function currentDraft() {
  const compose = getState().ui.compose;
  return {
    draftId: compose?.draftId ?? null,
    text: view.textarea.value,
    replyTo: compose?.replyTo ?? null,
    quote: compose?.quote ?? null,
    mentions: [...view.mentions],
  };
}

function refreshSend() {
  view.send.disabled = view.textarea.value.trim() === '';
}

function grow() {
  const area = view.textarea;
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`;
}

// 「@」の途中かどうかを見る。途中なら、候補を出す
function detectMention() {
  const area = view.textarea;
  const before = area.value.slice(0, area.selectionStart);
  const match = MENTION.exec(before);
  view.query = match ? match[2] : null;
  if (view.query === null) hideSuggest();
  else showSuggest(getState());
}

function hideSuggest() {
  view.suggest.hidden = true;
  view.suggest.replaceChildren();
}

function showSuggest(state) {
  const query = (view.query ?? '').toLowerCase();
  const me = state.me?.pubkey ?? '';
  const candidates = [...state.follows]
    .filter((pubkey) => pubkey !== me)
    .map((pubkey) => ({ pubkey, name: nameOf(state, pubkey) }))
    .filter(({ name }) => name && name.toLowerCase().includes(query))
    .slice(0, MAX_SUGGEST);
  if (candidates.length === 0) {
    hideSuggest();
    return;
  }
  view.suggest.hidden = false;
  view.suggest.replaceChildren(
    ...candidates.map(({ pubkey, name }) =>
      el(
        'button',
        {
          class: 'suggest__row',
          type: 'button',
          // 押したとき、キーボードを閉じないように（textarea のフォーカスを保つ）
          onpointerdown: (event) => event.preventDefault(),
          onclick: () => insertMention(pubkey, name),
        },
        avatar({ picture: profileOf(state, pubkey).picture, name, size: 'suggest' }),
        el('span', { class: 'suggest__name', text: name }),
      ),
    ),
  );
}

function insertMention(pubkey, name) {
  const area = view.textarea;
  const caret = area.selectionStart;
  const before = area.value.slice(0, caret);
  const match = MENTION.exec(before);
  if (!match) return;
  const start = caret - match[2].length - 1; // 「@」の位置
  const insert = `@${name} `;
  area.value = area.value.slice(0, start) + insert + area.value.slice(caret);
  const position = start + insert.length;
  area.setSelectionRange(position, position);
  view.mentions.push({ name, pubkey });
  view.query = null;
  hideSuggest();
  refreshSend();
  grow();
  area.focus();
}

// 「×」：本文があれば、保存するかどうかを聞く。なければそのまま閉じる
function requestClose() {
  if (view.textarea.value.trim() === '') {
    closeCompose();
    return;
  }
  openSheet({ kind: 'draft-choice', draft: currentDraft() });
}

function openView(compose, state) {
  const token = compose.token;
  const textarea = el('textarea', {
    class: 'compose__body',
    'aria-label': '本文',
    enterkeyhint: 'enter',
    autocapitalize: 'sentences',
    rows: '3',
  });
  textarea.value = compose.text ?? '';
  const send = el('button', { class: 'send', type: 'button', 'aria-label': '送信', disabled: true, onclick: () => sendPost(currentDraft()) }, icon('send-up'));
  const suggest = el('div', { class: 'suggest', hidden: true });
  // 送れなかったときの知らせ（シートの中に出す。背後の一行は、シートに隠れる）
  const notice = el('p', { class: 'sheet__notice', role: 'status' });
  const photo = el('button', { class: 'glass glass--circle compose__photo', type: 'button', 'aria-label': '写真を添える（準備中）', disabled: true }, icon('image'));
  const dock = el('footer', { class: 'compose__dock' }, photo);

  const replyName = compose.replyTo ? nameOf(state, compose.replyTo.pubkey) : '';
  const quoteText = compose.quote ? `${nameOf(state, compose.quote.pubkey)}：${headOf(compose.quote.content, 120)}` : '';
  const dialog = el(
    'dialog',
    { class: 'sheet compose', 'aria-labelledby': 'compose-title' },
    el(
      'div',
      { class: 'sheet__inner compose__inner' },
      el('span', { class: 'grabber', 'aria-hidden': 'true' }),
      el(
        'header',
        { class: 'nav' },
        el('button', { class: 'glass glass--circle', type: 'button', 'aria-label': '閉じる', onclick: () => requestClose() }, icon('x')),
        el('span', { class: 'nav__slot' }),
        send,
      ),
      el(
        'div',
        { class: 'page compose__page' },
        el('h1', { class: 'large-title', id: 'compose-title', text: compose.replyTo ? '返信' : '新規ポスト' }),
        replyName ? el('p', { class: 'field' }, '返信先：', el('b', { text: replyName })) : null,
        quoteText ? el('p', { class: 'quote quote--compose', text: quoteText }) : null,
        textarea,
        notice,
      ),
      suggest,
      dock,
    ),
  );
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    requestClose();
  });
  document.body.append(dialog);

  // キーボードが出たとき、写真のボタンを、キーボードの上に保つ（visualViewport に合わせる）
  const viewport = window.visualViewport;
  const place = () => {
    const offset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    dialog.style.setProperty('--kbd', `${Math.round(offset)}px`);
  };
  viewport?.addEventListener('resize', place);
  viewport?.addEventListener('scroll', place);

  textarea.addEventListener('input', () => {
    refreshSend();
    grow();
    detectMention();
  });
  textarea.addEventListener('click', detectMention);
  textarea.addEventListener('keyup', detectMention);

  view = {
    token,
    dialog,
    textarea,
    send,
    suggest,
    notice,
    mentions: [...(compose.mentions ?? [])],
    query: null,
    dispose: () => {
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    },
  };
  refreshSend();
  lockScroll('compose');
  dialog.showModal();
  grow();
  textarea.focus();
}

function closeView() {
  const current = view;
  view = null;
  current.dispose();
  current.dialog.close();
  current.dialog.remove();
  unlockScroll('compose');
}
