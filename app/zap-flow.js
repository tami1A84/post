// ZAP の流れ（flow.zap）。読む画面の ₿ から、金額を入れて送る。
// 送るたびに Face ID を求める（鍵のキャッシュを空にしてから、送るボタンの中で確かめる）。
// 払い方は、ウォレット（NWC）がつながっていれば、アプリの中で払う。つながっていなければ、請求書をコピーして、ほかのウォレットで払う。
// ウォレットの接続は、鍵とセキュリティの「ZAP のウォレット」で行う（ZAP のシートには出さない。オーナーの指示、2026-12-21）。
// 金額と接続文字列の入力は、画面を組み直しても残すために、ここに置く（接続文字列は秘密なので、store には入れない）。
// 払いが済んだ ZAP は、この端末に残す（読む画面の「送った」の行に出す）。請求書だけのものは残さない。
import { getState, update } from './store.js';
import { profileOf } from './model.js';
import * as passkey from './passkey.js';
import { relaysFor } from './relay-list.js';
import { checkAmount, fetchPayParams, lnurlPayUrl } from './lnurl.js';
import { parseSats, satsToMsat, sendZap, zapFailureText } from './zap.js';
import { checkWalletConnection, parseNwcUri, payInvoiceWithNwc } from './nwc.js';
import { forgetNwcUri, loadNwcUri, nwcStatus, saveNwcUri } from './nwc-store.js';
import { recordZap } from './actions.js';

let amountText = ''; // 金額の欄（数字だけ）
let uriDraft = ''; // ウォレットの接続文字列の入力（保存したら捨てる）
let quote = null; // { params, relays, recipientPubkey }：受け取る人の条件と、依頼を届ける先（開くときに読む）
let loadToken = 0; // 開き直したら、前の読み込みの結果は捨てる

// ZAP できる相手（投稿の人の、ライトニングアドレスがあるとき）。無ければ null（ボタンは薄く、押せない）
export function zapTargetOf(state, noteId) {
  const note = state.notes.get(noteId);
  if (!note) return null;
  const { lud16 } = profileOf(state, note.pubkey);
  if (!lnurlPayUrl(lud16)) return null;
  return { pubkey: note.pubkey, lud16 };
}

function setZap(patch) {
  const s = getState();
  update({ ui: { ...s.ui, zap: { ...s.ui.zap, ...patch } } });
}

function setWallet(patch) {
  const s = getState();
  update({ ui: { ...s.ui, wallet: { ...s.ui.wallet, ...patch } } });
}

// シートを開く前に呼ぶ。金額を空にし、受け取る人の条件（金額の範囲と、届ける先）を読み始める
export function prepareZap(noteId) {
  const token = ++loadToken;
  amountText = '';
  quote = null;
  const s = getState();
  const target = zapTargetOf(s, noteId);
  update({
    ui: {
      ...s.ui,
      zap: target
        ? { noteId, status: 'loading', notice: '', invoice: null }
        : { noteId, status: 'failed', notice: 'この人は、ZAP を受け取れる設定になっていません。', invoice: null },
    },
  });
  if (target) void loadQuote(target, token);
}

async function loadQuote(target, token) {
  try {
    const params = await fetchPayParams(target.lud16);
    const route = await relaysFor(target.pubkey);
    if (token !== loadToken) return;
    quote = { params, relays: route.read, recipientPubkey: target.pubkey };
    setZap({ status: 'ready' });
  } catch (error) {
    if (token !== loadToken) return;
    setZap({ status: 'failed', notice: zapFailureText(error) });
  }
}

// 金額の欄の入力。数字だけを残す（全角も受ける）。戻り値は、欄に出す文字と、金額の状態（範囲の外・空なら sats は null）
export function setZapAmount(raw) {
  const digits = String(raw ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, '');
  amountText = digits.slice(0, 12);
  return { text: amountText, ...amountStateOf(getState()) };
}

// ウォレットの接続文字列の入力（欄の入力のたびに呼ぶ。画面は組み直さない）
export function setZapUri(raw) {
  uriDraft = String(raw ?? '');
}

// 接続文字列の入力の途中の値。画面を組み直したときに、欄へ戻すためだけに使う（表示や保存には使わない）
export function zapUriDraftText() {
  return uriDraft;
}

// ウォレットのシートを開く前に呼ぶ。接続の入力と通知を空にする（前に開いたときの続きを出さない）
export function prepareWallet() {
  uriDraft = '';
  const s = getState();
  update({ ui: { ...s.ui, wallet: { connecting: false, notice: '' } } });
}

