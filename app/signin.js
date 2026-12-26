// 初回の画面の流れ（flow.signin）。鍵の操作は passkey.js、見た目は screens/welcome.js。
// WebAuthn は、クリックの中で直接呼ぶ（await を挟むと、Safari が操作として認めないことがあるため）。
import { getState, update } from './store.js';
import * as passkey from './passkey.js';
import { parseBackup } from './backup.js';
import { replaceHash } from './history.js';
import { openImport } from './keys.js';
import { startSession } from './actions.js';
import { takeTarget } from './after-signin.js';

// 4つのアプリ（連絡先・メッセージ・ポスト・リレー）で同じ言葉。エラーは1文で、句点で終える（flow.signin）
export const TEXT = {
  unsupported: 'このブラウザではパスキーを使えません。iPhoneではiOS 18以降が必要です。',
  noPrf: 'このパスキーでは鍵を開けません。別のパスキーか、iOS 18以降のiPhoneでお試しください。',
  insecure: 'パスキーは、https でつないだときだけ使えます。',
  createFailed: '始められませんでした。もう一度お試しください。',
  loginFailed: 'サインインできませんでした。もう一度お試しください。',
  openFailed: 'サインインできませんでした。もう一度お試しください。',
  failed: 'うまくいきませんでした。もう一度お試しください。',
  backupFormat: 'バックアップのファイルではありません。',
  backupCredential: 'このパスキーのバックアップではありません。',
  backupMismatch: 'このバックアップのパスキーで、鍵を開けませんでした。',
  notHere: 'この場所ではパスキーを作れません。',
  noKeyInfo: 'この端末には、このパスキーの鍵の情報がありません。',
  deriveNote: '以前、別の鍵を取り込んで使っていた場合は、別のアカウントになります。',
};

function patchSignin(patch) {
  update({ signin: { ...getState().signin, ...patch } });
}

// 鍵が決まったら、一覧（受信）へ。サインインの前に開かれた場所（連絡先からのメンションなど）があれば、そこへ。初回の画面は履歴に残さない
function enter(keyInfo) {
  patchSignin({ busy: false, notice: '', choice: null });
  startSession(keyInfo.pubkey);
  replaceHash(takeTarget(), 'none');
}

// 自分でやめた（Face ID を閉じた）ときは、何も出さない（4つのアプリで同じ）
function describe(error, fallback) {
  if (String(error?.message ?? '').includes('PRF secret not available')) return TEXT.noPrf;
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return '';
  return fallback;
}

// 処理の枠：処理中は二重に動かさず、失敗は通知に出す。task は、同期の部分でパスキーを呼ぶ
async function attempt(fallback, task) {
  if (getState().signin.busy) return;
  patchSignin({ busy: true, notice: '' });
  try {
    await task();
  } catch (error) {
    patchSignin({ notice: describe(error, fallback) });
  } finally {
    patchSignin({ busy: false });
  }
}

export async function checkSupport() {
  patchSignin({ support: await passkey.passkeySupport() });
}

// 残っている鍵があれば、確認なしで一覧へ入れる（起動時）
export function rememberedMe() {
  const keyInfo = passkey.rememberedKeyInfo();
  return keyInfo ? { pubkey: keyInfo.pubkey } : null;
}

// 新しく始める。作れない場所（本番のドメインと localhost 以外）では、何も出さずに止める（パスキーを作る前に）
export function startWithNewPasskey() {
  if (!passkey.canCreateHere()) return undefined;
  return attempt(TEXT.createFailed, async () => {
    enter(await passkey.createAccount());
  });
}

// 「既存のキーではじめる」のシート：パスキーで入る、または秘密鍵を取り込む（取り込みは、鍵とセキュリティと同じシート）
export function openExistingKey() {
  patchSignin({ choice: { kind: 'existing' }, notice: '' });
}

export function signInWithPasskey() {
  return attempt(TEXT.loginFailed, async () => {
    const result = await passkey.signIn();
    // 端末に残っている鍵で入るときも、今の鍵にしてから入る
    if (result.status === 'restored') return enter(passkey.useAccount(result.keyInfo));
    if (result.status === 'ambiguous') {
      return patchSignin({ choice: { kind: 'ambiguous', candidates: result.candidates } });
    }
    return patchSignin({ choice: { kind: 'unknown', credentialId: result.credentialId, step: 'ask' } });
  });
}

// 「既存のキーではじめる」のシートから、秘密鍵の取り込みへ（同じシートを閉じてから開く）
export function importFromWelcome() {
  if (!passkey.canCreateHere()) return undefined;
  patchSignin({ choice: null, notice: '' });
  return openImport();
}

// ambiguous のシートで選んだ行
export function chooseAccount(keyInfo) {
  enter(passkey.useAccount(keyInfo));
}

// unknown：「このパスキーの鍵で始める」を押したら、確認の文を出してから開く
export function askToOpen() {
  const { choice } = getState().signin;
  if (choice?.kind === 'unknown') patchSignin({ choice: { ...choice, step: 'confirm' }, notice: '' });
}

export function openUnknown() {
  const { choice } = getState().signin;
  if (choice?.kind !== 'unknown') return undefined;
  return attempt(TEXT.openFailed, async () => {
    enter(await passkey.openWithPasskey(choice.credentialId));
  });
}

// unknown：バックアップのファイルから戻す（同じパスキーのものだけ）
export function restoreFromBackup(file) {
  const { choice } = getState().signin;
  if (choice?.kind !== 'unknown') return undefined;
  return attempt(TEXT.failed, async () => {
    const result = parseBackup(await file.text(), choice.credentialId);
    if (result.error === 'credential') return patchSignin({ notice: TEXT.backupCredential });
    if (result.error) return patchSignin({ notice: TEXT.backupFormat });
    enter(passkey.useAccount(result.keyInfo));
  });
}

// 「既存のキーではじめる」：バックアップのファイルで入る（いつものアカウントに戻す。同じパスキーの別の鍵は外す）
export function enterWithBackup(file) {
  return attempt(TEXT.backupMismatch, async () => {
    const result = parseBackup(await file.text());
    if (result.error) return patchSignin({ notice: TEXT.backupFormat });
    try {
      enter(await passkey.signInWithBackup(result.keyInfo));
    } catch (error) {
      if (error?.message === passkey.BACKUP_MISMATCH) return patchSignin({ notice: TEXT.backupMismatch });
      throw error;
    }
  });
}

export function dismiss() {
  patchSignin({ choice: null, notice: '' });
}
