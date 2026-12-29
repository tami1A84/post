// Nosskey（パスキー）の操作をまとめる。画面は、ここの関数の結果だけを使う（flow.signin）。
// 直接モード（createNostrKey）で鍵を作る。秘密鍵の値は、ここから外に出さない。
import { hexToBytes } from './vendor/nostr.js';
import { canCreatePasskey, rpIdFor } from './origin.js';
import { isValidEvent } from './events.js';
import { Keys, otherPubkey } from './signer.js';

// パスキーの名前（iCloud キーチェーンの一覧に出る）。SDK の初期値は使わない
const PASSKEY_USER = { name: 'ポスト', displayName: 'ポスト' };
// 書き込む種類。隠した入り口（signer.js）で、署名アプリに先に伝える
const APP = { name: 'ポスト', kinds: [1, 3, 5, 7, 9734, 10000, 10003, 24242, 30023] };
const IP_ADDRESS = /^\d+(\.\d+){3}$/;

// rpId はアプリのドメインに結びつける。今は実行している場所のホスト名（IP アドレスではパスキーを作れない）
// post.atwig.xyz では、4つのアプリで共通の atwig.xyz にする（origin.js）
const HOSTNAME = location.hostname;
const RP_ID = rpIdFor(HOSTNAME);

// 新しいパスキーを作ってよいのは、本番のドメインと localhost だけ（origin.js）。作る関数は、ここを通る
export const NOT_HERE = 'passkey-not-here';
export function canCreateHere() {
  return canCreatePasskey(location.hostname);
}
function assertCanCreate() {
  if (!canCreateHere()) throw new Error(NOT_HERE);
}

let manager = null;
function nosskey() {
  // キャッシュは60秒。続けて行う操作（リアクションを続けて押す、など）では、Face ID の確認を1回で済ませる
  manager ??= new Keys(
    {
      cacheOptions: { enabled: true, timeoutMs: 60000 },
      prfOptions: { rpId: RP_ID, userVerification: 'required', residentKey: 'required', requireResidentKey: true },
    },
    APP,
  );
  return manager;
}

// 端末に残っている鍵（確認なし）。起動のとき、一覧へ入るために使う
export function rememberedKeyInfo() {
  return nosskey().getCurrentKeyInfo();
}

// 初回の確認。isPrfSupported() は、パスキーが1つもない端末では false になるため使わない（新しく始める人を止めてしまう）。
// iOS 18 未満は、作るか開くときに分かる
export async function passkeySupport() {
  if (!window.isSecureContext || IP_ADDRESS.test(HOSTNAME) || HOSTNAME.includes(':')) return 'insecure';
  if (!window.PublicKeyCredential || !navigator.credentials) return 'unsupported';
  try {
    const capabilities = await PublicKeyCredential.getClientCapabilities?.();
    if (capabilities?.['extension:prf'] === false) return 'unsupported';
  } catch {
    // 対応の一覧が取れなくても、実際に作る・開くときの結果で伝える
  }
  return 'ok';
}

// 新しく始める：パスキーを作り、その場で鍵を導出する
export async function createAccount() {
  assertCanCreate();
  const credentialId = await nosskey().createPasskey({ user: PASSKEY_USER });
  const keyInfo = await nosskey().createNostrKey(credentialId);
  nosskey().setCurrentKeyInfo(keyInfo);
  return keyInfo;
}

// ログイン：結果（restored / ambiguous / unknown）だけを返す。current への保存は呼び出し側が決める
export function signIn() {
  return nosskey().loginWithPasskey();
}

export function useAccount(keyInfo) {
  nosskey().setCurrentKeyInfo(keyInfo);
  return keyInfo;
}

// バックアップのファイルで入る。パスキー（Face ID）で一度署名して、ファイルの鍵とパスキーが合うことを確かめる。
// 同じパスキーにつながった別の鍵（「このパスキーの鍵で始める」で作ったもの）は、この端末の一覧から外す。
// 外さないと、次の「パスキーでサインイン」で、その別の鍵に自動で入ってしまうため（issue #20。メッセージ #7 と同じ）
export const BACKUP_MISMATCH = 'backup-mismatch';
export async function signInWithBackup(keyInfo) {
  const check = await nosskey().signEventWithKeyInfo(
    { kind: 20000, content: '', tags: [], created_at: Math.floor(Date.now() / 1000) },
    keyInfo,
  );
  if (check.pubkey !== keyInfo.pubkey || !isValidEvent(check)) throw new Error(BACKUP_MISMATCH);
  for (const other of nosskey().findKeyInfosByCredentialId(keyInfo.credentialId)) {
    if (other.pubkey !== keyInfo.pubkey) nosskey().removeKeyInfo(other.pubkey, other.credentialId);
  }
  nosskey().setCurrentKeyInfo(keyInfo);
  return keyInfo;
}

// この端末に情報がないパスキーで開く。引数の ID を必ず渡す（省略すると、どのパスキーでもよくなる）
export async function openWithPasskey(credentialId) {
  const keyInfo = await nosskey().createNostrKey(hexToBytes(credentialId));
  nosskey().setCurrentKeyInfo(keyInfo);
  return keyInfo;
}

