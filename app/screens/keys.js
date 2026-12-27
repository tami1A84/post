// 鍵とセキュリティ（アカウントの一覧から開く）。16進の公開鍵は、ここにだけ出す（foundation.identity）。
// 秘密鍵の書き出し・取り込み・削除・ログアウトは、ここから。開いただけでは、Face ID を求めない（flow.signin）。
import { el, icon } from '../dom.js';
import { glassCircle, nav } from '../components.js';
import { copyText } from '../actions.js';
import { shortHex } from '../format.js';
import * as keys from '../keys.js';
import * as passkey from '../passkey.js';
import { otherPubkey } from '../signer.js';
import { SCHEDULED_LEAVE_NOTE, openSheet } from './sheets.js';
import { scheduledCount } from '../model.js';
import { getState } from '../store.js';
import { nwcStatus } from '../nwc-store.js';
import { prepareWallet } from '../zap-flow.js';

const LOGOUT_MESSAGE = 'この端末の受信・下書き・既読の記録が消えます。';
const PASSKEY_STAYS = 'パスキーは残るので、同じパスキーでまた入れます。';

function row(title, onClick, destructive = false) {
  return el(
    'button',
    { class: destructive ? 'cell cell--destructive' : 'cell', type: 'button', onclick: onClick },
    el('span', { class: 'cell__title', text: title }),
    icon('chevron', 'chev'),
  );
}

// ログアウトは、確認のシートを経由する（この端末の記録が消えるため）
function logoutRow() {
  return row('サインアウト', () =>
    openSheet({
      kind: 'confirm',
      title: 'サインアウトしますか',
      message: `${LOGOUT_MESSAGE}${otherPubkey() ? '' : PASSKEY_STAYS}${scheduledCount(getState()) > 0 ? SCHEDULED_LEAVE_NOTE : ''}`,
      label: 'サインアウト',
      tone: 'quiet',
      run: () => keys.logoutNow(),
    }),
  );
}

export function keysView(state) {
  const node = el('section', { class: 'screen screen--plain', 'aria-label': '鍵とセキュリティ' });

  const build = (s) => {
    const pubkey = s.me?.pubkey ?? '';
    const keyInfo = passkey.currentKeyInfo();

    const publicKey = el(
      'button',
      { class: 'cell', type: 'button', 'aria-label': '公開鍵（16進）をコピー', onclick: () => void copyText(pubkey) },
      el('span', { class: 'cell__title', text: '公開鍵（16進）' }),
      el('span', { class: 'cell__value', text: shortHex(pubkey) }),
      icon('copy', 'chev'),
    );

    // 隠した入り口（signer.js）から入っているときは、秘密鍵がこの端末にないので、サインアウトだけ
    const elsewhere = otherPubkey() !== null;
    const keyRows = elsewhere ? [] : [row('秘密鍵を取り込む', () => keys.openImport())];
    if (keyInfo) keyRows.push(row('バックアップを保存', () => keys.saveAccountBackup()));
    if (keyInfo) keyRows.push(row('秘密鍵を書き出す', () => keys.openExport()));

    const accountRows = [];
    if (keyInfo || elsewhere) accountRows.push(logoutRow());
    if (keyInfo) accountRows.push(row('この端末からアカウントを削除', () => keys.openDelete(), true));

    // ウォレット（この端末だけに保存。行には、つながっているかとホスト名だけ。接続と外すのは、シートで）
    const wallet = nwcStatus(pubkey);
    const walletRow = el(
      'button',
      {
        class: 'cell',
        type: 'button',
        onclick: () => {
          prepareWallet();
          openSheet({ kind: 'wallet' });
        },
      },
      el('span', { class: 'cell__title', text: 'ウォレット' }),
      el('span', { class: 'cell__value', text: wallet.connected ? wallet.host : 'つないでいません' }),
      icon('chevron', 'chev'),
    );

    node.replaceChildren(
      nav({ start: glassCircle({ icon: 'back', label: '受信ボックス', href: '#/mailboxes' }), title: '鍵とセキュリティ' }),
      el(
        'main',
        { class: 'page' },
        el('h1', { class: 'large-title', text: '鍵とセキュリティ' }),
        el('div', { class: 'group' }, publicKey),
        keyRows.length ? el('div', { class: 'group' }, ...keyRows) : null,
        el('div', { class: 'group' }, walletRow),
        accountRows.length ? el('div', { class: 'group' }, ...accountRows) : null,
        elsewhere
          ? null
          : el('p', { class: 'keys-note', text: '秘密鍵は、この端末の外に送りません。取り込んだ鍵は、パスキーで暗号化してこの端末に保存します。' }),
      ),
    );
  };

  build(state);
  return { node, update: build };
}
