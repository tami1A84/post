// 新規ポストのシート（pattern.compose）。<dialog> を showModal() で開く。開閉は状態（ui.compose）に従う。
// 本文の入力は、この画面の中で持つ（入力のたびに状態を組み直すと、キーボードと文字が乱れるため）。
// 「@」の候補は、フォローしている人の名前。選ぶと本文に「@名前」を入れ、送るときに nostr:npub と p タグへ変える。
// 「@npub1…」と打つか貼ると、フォローしていない人でも、その人を候補に出す（選ばずに送っても、メンションになる。write.js）。
// 写真は、選んで「写真を送る」を押すと、ご自身のサーバー一覧（kind:10063、Blossom。なければ規定のサーバー）の先頭から送られ、送れたら欄に画像を出す（URL は文字では出さず、送るとき本文の末尾に付く。upload.js）。
// 動画も同じ欄と流れで送る（名前は photo のまま。video が true のもの）。見本は、押すと再生できる動画で出す。
// 時計のボタンで、送る日時の欄を出すと、↑ は「予約」になる（schedule-flow.js）。欄をやめると、すぐ送る ↑ に戻る。
// 記事（kind:30023）も、このシートで書く（ui.compose.article があるとき。新規ポストの長押しから。compose-button.js）：タイトルの欄が増え、写真は見出しの写真になる。予約とカスタム絵文字は出さない。
// 記事では、× と ↑ のあいだの「編集」「プレビュー」で、書きながら記事の見た目を確かめられる（setPreview）。
// 写真を送り終わるまで、送信は押せない。キーボードが出ても、シートは見えている場所（visualViewport）に合わせる。見出し・× ↑ は見えたまま、下端をキーボードの上に置く。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { getState, update } from '../store.js';
import { closeCompose, discardDraft, keepDraft, loadName, noteEmojiUse, sendArticle, sendPhoto, sendPost } from '../actions.js';
import { keepWork, previewOf, saveArticle } from '../article-flow.js';
import { mentionedIn } from '../article-html.js';
import { loadPreviewStyles, previewFrame } from './article-preview.js';
import { npubFromHex } from '../bech32.js';
import { defaultTime, schedulePost, timeRange } from '../schedule-flow.js';
import { fromLocalInput, toLocalInput } from '../format.js';
import { ACCEPT, IMAGE_ACCEPT, uploadErrorText } from '../upload.js';
import { isVideoFile } from '../video.js';
import { customEmojisOf, insertShortcode, nameOf, pictureOf, profileOf, rankCustomEmojis } from '../model.js';
import { isVideoUrl, namedText, typedMentionsOf } from '../content.js';
import { glyphNode, headOf } from './rows.js';
import { openSheet } from './sheets.js';
import { lockScroll, unlockScroll } from '../scroll-lock.js';

const MAX_SUGGEST = 6;
// 見えている場所がこれより低いときは、キーボードが出ている。項目のあいだと下の余白を詰める（CSS の compose--short）
const SHORT_VIEW = 480;
const MENTION = /(^|\s)@([^\s@]{0,40})$/;
const PHOTO_BUSY = '送っています…';
const CLIP_BROKEN = 'この動画の見本は、この端末では出せません。';

const NO_CLIP = '記事に添えられるのは、写真だけです。';

let view = null; // { token, dialog, textarea, article, title, send, suggest, notice, mentions, target, photo, addPhoto, emojiToggle, emojiPanel, emojiKey, attach, reveal, dispose }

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
  if (view.busy !== Boolean(compose.busy)) {
    view.busy = Boolean(compose.busy);
    view.textarea.readOnly = view.busy;
    view.title.readOnly = view.busy;
    view.addPhoto.disabled = view.busy;
    view.attach.cancel.disabled = view.busy;
    refreshSend();
  }
  syncEmoji(state);
  if (view.target) showSuggest(getState());
}

function currentDraft() {
  const compose = getState().ui.compose;
  return {
    draftId: compose?.draftId ?? null,
    text: view.textarea.value,
    replyTo: compose?.replyTo ?? null,
    quote: compose?.quote ?? null,
    mentions: [...view.mentions],
    // 送り終わった写真の URL（送るときは本文の末尾に付き、下書きにもそのまま残る）
    photoUrl: view.photo?.url ?? null,
    article: view.article ? { ...view.article, title: view.title.value } : null,
  };
}

