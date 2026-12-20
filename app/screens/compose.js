// 新規ポストのシート（pattern.compose）。<dialog> を showModal() で開く。開閉は状態（ui.compose）に従う。
// 本文の入力は、この画面の中で持つ（入力のたびに状態を組み直すと、キーボードと文字が乱れるため）。
// 「@」の候補は、フォローしている人の名前。選ぶと本文に「@名前」を入れ、送るときに nostr:npub と p タグへ変える。
// 写真は、選んだあと一行の欄で「写真を送る」を押すと、share.yabu.me に送られ、URL が本文の末尾に入る（upload.js）。送るまで、送信は押せない。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { getState, update } from '../store.js';
import { closeCompose, sendPhoto, sendPost } from '../actions.js';
import { ACCEPT, uploadErrorText, withPhoto } from '../upload.js';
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

// 送れるのは、本文があって、送る前の写真がないとき（写真の URL が入らないまま公開しないため）
function refreshSend() {
  view.send.disabled = view.textarea.value.trim() === '' || view.photo !== null;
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

// 「×」：本文があれば、保存するかどうかを聞く。なければそのまま閉じる。
// 写真を送っているあいだは閉じない（閉じると、送られた写真の URL が本文に入らないまま残るため）
function requestClose() {
  if (view.photo?.busy) return;
  if (view.textarea.value.trim() === '') {
    closeCompose();
    return;
  }
  openSheet({ kind: 'draft-choice', draft: currentDraft() });
}

const PHOTO_NOTE = '写真は公開され、一覧にも出ます。位置情報などは消してから送ります。';
const PHOTO_BUSY = '写真を送っています。終わるまで、このまま待ってください。';

// 写真を選んだ。まだ送っていないので、ここで閉じても何も公開されない（下書きには写真は入らない）
function onPicked(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  input.value = ''; // 同じ写真を、選び直せるように
  if (!file || view.photo?.busy) return;
  setPhoto({ file, preview: URL.createObjectURL(file), busy: false, error: '' });
}

// 下の一行に出す写真を替える（古い見本の URL は、ここで消す）
function setPhoto(photo) {
  if (view.photo) URL.revokeObjectURL(view.photo.preview);
  view.photo = photo;
  renderPhoto();
  refreshSend();
}

function removePhoto() {
  if (!view.photo || view.photo.busy) return;
  setPhoto(null);
}

// 「写真を送る」。押した処理の中で sendPhoto を呼ぶ（鍵の確認を、押した直後に出すため）
function sendPickedPhoto() {
  const photo = view.photo;
  if (!photo || photo.busy) return;
  const token = view.token;
  photo.busy = true;
  photo.error = '';
  renderPhoto();
  refreshSend();
  sendPhoto(photo.file).then(
    (url) => finishPhoto(token, photo, { url }),
    (error) => finishPhoto(token, photo, { error }),
  );
}

// 送り終わった。受け付けられたら、URL を本文の末尾に一行で入れる。送れなかったら、理由を一行の欄に出す
function finishPhoto(token, photo, { url, error }) {
  if (!view || view.token !== token) {
    // 閉じたあとに届いた。写真は送られているので、そのことだけ伝える
    if (url) update({ ui: { ...getState().ui, notice: '写真は送りましたが、本文には入りませんでした。' } });
    return;
  }
  if (view.photo !== photo) return;
  // URL が無いときは、送れなかった（理由は error から。error が無くても、文言は既定のもの）
  if (typeof url !== 'string' || url === '') {
    photo.busy = false;
    photo.error = uploadErrorText(error);
    renderPhoto();
    refreshSend();
    return;
  }
  view.textarea.value = withPhoto(view.textarea.value, url);
  setPhoto(null);
  grow();
}

function renderPhoto() {
  const photo = view.photo;
  view.attach.row.hidden = !photo;
  view.addPhoto.disabled = photo?.busy ?? false;
  if (!photo) return;
  view.attach.thumb.src = photo.preview;
  view.attach.text.textContent = photo.error || (photo.busy ? PHOTO_BUSY : PHOTO_NOTE);
  view.attach.send.disabled = photo.busy;
  view.attach.cancel.disabled = photo.busy;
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
  // 写真は、見えない入力（ファイルの選択）を、写真のボタンから開く
  const picker = el('input', { type: 'file', accept: ACCEPT, hidden: true, onchange: onPicked });
  const addPhoto = el('button', { class: 'glass glass--circle compose__photo', type: 'button', 'aria-label': '写真を添える', onclick: () => picker.click() }, icon('image'));
  const dock = el('footer', { class: 'compose__dock' }, addPhoto, picker);
  // 選んだ写真の一行（送るまで出す）。送ったら、URL を本文に入れて隠す
  const thumb = el('img', { class: 'compose__thumb', alt: '選んだ写真' });
  const attachText = el('p', { class: 'compose__attach-text', role: 'status' });
  const attachSend = el('button', { class: 'button button--primary', type: 'button', onclick: () => sendPickedPhoto() }, '写真を送る');
  const attachCancel = el('button', { class: 'button button--text', type: 'button', onclick: () => removePhoto() }, '取り消す');
  const attach = el(
    'div',
    { class: 'compose__attach', hidden: true },
    thumb,
    el('div', { class: 'compose__attach-body' }, attachText, el('div', { class: 'compose__attach-actions' }, attachSend, attachCancel)),
  );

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
        attach,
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
    photo: null, // 選んだ写真 { file, preview, busy, error }
    addPhoto,
    attach: { row: attach, thumb, text: attachText, send: attachSend, cancel: attachCancel },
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
  if (current.photo) URL.revokeObjectURL(current.photo.preview);
  current.dispose();
  current.dialog.close();
  current.dialog.remove();
  unlockScroll('compose');
}
