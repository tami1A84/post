// 初回の画面（flow.signin）。アプリアイコン、名前、主ボタン、テキストボタン。この2つ以外は置かない。説明文も置かない。
// 形・ボタンの順・言葉は、@twig の4つのアプリで共通（flow.signin の「4つのアプリで共通」）。
// 状態のお知らせ（使えない場所、https でないとき）は、ボタンの上に一行で出す。
import { el } from '../dom.js';
import { canCreateHere } from '../passkey.js';
import { TEXT, countTap, openExistingKey, startWithNewPasskey } from '../signin.js';

function noticeFor(signin) {
  if (signin.notice) return signin.notice;
  if (signin.support === 'insecure') return TEXT.insecure;
  if (signin.support === 'unsupported') return TEXT.unsupported;
  if (signin.support !== 'checking' && !canCreateHere()) return TEXT.notHere;
  return '';
}

function actions(state) {
  const { signin } = state;
  const blocked = signin.support !== 'ok' || !canCreateHere() || signin.busy;
  const notice = noticeFor(signin);
  return el(
    'div',
    { class: 'welcome__actions' },
    notice ? el('p', { class: 'welcome__notice', role: 'status', text: notice }) : null,
    el('button', { class: 'button button--primary', type: 'button', disabled: blocked, onclick: () => startWithNewPasskey(), text: 'パスキーで始める' }),
    el('button', { class: 'button button--text', type: 'button', disabled: signin.busy, onclick: () => openExistingKey(), text: '既存のキーではじめる' }),
  );
}

export function welcomeView(state) {
  let slot = actions(state);
  const node = el(
    'main',
    { class: 'welcome screen--plain', onclick: countTap },
    el(
      'div',
      { class: 'welcome__hero' },
      el('img', { class: 'welcome__icon', src: 'icons/art-192.png', alt: '', width: '112', height: '112' }),
      el('h1', { class: 'welcome__title', text: 'ポスト' }),
    ),
    slot,
  );
  return {
    node,
    update(next) {
      const fresh = actions(next);
      slot.replaceWith(fresh);
      slot = fresh;
    },
  };
}