// 送れるのは、写真がないときに本文があるとき。写真があるときは、送り終わったものだけ（送る前・送っているあいだは送れない）
function refreshSend() {
  const noText = view.textarea.value.trim() === '';
  const photoWaits = Boolean(view.photo) && !view.photo.url;
  // 記事は、タイトルと本文の両方が要る
  const empty = view.article ? photoWaits || noText || view.title.value.trim() === '' : view.photo ? photoWaits : noText;
  const noTime = !view.when.row.hidden && fromLocalInput(view.when.input.value) === null;
  view.send.disabled = view.busy || empty || noTime;
}

// 送る日時の欄を出す・しまう。出ているあいだ、↑ は「予約」（時計の印）になる
function setWhenOpen(open) {
  const { row, input, toggle } = view.when;
  if (open && !input.value) {
    const { min, max } = timeRange();
    input.min = toLocalInput(min);
    input.max = toLocalInput(max);
    input.value = toLocalInput(defaultTime());
  }
  row.hidden = !open;
  toggle.setAttribute('aria-pressed', String(open));
  view.send.setAttribute('aria-label', open ? '予約' : '送信');
  view.send.replaceChildren(icon(open ? 'clock' : 'send-up'));
  refreshSend();
  view.reveal();
}

// ↑ を押した（Ctrl+Enter も、ここを通る）。日時の欄が出ていれば予約、なければすぐ送る
function submit() {
  if (view.article?.edit) void saveArticle(currentDraft());
  else if (view.article) void sendArticle(currentDraft());
  else if (view.when.row.hidden) sendPost(currentDraft());
  else void schedulePost(currentDraft(), fromLocalInput(view.when.input.value));
}

// 記事の「編集」と「プレビュー」を切り替える。書く欄は、作り直さずに隠すだけ
// （戻ったとき、文字・カーソル・画面の位置・取り消しの履歴が、離れたときのまま）
function setPreview(on) {
  if (on === Boolean(view.preview)) return;
  const { page, dock, notice, box, modes } = view.parts;
  modes.edit.setAttribute('aria-pressed', String(!on));
  modes.preview.setAttribute('aria-pressed', String(on));
  if (on) {
    keepWritten();
    view.preview = { scrollTop: page.scrollTop, field: view.field };
    hideSuggest();
    drawPreview();
    modes.preview.focus(); // 打っていた欄から離れて、キーボードを閉じる
  }
  page.hidden = on;
  dock.hidden = on;
  box.hidden = !on;
  if (on) return;
  const { scrollTop, field } = view.preview;
  view.preview = null;
  page.append(notice);
  box.replaceChildren();
  grow();
  if (field) field.focus({ preventScroll: true });
  page.scrollTop = scrollTop;
}

// 切り替えを押す直前に、打っていた欄。戻ったときに、その欄へ戻す（打っていなければ、キーボードを出さない）
function noteField() {
  const field = document.activeElement;
  view.field = field === view.textarea || field === view.title ? field : null;
}

// プレビューの中身を描く。タイトルや本文がまだなくても、あるものだけで出す
function drawPreview() {
  const event = previewOf(currentDraft());
  const s = getState();
  const names = new Map(mentionedIn(event.content).map((pubkey) => [pubkey, nameOf(s, pubkey)]));
  const { notice, box } = view.parts;
  box.replaceChildren(notice, previewFrame(event, { author: nameOf(s, s.me?.pubkey ?? ''), names })); // 保存できなかったときの知らせは、プレビューの上に出す
}

// プレビューを見ているあいだにアプリが閉じても消えないように、書いたものを端末の下書きに残す
function keepWritten() {
  const draft = currentDraft();
  const empty = draft.text.trim() === '' && draft.article.title.trim() === '' && !draft.photoUrl;
  if (view.busy || empty || unchangedEdit()) return;
  const id = keepWork(draft);
  if (!draft.draftId) view.kept = id;
}

// 欄の高さを、中身に合わせる。欄そのものは縮めない（フォーカスのある欄を縮めると、ブラウザが打っている所へ画面をずらすため）
function grow() {
  view.textarea.style.height = `${contentHeight(view.textarea, view.mirror)}px`;
}

