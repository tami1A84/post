// 画面の部品：アバター、上部のナビゲーション、ガラスのボタン、シート、読み込みの一行、ホーム画面への案内。
import { el, icon } from './dom.js';
import { avatarTransitionName, httpsUrl, initialOf, timeLabel } from './format.js';
import { goBack, replaceHash } from './history.js';
import { deskMode, glideListToTop, isDesktop } from './panes.js';
import { dropPicture, keepPicture } from './pictures.js';

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 写真がないとき（または読み込みに失敗したとき）は、灰色の円と名前の頭文字（foundation.identity）
// 読み込みに失敗したら、円のまま、少し後にもう一度読む。読めたら写真に替える（行を描き直すのを待たない）。回数には上限がある
// transition は、読む画面への動き（view-transition-name）。同じ画面に同じ名前を二つ置かない
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 300_000];

export function avatar({ picture, name, size = 'row', transition = '' }, attempt = 0) {
  const fallback = el('span', { class: `avatar avatar--${size} avatar--fallback`, 'aria-hidden': 'true', text: initialOf(name) });
  if (transition && !reduceMotion()) fallback.style.viewTransitionName = transition;
  const src = httpsUrl(picture);
  if (!src) return fallback;
  const img = el('img', { class: `avatar avatar--${size}`, src, alt: '', loading: 'lazy', decoding: 'async' });
  img.referrerPolicy = 'no-referrer';
  // 表示できた写真（自分とフォローしている人だけが来る。model.js の pictureOf）は端末に残し、次はすぐ出す
  img.addEventListener('load', () => void keepPicture(src), { once: true });
  img.addEventListener(
    'error',
    () => {
      void dropPicture(src);
      img.replaceWith(fallback);
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) return;
      setTimeout(() => {
        // 行がもう画面にないとき（描き直されたあと）は、読まない。描き直した行が、自分の写真を読む
        if (fallback.isConnected) fallback.replaceWith(avatar({ picture, name, size, transition }, attempt + 1));
      }, delay);
    },
    { once: true },
  );
  if (transition && !reduceMotion()) img.style.viewTransitionName = transition;
  return img;
}

export { avatarTransitionName };

// 上のバー。題は、大きなタイトルが上へ行ってから出る、ガラスのカプセル。押すと先頭へ戻る（foundation.glass）。
// 出ていないあいだは、押せず、フォーカスも読み上げもしない（CSS の visibility）
export function nav({ start = null, title = '', end = null } = {}) {
  return el(
    'header',
    { class: 'nav' },
    start ?? el('span', { class: 'nav__slot' }),
    title
      ? el('button', { class: 'glass glass--capsule nav__title', type: 'button', 'aria-label': `${title}の先頭へ戻る`, onclick: glideListToTop }, el('span', { class: 'nav__title-text', text: title }))
      : el('span', { class: 'nav__slot' }),
    end ?? el('span', { class: 'nav__slot' }),
  );
}

// 戻るボタン（href あり）は、履歴を戻る（左端のスワイプと同じ履歴）。href は、親の画面の場所として残す
// アイコンだけのボタンなので、マウスを重ねたら名前（と、あればキー）を出す（title）。読み上げの名前は aria-label のまま
export const tip = (label, key) => (key ? `${label}（${key}）` : label);

export function glassCircle({ icon: name, label, href, onClick, pressed, key }) {
  const attrs = { class: 'glass glass--circle', 'aria-label': label, title: tip(label, key), 'aria-pressed': pressed === undefined ? undefined : String(pressed) };
  if (href) {
    return el(
      'a',
      {
        ...attrs,
        href,
        onclick: (event) => {
          event.preventDefault();
          // 並べているときは、右の投稿の履歴に関わらず、左の一覧をすぐ親に替える
          if (deskMode() === 'three') replaceHash(href, 'back');
          else goBack(href);
        },
      },
      icon(name),
    );
  }
  return el('button', { ...attrs, type: 'button', onclick: onClick }, icon(name));
}

// 一覧の更新。引っ張る代わりにマウスで押すもので、指の画面には置かない（指では pull.js）。読んでいるあいだは押せなくする（呼ぶ側の disabled）
export function refreshCircle(onClick) {
  return isDesktop() ? glassCircle({ icon: 'refresh', label: '更新', onClick }) : null;
}

export function glassCapsule({ text, label, onClick, pressed, disabled = false }) {
  return el(
    'button',
    { class: 'glass glass--capsule', type: 'button', 'aria-label': label, 'aria-pressed': pressed === undefined ? undefined : String(pressed), disabled, onclick: onClick },
    text,
  );
}

// 一覧の上の一行。「アップデート：たった今」など。読んでいるとき・失敗したときは、その状態を書く（pattern.inbox）
export function updateLine(sync, now = Date.now()) {
  if (sync.status === 'loading') return 'リレーから読んでいます…';
  if (sync.status === 'error') return 'リレーから読めませんでした';
  if (sync.status === 'cached') return '保存した内容を表示しています';
  if (sync.status === 'done' && sync.at) return `アップデート：${sinceLabel(sync.at, now)}`;
  return '';
}

function sinceLabel(at, now) {
  const minutes = Math.floor((now / 1000 - at) / 60);
  if (minutes < 1) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  return timeLabel(at, now);
}

// ホーム画面への追加の案内（Safari のタブで開いている人に、一度だけ）。閉じたら二度と出さない
const NOTICE_KEY = 'post.home-notice-dismissed';
export function homeScreenNotice() {
  if (isDesktop()) return null; // Safari の共有メニューの案内なので、パソコンでは出さない
  if (window.navigator.standalone === true || !window.matchMedia('(display-mode: browser)').matches) return null;
  try {
    if (localStorage.getItem(NOTICE_KEY)) return null;
  } catch {
    // 保存できない環境では、案内を出すだけにする
  }
  const notice = el(
    'aside',
    { class: 'notice', role: 'note' },
    el('p', { text: 'Safariの共有メニューから「ホーム画面に追加」すると、通知が届き、データが消えにくくなります。' }),
    el(
      'button',
      {
        class: 'button button--text',
        type: 'button',
        onclick: () => {
          try {
            localStorage.setItem(NOTICE_KEY, '1');
          } catch {
            // 次に開いたときも案内が出るだけ
          }
          notice.remove();
        },
      },
      '閉じる',
    ),
  );
  return notice;
}
