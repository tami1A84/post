// 既存の秘密鍵の取り込み、バックアップ、ログアウト（flow.signin）。
// 取り込みは、バックアップを保存するまで完了にしない。取り込むまで、鍵はこの端末に残らない。
// 秘密鍵の文字は、読んだあとすぐに捨てる（画面にも状態にも残さない）。
import { getState, update } from './store.js';
import * as passkey from './passkey.js';
import { parseSecret } from './secret.js';
import { replaceHash } from './history.js';
import { startSession, leaveAccount } from './actions.js';
import { nsecFromHex } from './bech32.js';
import { takeTarget } from './after-signin.js';

export const TEXT = {
  format: '秘密鍵の形ではありません。nsec で始まる文字、または64文字の16進数を貼り付けてください',
  duplicate: 'この鍵は、この端末にもうあります。そのアカウントで開いてください',
  importFailed: '取り込めませんでした。もう一度お試しください',
  cancelled: 'パスキーの確認が取り消されました',
  unsupported: 'このパスキーでは鍵を開けません。別のパスキーか、iOS 18以降のiPhoneでお試しください',
  notHere: 'この場所では、新しいパスキーは作れません',
  exportFailed: '表示できませんでした。もう一度お試しください',
  copied: 'コピーしました',
  copyFailed: 'コピーできませんでした。文字を長押しして選んでください',
};

const CLOSED = Object.freeze({ sheet: null, busy: false, notice: '', pending: null, saved: false, exportStep: null });

// 書き出した秘密鍵（nsec）。状態（store）にも保存にも置かない。閉じる・画面を離れる・アプリを隠すと消す（flow.signin）
let revealed = null;

function patchKeys(patch) {
  update({ keys: { ...getState().keys, ...patch } });
}

function describe(error) {
  if (String(error?.message ?? '').includes('PRF secret not available')) return TEXT.unsupported;
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return TEXT.cancelled;
  return TEXT.importFailed;
}

function describeExport(error) {
  if (String(error?.message ?? '').includes('PRF secret not available')) return TEXT.unsupported;
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return TEXT.cancelled;
  return TEXT.exportFailed;
}

// バックアップのファイル（JSON）。wrap で包んだ秘密鍵を含む。パスキーがないと開けない
export function downloadBackup(keyInfo) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(keyInfo, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `post-backup-${keyInfo.pubkey.slice(0, 8)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function openImport() {
  patchKeys({ ...CLOSED, sheet: 'import' });
}

// この端末からアカウントを消す確認。パスキーは消えない（削除の中身は confirmDelete）
export function openDelete() {
  patchKeys({ ...CLOSED, sheet: 'delete' });
}

// 秘密鍵の書き出し：先に警告を出す。表示は、Face IDで確かめたあと（revealSecret）
export function openExport() {
  patchKeys({ ...CLOSED, sheet: 'export', exportStep: 'warn' });
}

export function closeSheet() {
  revealed = null;
  patchKeys({ ...CLOSED });
}

// 貼り付けられた秘密鍵を、新しいパスキーで包む。完了は、バックアップを保存してから
export function importSecret(text) {
  if (getState().keys.busy) return undefined;
  if (!passkey.canCreateHere()) {
    patchKeys({ notice: TEXT.notHere });
    return undefined;
  }
  const secret = parseSecret(text);
  if (!secret) {
    patchKeys({ notice: TEXT.format });
    return undefined;
  }
  if (passkey.hasAccount(secret.pubkey) || passkey.currentKeyInfo()?.pubkey === secret.pubkey) {
    secret.bytes.fill(0);
    patchKeys({ notice: TEXT.duplicate });
    return undefined;
  }
  // WebAuthn は、クリックの中で直接呼ぶ（await より前に）
  patchKeys({ busy: true, notice: '' });
  return passkey.importWithNewPasskey(secret.bytes).then(
    (keyInfo) => patchKeys({ busy: false, sheet: 'backup', pending: keyInfo, saved: false }),
    (error) => patchKeys({ busy: false, notice: describe(error) }),
  );
}

export function saveImportBackup() {
  const { pending } = getState().keys;
  if (!pending) return;
  downloadBackup(pending);
  patchKeys({ saved: true });
}

// バックアップを保存したあとだけ、取り込んだ鍵を今のアカウントにして一覧（受信）へ
export function completeImport() {
  const { pending, saved } = getState().keys;
  if (!pending || !saved) return;
  passkey.useAccount(pending);
  patchKeys({ ...CLOSED });
  update({ signin: { ...getState().signin, choice: null, notice: '' } });
  startSession(pending.pubkey);
  replaceHash(takeTarget(), 'none');
}

// 今のアカウントのバックアップを保存する（取り込んだ鍵。wrap で包んだ鍵のとき）
export function saveAccountBackup() {
  const keyInfo = passkey.currentKeyInfo();
  if (keyInfo) downloadBackup(passkey.backupOf(keyInfo));
}

// ログアウト。今の鍵だけ外す（登録簿は残る）。この端末の受信・下書き・既読の記録は、その鍵の分を消す（ガイド）
export async function logoutNow() {
  const pubkey = getState().me?.pubkey ?? null;
  passkey.logout();
  await leaveAccount();
  replaceHash('#/welcome', 'none');
  return pubkey;
}

// 画面を離れたとき、アプリを隠したときは、書き出した値を残さない（表示していたシートも閉じる）
export function hideRevealed() {
  if (revealed === null) return;
  revealed = null;
  patchKeys({ ...CLOSED });
}

// この端末からアカウントを消す。パスキーは消えない。取り込んだ鍵は、バックアップがないと戻せない（シートで伝える）
export async function confirmDelete() {
  const keyInfo = passkey.currentKeyInfo();
  revealed = null;
  patchKeys({ ...CLOSED });
  if (keyInfo) passkey.forgetAccount(keyInfo);
  await leaveAccount();
  replaceHash('#/welcome', 'none');
}

// 書き出す：Face IDで確かめてから表示する（flow.signin）。WebAuthn は、クリックの中で直接呼ぶ（await より前に）
export function revealSecret() {
  const keyInfo = passkey.currentKeyInfo();
  if (!keyInfo || getState().keys.busy) return undefined;
  patchKeys({ busy: true, notice: '' });
  return passkey.exportSecretHex(keyInfo).then(
    (hex) => {
      // 確認の途中でシートを閉じたら、あとから届いた値は使わない
      if (getState().keys.sheet !== 'export') return;
      try {
        revealed = nsecFromHex(hex);
        patchKeys({ busy: false, exportStep: 'shown' });
      } catch {
        patchKeys({ busy: false, notice: TEXT.exportFailed });
      }
    },
    (error) => patchKeys({ busy: false, notice: describeExport(error) }),
  );
}

// 画面に出す値（表示のためだけ。状態には入らない）
export function shownSecret() {
  return revealed;
}

// コピーは、ボタンを押したときだけ。結果は、シートの中に出す（シートの下の一行は見えないため）
export async function copySecret() {
  if (revealed === null) return;
  try {
    await navigator.clipboard.writeText(revealed);
    patchKeys({ notice: TEXT.copied });
  } catch {
    patchKeys({ notice: TEXT.copyFailed });
  }
}