// 中身の高さ。欄と同じ幅と字の写し（見えず、触れない、高さ 0）で測る
function contentHeight(area, mirror) {
  mirror.value = area.value;
  return mirror.scrollHeight;
}

// 打っている行の下端（画面の上の座標）。中身が rows（3 行）より長ければ中身の下端、短ければ 3 行分の下端。
// 中身の高さは写し（contentHeight）で測る。フォーカスのある欄の高さは触らない
function typingLineBottom(area, mirror) {
  const style = getComputedStyle(area);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
  return area.getBoundingClientRect().top + Math.max(contentHeight(area, mirror), line * (Number(area.rows) || 3));
}

// 記事で、本文の途中（末尾でないところ）を打っているとき：カーソルの行が見えていれば動かさず、隠れた分だけずらす。
// 末尾に合わせると、一文字打つたびに、直している所から離れてしまうため
function revealCaret(page, area, mirror) {
  const style = getComputedStyle(area);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
  mirror.value = area.value.slice(0, area.selectionEnd);
  const bottom = area.getBoundingClientRect().top + mirror.scrollHeight;
  mirror.value = area.value;
  const pane = page.getBoundingClientRect();
  if (bottom > pane.bottom) page.scrollTop += bottom - pane.bottom;
  else if (bottom - line < pane.top) page.scrollTop -= pane.top - (bottom - line);
}

// 本文の領域（見出しと「返信先」の行を含む、スクロールする部分）の中に、打っている行が来るようにずらす。
// キーボードが出ると見えている場所は縮む。返信では「返信先」の行が入力欄の上に入るため、入力欄が下に隠れていた（issue #28）。
// 下に隠れた分だけ下へずらし、余っている分は上へ戻す。見出しは、3 行の入力欄が見えるのに必要な分だけ隠す。
// そのとき、見出しや「返信先」の行が半分だけ残って切れないように、切れる項目は下端まで隠す（「返信」が見切れていた）
// field は、打っている欄（本文か、記事のタイトルの行）。lineBottom は、打っている行の下端
function revealInput(page, field, lineBottom) {
  const pane = page.getBoundingClientRect();
  const now = page.scrollTop;
  // 打っている行の下端が、見えている場所の下端に来る位置（余っているときは上へ戻す。0 より上へは戻さない）
  let target = Math.max(0, now + lineBottom - pane.bottom);
  for (const item of itemsAbove(page, field)) {
    const box = item.getBoundingClientRect();
    const top = box.top - pane.top + now;
    const bottom = box.bottom - pane.top + now;
    if (target > top && target < bottom) target = bottom;
  }
  page.scrollTop = target;
}

// 打っている欄より上の項目（見出し・「返信先」・引用。記事のタイトルと写真）。上から順に並んだまま返す
function itemsAbove(page, field) {
  return [...page.children].filter((child) => child.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING);
}

// カーソルのすぐ前の「@…」。名前の途中なら { start, query }、「@npub1…」なら { start, pubkey }、どちらでもなければ null
function targetAt(area) {
  const before = area.value.slice(0, area.selectionStart);
  const typed = typedMentionsOf(before).at(-1);
  if (typed?.end === before.length) return { start: typed.start, pubkey: typed.pubkey };
  const match = MENTION.exec(before);
  return match ? { start: before.length - match[2].length - 1, query: match[2].toLowerCase() } : null;
}

// 「@」の途中かどうかを見る。途中なら、候補を出す
function detectMention() {
  const asked = view.target?.pubkey;
  view.target = targetAt(view.textarea);
  if (!view.target) {
    hideSuggest();
    return;
  }
  // 名前をまだ読んでいない人なら、読む。読めたら、状態が変わって候補が描き直される（renderCompose）
  const { pubkey } = view.target;
  if (pubkey && pubkey !== asked) void loadName(pubkey);
  showSuggest(getState());
}

function hideSuggest() {
  view.suggest.hidden = true;
  view.suggest.replaceChildren();
}

