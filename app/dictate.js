// 検索の欄の右端のマイク（オーナーの依頼、2026-12-29「iPhoneの音声入力使って。マイクアイコンを検索タブに右端に置いて」）。
// iPhone の聞き取り（Safari の SpeechRecognition）で、話した言葉を欄に入れる。入れるだけで、確定も送信もしない。APIキーも料金もいらない。
// 出すのは iPhone だけ。聞き取りのない iPhone にも出さない（押しても何も起きないボタンになるため）。
// iOS 27 には、2回目から音が届かず、知らせもなく黙る不具合がある（WebKit 326069・321436・331739）。黙ったら終わらせ、
// その次からは、押すと欄を開く（キーボードのマイクで話せる）。アプリを開き直すと、また聞き取りから試す。
// 同じ部品を持つアプリ（連絡先・ポスト app/dictate.js、メッセージ・リレー・カレンダー src/lib/dictate.ts）は同じ中身にする。

/** 言葉がとだえてから、話し終えたとみなすまで */
const QUIET_MS = 2000;
/** 何も聞こえないまま待つ長さ */
const WAIT_MS = 7000;
/** 終わりを頼んでから、返事を待つ長さ */
const END_MS = 1500;
/** 聞き取れなかったと出しておく長さ */
const NOTE_MS = 4000;

const LABEL = '音声入力';

let live = null;
let started = 0;
/** この起動のあいだ、聞き取りをあきらめて、キーボードに任せるか */
let gaveUp = false;

const recognizer = () => {
  const w = window;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** マイクを出すか。iPhone で、聞き取りがあるときだけ。 */
export const canDictate = () => /iPhone/.test(navigator.userAgent) && !!recognizer();

function paint({ input, button, hint }, listening, note = '') {
  button.setAttribute('aria-pressed', String(listening));
  button.setAttribute('aria-label', listening ? '音声入力をやめる' : note ? `${LABEL}（${note}）` : LABEL);
  input.placeholder = listening ? '聞いています' : note || hint;
}

function finish(s, { quietly = false, ended = false } = {}) {
  if (live !== s) return;
  live = null;
  clearInterval(s.timer);
  if (!ended) s.rec.abort();
  const { field } = s;
  if (s.text || quietly) {
    if (!s.text) field.input.value = s.before;
    return paint(field, false);
  }
  field.input.value = s.before;
  // 1回目に何も聞こえないのは、話さなかっただけかもしれない。2回目からは、iOS の不具合とみなす
  if (s.refused || started > 1) gaveUp = true;
  paint(field, false, s.refused ? '使えません' : '聞き取れません');
  setTimeout(() => {
    if (live?.field !== field) paint(field, false);
  }, NOTE_MS);
}

/** 終わりを頼む。最後の言葉が届くまで、少し待つ。 */
function stop(s) {
  if (s.stoppedAt) return;
  s.stoppedAt = Date.now();
  s.rec.stop();
}

function tick(s) {
  if (!s.field.input.isConnected) return finish(s, { quietly: true }); // 画面を離れた
  const now = Date.now();
  if (s.stoppedAt) {
    if (now - s.stoppedAt > END_MS) finish(s);
  } else if (s.at && now - s.at > (s.text ? QUIET_MS : WAIT_MS)) stop(s);
}

function start(key, field) {
  const rec = new (recognizer())();
  rec.lang = 'ja-JP';
  rec.continuous = false;
  rec.interimResults = true;
  const s = { key, field, rec, before: field.input.value, text: '', at: 0, stoppedAt: 0, refused: false, timer: setInterval(() => tick(s), 250) };
  live = s;
  started += 1;
  const opened = () => {
    s.at ||= Date.now();
  };
  rec.addEventListener('start', opened);
  rec.addEventListener('audiostart', opened);
  rec.addEventListener('result', (e) => {
    if (live !== s) return;
    const text = Array.from(e.results, (r) => r[0]?.transcript ?? '')
      .join('')
      .trim()
      .replace(/[。、]+$/, '');
    if (!text) return;
    s.at = Date.now();
    if (text === s.text) return;
    s.text = text;
    s.field.input.value = text;
    s.field.input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  rec.addEventListener('error', (e) => {
    s.refused = ['not-allowed', 'service-not-allowed'].includes(e.error ?? '');
    s.stoppedAt ||= Date.now(); // 終わりの知らせが来なくても、終わらせる
  });
  rec.addEventListener('end', () => finish(s, { ended: true }));
  // キーボードを閉じて、結果の一覧を見せる
  field.input.blur();
  field.input.value = '';
  paint(field, true);
  try {
    rec.start();
  } catch {
    finish(s);
  }
}

/**
 * 欄とマイクのボタンをつなぐ。key は欄の名前。聞いているあいだに画面が組み直されたら、同じ名前の新しい欄が続きを受け取る。
 * 欄の値を入れたあとに呼ぶ。
 */
export function dictate(input, button, key) {
  const field = { input, button, hint: input.placeholder };
  const mine = live?.key === key ? live : null;
  if (mine) {
    mine.field = field;
    input.value = mine.text;
  }
  paint(field, !!mine);
  button.addEventListener('click', () => {
    if (live?.field === field) {
      // 話す前にやめたら、何も言わずに戻す
      if (live.text) stop(live);
      else finish(live, { quietly: true });
    } else if (gaveUp) input.focus();
    else {
      if (live) finish(live, { quietly: true });
      start(key, field);
    }
  });
  // 聞いているあいだに欄を押したら、文字で打つ
  input.addEventListener('focus', () => {
    if (live?.field === field) finish(live, { quietly: true });
  });
}

/** アプリを離れたら、聞くのをやめる。 */
if (typeof document !== 'undefined')
  document.addEventListener?.('visibilitychange', () => {
    if (document.hidden && live) finish(live, { quietly: true });
  });