// ウォレットに get_info で確かめてから、この端末に保存する（確かめられなければ保存しない）
export async function connectWallet() {
  const me = getState().me?.pubkey ?? null;
  const uri = uriDraft.trim();
  if (!me) return;
  if (!parseNwcUri(uri)) {
    setWallet({ notice: zapFailureText({ code: 'invalid-uri' }) });
    return;
  }
  setWallet({ connecting: true, notice: 'ウォレットに確かめています…' });
  try {
    await checkWalletConnection({ uri });
    saveNwcUri(me, uri);
    uriDraft = '';
    setWallet({ connecting: false, notice: 'ウォレットとつながりました。' });
  } catch (error) {
    setWallet({ connecting: false, notice: zapFailureText(error) });
  }
}

// この端末から、ウォレットの接続を外す（ZAP のウォレットのシート）
export function disconnectWallet() {
  const me = getState().me?.pubkey ?? null;
  if (!me) return;
  forgetNwcUri(me);
  setWallet({ connecting: false, notice: 'ウォレットの接続を外しました' });
}

// 送る。ボタンを押した処理の中で、同じ場で呼ぶ（Safari は、操作の外で WebAuthn を開けないため）。
// 鍵のキャッシュを空にし、確認（Face ID）を開き、依頼に署名する。請求書を受け取ってから、つながっているウォレットで払う。
export function sendZapNow() {
  const s = getState();
  const me = s.me?.pubkey ?? null;
  const zap = s.ui.zap;
  const sats = parseSats(amountText);
  if (!me || !quote || !zap || zap.status !== 'ready' || sats === null) return;
  try {
    checkAmount(satsToMsat(sats), quote.params);
  } catch (error) {
    setZap({ notice: zapFailureText(error) });
    return;
  }
  const noteId = zap.noteId;
  const uri = loadNwcUri(me);
  passkey.clearKeyCache();
  passkey.unlockForWrite().catch(() => {});
  setZap({ status: 'busy', notice: '' });
  const { params, relays, recipientPubkey } = quote;
  sendZap({
    params,
    recipientPubkey,
    senderPubkey: me,
    sats,
    relays,
    signEvent: (template) => passkey.signWithCurrentKey(template),
    pay: uri ? (invoice) => payInvoiceWithNwc({ uri, invoice }) : undefined,
  }).then(
    (result) => {
      if (result.paid) {
        recordZap(noteId, sats);
        setZap({ status: 'paid', notice: 'ZAP を送りました。' });
      } else {
        setZap({ status: 'invoice', invoice: result.invoice, notice: '請求書をコピーして、ウォレットで払ってください。' });
      }
    },
    (error) => {
      // 払えたかどうか分からない（時間切れ・返事の形が違う）ときは、もう一度送れないようにする（二重に払わないため。ウォレットで確かめてから、閉じて開き直す）。
      // ほかの失敗は払っていないので、同じ金額でもう一度送れる
      const uncertain = error?.code === 'timeout' || error?.code === 'bad-response';
      setZap({ status: uncertain ? 'failed' : 'ready', notice: zapFailureText(error) });
    },
  );
}

// 請求書をコピーする。結果は、シートの中に出す（画面の知らせは、開いているシートの後ろに出るため）
export async function copyZapInvoice() {
  const invoice = getState().ui.zap?.invoice ?? null;
  if (!invoice) return;
  try {
    await navigator.clipboard.writeText(invoice);
    setZap({ notice: 'コピーしました' });
  } catch {
    setZap({ notice: 'コピーできませんでした。請求書を長押しして選んでください' });
  }
}

// 金額の状態：入力された sats と、受け取る人の範囲に入っているか、送れるか。範囲の外は、その一文を出すために使う。
// ウォレットは読まない（入力のたびに呼ぶため）
function amountStateOf(state) {
  const zap = state.ui.zap ?? null;
  const sats = parseSats(amountText);
  const msat = sats === null ? null : satsToMsat(sats);
  const inRange = Boolean(quote) && msat !== null && msat >= quote.params.minSendable && msat <= quote.params.maxSendable;
  const outOfRange = Boolean(quote) && sats !== null && !inRange;
  return { sats, inRange, outOfRange, canSend: Boolean(zap && zap.status === 'ready' && inRange) };
}

// ZAP のシートの見た目に出す状態（組み直すときに使う）
export function zapViewOf(state) {
  const zap = state.ui.zap ?? null;
  return {
    ...amountStateOf(state),
    text: amountText,
    status: zap?.status ?? 'idle',
    notice: zap?.notice ?? '',
    invoice: zap?.invoice ?? null,
  };
}

// ZAP のウォレットのシートの見た目に出す状態。つながっているかと、ウォレットのリレーのホスト名だけ（秘密は入れない）
export function walletViewOf(state) {
  const me = state.me?.pubkey ?? null;
  const wallet = me ? nwcStatus(me) : { connected: false, host: null };
  const panel = state.ui.wallet ?? null;
  return {
    connected: wallet.connected,
    host: wallet.host,
    connecting: Boolean(panel?.connecting),
    notice: panel?.notice ?? '',
  };
}