function showSuggest(state) {
  const { query = '', pubkey: typed } = view.target;
  const me = state.me?.pubkey ?? '';
  const candidates = (typed ? [typed] : [...state.follows])
    .filter((pubkey) => pubkey !== me)
    .map((pubkey) => ({ pubkey, name: nameOf(state, pubkey) }))
    .filter(({ name }) => name && (typed || name.toLowerCase().includes(query)))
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
        avatar({ picture: pictureOf(state, pubkey), name, size: 'suggest' }),
        el('span', { class: 'suggest__name', text: name }),
      ),
    ),
  );
}

function insertMention(pubkey, name) {
  const area = view.textarea;
  const caret = area.selectionStart;
  const start = targetAt(area)?.start; // 「@」の位置
  if (start === undefined) return;
  // 直している記事に、同じ「@名前」がもう書かれているとき（同じ名前の別の人か、ただの文字）は、取り違えないように、名前にしないで入れる
  const known = view.mentions.some((mention) => mention.code && mention.name === name && mention.pubkey === pubkey);
  const taken = Boolean(view.article?.edit) && !known && getState().ui.compose.text.includes(`@${name}`);
  const insert = taken ? `nostr:${npubFromHex(pubkey)} ` : `@${name} `;
  area.value = area.value.slice(0, start) + insert + area.value.slice(caret);
  const position = start + insert.length;
  area.setSelectionRange(position, position);
  if (!taken) view.mentions.push({ name, pubkey });
  view.target = null;
  hideSuggest();
  refreshSend();
  grow();
  view.reveal();
  area.focus();
}

// ご自身のカスタム絵文字の一覧。一覧があるときだけ、ボタンと一覧を出す。一覧が変わったら（開いたままでも）並べ直す
function syncEmoji(state) {
  const list = customEmojisOf(state);
  const key = list.map((emoji) => `${emoji.shortcode} ${emoji.url}`).join('\n');
  if (key === view.emojiKey) return;
  view.emojiKey = key;
  view.emojiToggle.hidden = list.length === 0 || Boolean(view.article);
  view.emojiPanel.replaceChildren(
    ...rankCustomEmojis(list, state.local.emojiUse).map((emoji) =>
      el(
        'button',
        {
          class: 'emoji-button compose__emoji-button',
          type: 'button',
          'aria-label': `:${emoji.shortcode}:`,
          // 押したとき、キーボードを閉じないように（textarea のフォーカスを保つ）
          onpointerdown: (event) => event.preventDefault(),
          onclick: () => insertEmoji(emoji.shortcode),
        },
        glyphNode(`:${emoji.shortcode}:`, emoji),
      ),
    ),
  );
  if (list.length === 0) setEmojiOpen(false);
}

// 一覧を開く・閉じる。開いたとき（閉じたとき）も、打っている行が見えるように寄せる
function toggleEmoji() {
  setEmojiOpen(view.emojiPanel.hidden);
  view.reveal();
}

function setEmojiOpen(open) {
  view.emojiPanel.hidden = !open;
  view.emojiToggle.setAttribute('aria-pressed', String(open));
}

// 選んだ絵文字を、本文のカーソルの位置に :名前: として入れる。欄のフォーカスは保つ（キーボードを閉じない）
function insertEmoji(shortcode) {
  noteEmojiUse(shortcode);
  const area = view.textarea;
  const next = insertShortcode(area.value, area.selectionStart, area.selectionEnd, shortcode);
  area.value = next.text;
  area.setSelectionRange(next.caret, next.caret);
  refreshSend();
  grow();
  view.reveal();
  area.focus();
}

// 公開した記事を開いただけで、何も直していない（下書きの続きなら、下書きと同じ）
function unchangedEdit() {
  const { compose } = getState().ui;
  const draft = currentDraft();
  return Boolean(draft.article?.edit) && draft.text === compose.text && draft.article.title === compose.article.title && draft.photoUrl === (compose.photoUrl ?? null);
}

// 「×」：本文か送り終わった写真があれば、保存するかどうかを聞く。なければそのまま閉じる。
// 写真を送っているあいだは閉じない（送られた写真が、本文にも下書きにも入らないまま残るため）
function requestClose() {
  if (view.photo?.busy || view.busy) return;
  const empty = view.textarea.value.trim() === '' && !view.photo?.url && !(view.article && view.title.value.trim());
  if (empty || unchangedEdit()) {
    if (view.kept) discardDraft(view.kept); // プレビューを出したときに残した下書き。書いたものは、もう消してある
    closeCompose();
    return;
  }
  openSheet({ kind: 'draft-choice', draft: currentDraft() });
}

