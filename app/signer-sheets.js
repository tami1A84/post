// 拡張機能・署名アプリ（signer.js）が、画面の外から出すシート：押していないときに開けなかった理由の1文と、署名アプリの確認のページ。
import { el } from './dom.js';
import { watchSigner } from './signer.js';

let shown = '';

function openDialog(label, nodes) {
  const dialog = el('dialog', { class: 'sheet', 'aria-label': label });
  const close = () => dialog.close();
  dialog.addEventListener('close', () => {
    dialog.remove();
    shown = '';
  });
  dialog.append(el('div', { class: 'sheet__inner' }, el('span', { class: 'grabber', 'aria-hidden': 'true' }), ...nodes(close)));
  document.body.append(dialog);
  dialog.showModal();
}

const closeButton = (close, text) => el('button', { class: 'button button--text', type: 'button', onclick: close, text });

// 起動のときに1回呼ぶ
export function followSigner() {
  watchSigner({
    tell(text) {
      // 同じ1文を重ねない
      if (shown === text) return;
      openDialog(text, (close) => [
        el('p', { class: 'sheet__text', role: 'alert', text }),
        el('div', { class: 'sheet__actions' }, closeButton(close, '閉じる')),
      ]);
      shown = text;
    },
    openPage(url) {
      openDialog('署名アプリの確認', (close) => [
        el('p', { class: 'sheet__text', text: '署名アプリの確認が必要です。' }),
        el(
          'div',
          { class: 'sheet__actions' },
          el('a', { class: 'button button--primary', href: url, target: '_blank', rel: 'noopener noreferrer', onclick: close, text: '確認のページを開く' }),
          closeButton(close, 'やめる'),
        ),
      ]);
    },
  });
}