// 既存の秘密鍵を、新しいパスキーで包む（wrap）。保存はしない。呼び出し側が、バックアップを保存してから有効にする
export async function importWithNewPasskey(secretBytes) {
  assertCanCreate();
  const credentialId = await nosskey().createPasskey({ user: PASSKEY_USER });
  return nosskey().importNostrKey(secretBytes, credentialId);
}

// 今の鍵（確認なし）
export function currentKeyInfo() {
  return nosskey().getCurrentKeyInfo();
}

// この端末に、同じ公開鍵のアカウントがあるか
export function hasAccount(pubkey) {
  return nosskey().listKeyInfos().some((info) => info.pubkey === pubkey);
}

// バックアップのファイルにする内容（wrap の暗号化された秘密鍵を含む。パスキーがないと開けない）
export function backupOf(keyInfo) {
  return nosskey().backupKeyInfo(keyInfo.pubkey, keyInfo.credentialId) ?? keyInfo;
}

// ログアウト：今の鍵だけ外す。登録簿は残すので、同じパスキーでまた入れる（ガイド）
export function logout() {
  nosskey().clearCurrentKeyInfo();
}

// この端末からアカウントを消す：登録簿からこの鍵を外し、今の鍵なら今の鍵も外す。パスキーは端末に残る（flow.signin）
export function forgetAccount(keyInfo) {
  nosskey().removeKeyInfo(keyInfo.pubkey, keyInfo.credentialId);
  if (nosskey().getCurrentKeyInfo()?.pubkey === keyInfo.pubkey) nosskey().clearCurrentKeyInfo();
}

// 秘密鍵の16進（書き出し）。キャッシュを空にしてから呼ぶので、必ず Face ID を求める。呼び出し側（keys.js）だけが受け取る
export async function exportSecretHex(keyInfo) {
  nosskey().clearAllCachedKeys();
  return nosskey().exportNostrKey(keyInfo);
}

// 鍵のキャッシュを空にする。このあとの unlockForWrite で、必ず Face ID を求める（ZAP は送るたびに確認する。オーナーの決定、2026-12-21）
export function clearKeyCache() {
  nosskey().clearAllCachedKeys();
}

// 鍵を取り出す確認（Face ID）が進んでいるあいだ、その終わりを待つ。WebAuthn は一度に一つしか開けず、
// 取り出しの途中で署名を始めると「A request is already pending」で失敗するため
let unlocking = null;

// 書き込みの署名（flow.passkey-signin）。書き込むときだけ呼ぶ。秘密鍵の値は SDK の中で使い、ここには出ない。
// 待っているあいだに次の確認が始まっていたら、それも待つ（withKey）。1回だけ待つと、ブロックの一覧の確認を閉じたあと、
// 送信の確認と重なって、確認しても投稿が失敗する
export const signWithCurrentKey = (template) => withKey(async () => nosskey().signEvent(template));

// 鍵を取り出す処理を、終わるまでの目印を付けて始める。すでに進んでいれば、その終わりを待ってから始める（Face ID は、その1回で済む）。
// 進んでいなければ、呼ばれたその場で始める（Safari は、押した処理の中でしか Face ID を出さないため）
async function withKey(task) {
  while (unlocking) await unlocking;
  return hold(task());
}
function hold(running) {
  const settled = running.then(
    () => {},
    () => {},
  );
  unlocking = settled;
  void settled.then(() => {
    if (unlocking === settled) unlocking = null;
  });
  return running;
}

function currentPubkey() {
  if (otherPubkey()) return otherPubkey();
  const keyInfo = nosskey().getCurrentKeyInfo();
  if (!keyInfo) throw new Error('No current NostrKeyInfo set');
  return keyInfo.pubkey;
}

// 自分宛てに暗号化したもの（ブロックの一覧）を開く。ほかのアプリの古い書き方（NIP-04）も読む
export const openOwn = (payload) =>
  withKey(async () => (payload.includes('?iv=') ? nosskey().nip04Decrypt(currentPubkey(), payload) : nosskey().nip44Decrypt(currentPubkey(), payload)));

// 自分だけが開ける形に暗号化する
export const sealOwn = (text) => withKey(async () => nosskey().nip44Encrypt(currentPubkey(), text));

// 書き込みの前に、鍵を使える状態にしておく。ボタンを押した処理の中で、同じ場で呼ぶ（Safari は、操作の外で
// WebAuthn を開けないことがあるため）。鍵は SDK で60秒キャッシュされるので、あとの署名では Face ID を求めない。
export function unlockForWrite() {
  // 拡張機能か署名アプリで入っているときは、署名のたびに、そちらが確かめる（signer.js）
  if (otherPubkey()) return Promise.resolve('');
  const keyInfo = nosskey().getCurrentKeyInfo();
  if (!keyInfo) return Promise.reject(new Error('No current NostrKeyInfo set'));
  // 進んでいる確認があれば、その終わりを待つ（Safari は、2つ目の確認で1つ目を取り消してしまう）
  return withKey(() => nosskey().nip44Encrypt(keyInfo.pubkey, 'unlock'));
}