// 写真を選んだ。まだ送っていないので、ここで閉じても何も公開されない（下書きには写真は入らない）
function onPicked(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  input.value = ''; // 同じ写真を、選び直せるように
  if (!file || view.photo?.busy) return;
  if (view.article && isVideoFile(file)) {
    update({ ui: { ...getState().ui, notice: NO_CLIP } });
    return;
  }
  setPhoto({ file, video: isVideoFile(file), preview: URL.createObjectURL(file), url: null, busy: false, error: '' });
}

// 欄の写真を替える。替える前の、端末の中の見本は、ここで片づける
function setPhoto(photo) {
  releasePreview(view.photo);
  view.photo = photo;
  renderPhoto();
  refreshSend();
}

// 端末の中の見本だけを片づける（送り終わった写真は、URL をそのまま使うので、何もしない）
function releasePreview(photo) {
  if (photo?.preview?.startsWith('blob:')) URL.revokeObjectURL(photo.preview);
}

function removePhoto() {
  if (!view.photo || view.photo.busy) return;
  setPhoto(null);
}

// 「写真を送る」。押した処理の中で sendPhoto を呼ぶ（鍵の確認を、押した直後に出すため）
function sendPickedPhoto() {
  const photo = view.photo;
  if (!photo || photo.busy || photo.url) return;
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

// 送り終わった。受け付けられたら、写真を欄に画像として出す（URL の文字は出さない。送るとき、本文の末尾に付く）。
// 送れなかったら、理由を欄に出す
function finishPhoto(token, photo, { url, error }) {
  if (!view || view.token !== token || view.photo !== photo) {
    // 写真の欄を離れたあとに届いた。送れていれば、写真は公開されているので、下書きに残して続きから送れるようにする
    if (typeof url === 'string' && url !== '') keepDraft({ text: '', replyTo: null, quote: null, mentions: [], photoUrl: url }, `${photo.video ? '動画' : '写真'}は送ってあります。下書きに残しました。`);
    else update({ ui: { ...getState().ui, notice: uploadErrorText(error) } });
    return;
  }
  // URL が無いときは、送れなかった（理由は error から。error が無くても、文言は既定のもの）
  if (typeof url !== 'string' || url === '') {
    photo.busy = false;
    photo.error = uploadErrorText(error);
    renderPhoto();
    refreshSend();
    return;
  }
  releasePreview(photo);
  photo.preview = url;
  photo.broken = false;
  photo.url = url;
  photo.busy = false;
  photo.error = '';
  renderPhoto();
  refreshSend();
  if (view.preview) drawPreview();
}

// 写真の欄。送る前は、見本と「写真を送る」「取り消す」（送っているあいだは、送っていると出す）。
// 送り終わったら、画像を出し、「取り消す」だけを残す。注意の文は出さない
function renderPhoto() {
  const photo = view.photo;
  const row = view.attach.row;
  row.hidden = !photo;
  view.addPhoto.disabled = photo?.busy ?? false;
  showClip(photo?.video ? photo : null);
  if (!photo) return;
  const ready = Boolean(photo.url);
  row.classList.toggle('compose__attach--ready', ready);
  const message = photo.error || (photo.busy ? PHOTO_BUSY : photo.broken ? CLIP_BROKEN : '');
  view.attach.thumb.hidden = photo.video;
  if (!photo.video) view.attach.thumb.src = photo.preview;
  view.attach.send.textContent = photo.video ? '動画を送る' : '写真を送る';
  view.attach.text.textContent = message;
  view.attach.text.hidden = message === '';
  view.attach.send.hidden = ready;
  view.attach.send.disabled = photo.busy;
  view.attach.cancel.disabled = photo.busy;
}

// 動画の見本。欄を描き直しても、同じ動画なら読み直さない（再生が止まらないように）。動画でなければ片づける
function showClip(photo) {
  const { clip } = view.attach;
  clip.hidden = !photo || Boolean(photo.broken);
  clip.controls = Boolean(photo?.url);
  // iPhone の Safari は、再生するまで最初の絵を出さない。少しだけ先の位置を指すと出す
  const src = photo ? `${photo.preview}#t=0.001` : null;
  if (clip.getAttribute('src') === src) return;
  if (src) {
    clip.setAttribute('src', src);
    return;
  }
  clip.removeAttribute('src');
  clip.load();
}

// 見本を出せない動画（この端末で再生できない形式など）。送ることはできる
function onClipError() {
  const photo = view?.photo;
  if (!photo?.video || !view.attach.clip.hasAttribute('src')) return;
  photo.broken = true;
  renderPhoto();
}

// 下書きに残した、送り終わった写真（https だけ使う）。開いたときは、そのまま画像として出す
function restoredPhoto(value) {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? { file: null, video: isVideoUrl(value), preview: value, url: value, busy: false, error: '' } : null;
  } catch {
    return null;
  }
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
  const send = el('button', { class: 'send', type: 'button', 'aria-label': '送信', disabled: true, onclick: () => submit() }, icon('send-up'));
  const suggest = el('div', { class: 'suggest', hidden: true });
  // 送れなかったときの知らせ（シートの中に出す。背後の一行は、シートに隠れる）
  const notice = el('p', { class: 'sheet__notice', role: 'status' });
  // 写真は、見えない入力（ファイルの選択）を、写真のボタンから開く
  const picker = el('input', { type: 'file', accept: compose.article ? IMAGE_ACCEPT : ACCEPT, hidden: true, onchange: onPicked });
  const addPhoto = el('button', { class: 'glass glass--circle compose__photo', type: 'button', 'aria-label': compose.article ? '見出しの写真を添える' : '写真か動画を添える', onclick: () => picker.click() }, icon('image'));
  // カスタム絵文字：ご自身の一覧があるときだけボタンを出す。押すと、一覧を写真のボタンの上に一段で出す（もう一度押すと閉じる）
  const emojiToggle = el(
    'button',
    {
      class: 'glass glass--circle compose__emoji-toggle',
      type: 'button',
      'aria-label': 'カスタム絵文字',
      'aria-pressed': 'false',
      hidden: true,
      onpointerdown: (event) => event.preventDefault(),
      onclick: () => toggleEmoji(),
    },
    icon('smile'),
  );
  const emojiPanel = el('div', { class: 'compose__emoji emoji-grid', role: 'group', 'aria-label': 'カスタム絵文字', hidden: true });
  // 予約：押すと、送る日時の欄を本文の下に出す（もう一度押すか「やめる」で、しまう）。日時は、端末の標準の選び方で選ぶ
  const whenToggle = el(
    'button',
    { class: 'glass glass--circle compose__schedule', type: 'button', 'aria-label': '日時を決めて送る', 'aria-pressed': 'false', onclick: () => setWhenOpen(view.when.row.hidden) },
    icon('clock'),
  );
  const whenInput = el('input', { class: 'compose__when-input', type: 'datetime-local', 'aria-label': '送る日時', oninput: () => refreshSend() });
  const when = el(
    'div',
    { class: 'compose__when', hidden: true },
    el('span', { class: 'compose__attach-text', 'aria-hidden': 'true', text: '送る日時' }),
    whenInput,
    el('button', { class: 'button button--text', type: 'button', onclick: () => setWhenOpen(false) }, 'やめる'),
  );
  // 記事を書く形（新規ポストの長押しか、記事の下書きから）：タイトルの欄が出て、写真は見出しの写真になる。
  // 予約とカスタム絵文字は出さない（予約で預けられるのは短い投稿だけ。カスタム絵文字は、記事のページでは絵にならない）
  const { article = null } = compose;
  const titleInput = el('input', { class: 'compose__title', type: 'text', 'aria-label': 'タイトル', enterkeyhint: 'next', maxlength: '200', autocomplete: 'off' });
  titleInput.value = article?.title ?? '';
  const titleRow = el('label', { class: 'field compose__title-row' }, el('span', { 'aria-hidden': 'true', text: 'タイトル：' }), titleInput);
  const heading = el('h1', { class: 'large-title', id: 'compose-title', text: article?.edit ? '記事を直す' : article ? '記事' : compose.replyTo ? '返信' : '新規ポスト' });
  const dock = el('footer', { class: 'compose__dock' }, addPhoto, article ? null : whenToggle, emojiToggle, picker);
  // 中身の高さを測るための写し。欄と同じ幅と字だが、高さは 0 で、見えず、触れず、フォーカスも来ない
  const mirror = el('textarea', { class: 'compose__body compose__mirror', rows: '3', tabindex: '-1', 'aria-hidden': 'true', disabled: true });
  // 写真の欄。選んだ見本と、送る・取り消す。送り終わったら、画像を出す
  const thumb = el('img', { class: 'compose__thumb', alt: '選んだ写真', referrerpolicy: 'no-referrer' });
  const clip = el('video', { class: 'compose__thumb', 'aria-label': '選んだ動画', preload: 'metadata', playsinline: true, hidden: true, onerror: () => onClipError() });
  const attachText = el('p', { class: 'compose__attach-text', role: 'status' });
  const attachSend = el('button', { class: 'button button--primary', type: 'button', onclick: () => sendPickedPhoto() }, '写真を送る');
  const attachCancel = el('button', { class: 'button button--text', type: 'button', onclick: () => removePhoto() }, '取り消す');
  const attach = el(
    'div',
    { class: 'compose__attach', hidden: true },
    thumb,
    clip,
    el('div', { class: 'compose__attach-body' }, attachText, el('div', { class: 'compose__attach-actions' }, attachSend, attachCancel)),
  );

  // 記事のプレビューと、「編集」「プレビュー」の切り替え（setPreview）。短い投稿には出さない
  const box = el('div', { class: 'compose__preview', hidden: true });
  const modeButton = (preview, text) =>
    el('button', { class: 'compose__mode', type: 'button', 'aria-pressed': String(!preview), onpointerdown: () => noteField(), onclick: () => setPreview(preview), text });
  const modes = { edit: modeButton(false, '編集'), preview: modeButton(true, 'プレビュー') };
  const replyName = compose.replyTo ? nameOf(state, compose.replyTo.pubkey) : '';
  const quoteText = compose.quote ? `${nameOf(state, compose.quote.pubkey)}：${headOf(namedText(compose.quote.content, (pubkey) => nameOf(state, pubkey)), 120)}` : '';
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
        article ? el('div', { class: 'compose__modes', role: 'group', 'aria-label': '表示' }, modes.edit, modes.preview) : el('span', { class: 'nav__slot' }),
        send,
      ),
      el(
        'div',
        { class: 'page compose__page' },
        heading,
        replyName ? el('p', { class: 'field' }, '返信先：', el('b', { text: replyName })) : null,
        quoteText ? el('p', { class: 'quote quote--compose', text: quoteText }) : null,
        article ? titleRow : null,
        article ? attach : null, // 見出しの写真は、記事のページと同じく、タイトルと本文のあいだ
        textarea,
        mirror,
        article ? null : attach,
        when,
        notice,
      ),
      box,
      suggest,
      emojiPanel,
      dock,
    ),
  );
  dialog.addEventListener('cancel', (event) => {
    if (event.target !== dialog) return; // ファイル選びをやめたときの cancel も、ここまで上がってくる
    event.preventDefault();
    requestClose();
  });
  // 指の動きの持ち主は、シートにする。本文と候補の一覧は、はみ出しているときだけ動く。
  // それ以外（見出し・×↑の行・写真の行・背景）で指を動かしても、動きを後ろの一覧へ渡さない（iPhone では、渡って一覧が動いていた）
  dialog.addEventListener(
    'touchmove',
    (event) => {
      const area = event.target instanceof Element ? event.target.closest('.compose__page, .suggest, .compose__emoji') : null;
      // 本文・候補・カスタム絵文字の一覧は、はみ出しているときだけ、その中で動く（それ以外は、シートが持つ）
      const scrolls = area && area.scrollHeight > area.clientHeight;
      if (!scrolls) event.preventDefault();
    },
    { passive: false },
  );
  document.body.append(dialog);
  const page = dialog.querySelector('.compose__page');
  const reveal = () => {
    if (document.activeElement === titleInput) revealInput(page, titleRow, titleRow.getBoundingClientRect().bottom);
    else if (view?.article && textarea.selectionEnd < textarea.value.length) revealCaret(page, textarea, mirror);
    else revealInput(page, textarea, typingLineBottom(textarea, mirror));
  };

  // 見えている場所（visualViewport）に、シートを合わせる。キーボードが出ると、見えている場所はずれたり縮んだりする。
  // 上端は、見えている場所の上端から 2.75rem 下（キーボードが出ているあいだは 8px。ステータスバーの下に置く。CSS の dialog.sheet.compose と .compose--short）。高さは、見えている場所の高さから同じだけ引く。
  // 見出しと × は見えたまま、写真か動画を添えるボタンがキーボードの上に来る
  const viewport = window.visualViewport;
  const place = () => {
    const height = viewport ? viewport.height : window.innerHeight;
    dialog.style.setProperty('--view-top', `${Math.round(viewport ? viewport.offsetTop : 0)}px`);
    dialog.style.setProperty('--view-height', `${Math.round(height)}px`);
    dialog.classList.toggle('compose--short', height < SHORT_VIEW);
  };
  const onViewportChange = () => {
    place();
    if (!view?.preview) reveal();
  };
  // 幅が変わったとき（回転など）は、折り返しが変わるので、高さを中身に合わせ直す。合わせないと、下の行が欄の中で隠れる（issue #22）
  const onViewportResize = () => {
    if (!view?.preview) grow(); // 隠しているあいだは、測れない（戻るときに合わせる）
    onViewportChange();
  };
  place();
  viewport?.addEventListener('resize', onViewportResize);
  viewport?.addEventListener('scroll', onViewportChange);

  textarea.addEventListener('input', () => {
    refreshSend();
    grow();
    detectMention();
    reveal();
  });
  // パソコンのキーボード：Ctrl+Enter（Mac は ⌘+Enter）で、↑ を押したのと同じ。変換の途中と、送れないときは何もしない
  const sendByKey = (event) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.repeat) return;
    event.preventDefault();
    if (!view.send.disabled) submit();
  };
  (article ? dialog : textarea).addEventListener('keydown', sendByKey); // 記事では、プレビューを見ているときも効くように、シートで受ける
  titleInput.addEventListener('input', () => refreshSend());
  titleInput.addEventListener('focus', () => reveal());
  // タイトルで Enter（キーボードの「次へ」）を押すと、本文へ移る。変換を決める Enter では動かさない（keyCode 229 は、Safari の変換の Enter）
  titleInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey) return; // sendByKey
    event.preventDefault();
    textarea.focus();
    reveal();
  });
  textarea.addEventListener('click', detectMention);
  textarea.addEventListener('keyup', detectMention);

  view = {
    token,
    dialog,
    textarea,
    mirror,
    send,
    suggest,
    notice,
    mentions: [...(compose.mentions ?? [])],
    article, // 記事なら { title, d }（actions.js の newArticle）。公開した記事の直しなら、edit も付く（article-flow.js）。短い投稿なら null
    title: titleInput,
    preview: null, // プレビューを出しているあいだ { scrollTop, field }
    field: null, // 切り替えを押したときに、打っていた欄（noteField）
    kept: null, // プレビューを出したときに、新しく残した下書き
    parts: { page, dock, notice, box, modes },
    emojiToggle,
    emojiPanel,
    when: { row: when, input: whenInput, toggle: whenToggle },
    busy: false, // 予約しているあいだ（閉じない・書き換えない）
    emojiKey: null, // 一覧の中身（前と同じなら、並べ直さない）
    target: null, // 候補を出している「@…」（targetAt）
    photo: restoredPhoto(compose.photoUrl), // 選んだ写真 { file, video, preview, url, busy, error, broken }（url があれば、送り終わった写真）
    addPhoto,
    attach: { row: attach, thumb, clip, text: attachText, send: attachSend, cancel: attachCancel },
    reveal,
    dispose: () => {
      viewport?.removeEventListener('resize', onViewportResize);
      viewport?.removeEventListener('scroll', onViewportChange);
    },
  };
  if (article) void loadPreviewStyles();
  renderPhoto();
  refreshSend();
  lockScroll('compose');
  dialog.showModal();
  grow();
  if (article && !article.title) titleInput.focus();
  else textarea.focus();
  reveal();
}

function closeView() {
  const current = view;
  view = null;
  releasePreview(current.photo);
  current.dispose();
  current.dialog.close();
  current.dialog.remove();
  unlockScroll('compose');
}
