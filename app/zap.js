// ZAP（NIP-57）の依頼と、支払いの流れ（flow.zap）。署名と支払いは呼び出し側から渡す（鍵・保存・画面は、ここでは扱わない）。
// 依頼（kind 9734）は公開のリレーに送らない。署名して、受け取る人の窓口（LNURL-pay）に渡すだけ。
// 金額は、利用者が入れた sats だけ。プリセットやデフォルトの金額は置かない（オーナーの依頼、2026-12-21）。
// ひとこと（content）は付けない（公開の記録に入るため。オーナーの決定、2026-12-21）。
import { isValidEvent } from './events.js';
import { normalizeRelayUrl } from './relay.js';
import { checkAmount, requestInvoice } from './lnurl.js';

export const ZAP_REQUEST_KIND = 9734;

const HEX64 = /^[0-9a-f]{64}$/;
const SATS = /^[0-9]{1,12}$/;

export class ZapError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ZapError';
    this.code = code;
  }
}

// 入力の欄の文字を sats にする。全角の数字も受ける。1 以上の整数でなければ null
export function parseSats(text) {
  const ascii = String(text ?? '')
    .trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
  if (!SATS.test(ascii)) return null;
  const sats = Number(ascii);
  return sats > 0 ? sats : null;
}

export function satsToMsat(sats) {
  if (!Number.isSafeInteger(sats) || sats <= 0) throw new ZapError('bad-amount');
  return sats * 1000;
}

// 依頼の下書き（未署名）。タグは NIP-57 のとおり、p・amount・relays。content は空
export function buildZapRequestTemplate({ senderPubkey, recipientPubkey, amountMsat, relays, createdAt = Math.floor(Date.now() / 1000) }) {
  if (!HEX64.test(senderPubkey) || !HEX64.test(recipientPubkey)) throw new ZapError('bad-pubkey');
  const urls = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))];
  if (urls.length === 0) throw new ZapError('no-relay');
  return {
    kind: ZAP_REQUEST_KIND,
    created_at: createdAt,
    pubkey: senderPubkey,
    tags: [
      ['p', recipientPubkey],
      ['amount', String(amountMsat)],
      ['relays', ...urls],
    ],
    content: '',
  };
}

// 送る：金額の範囲を確かめ、依頼に署名し、請求書を受け取り、pay で支払う。
// params は、受け取る人の条件（fetchPayParams の結果）。送る直前に読むと、署名（Face ID）が押した操作の中で始まらないので、呼び出し側が先に読む。
// signEvent(template) は署名済みのイベントを返す。pay(請求書) は { preimage } を返す。pay が無いときは払わず、請求書を返す（外のウォレットで払う）。
export async function sendZap({
  params,
  recipientPubkey,
  senderPubkey,
  sats,
  relays,
  signEvent,
  pay,
  fetchImpl = globalThis.fetch,
  now = Math.floor(Date.now() / 1000),
}) {
  const amountMsat = satsToMsat(sats);
  checkAmount(amountMsat, params);

  let zapRequest = null;
  if (params.allowsNostr) {
    const template = buildZapRequestTemplate({ senderPubkey, recipientPubkey, amountMsat, relays, createdAt: now });
    zapRequest = await signEvent(template);
    if (!isValidEvent(zapRequest) || zapRequest.kind !== ZAP_REQUEST_KIND) throw new ZapError('bad-zap-request');
  }

  const { pr } = await requestInvoice({ params, amountMsat, zapRequest, fetchImpl });
  const zapRequestId = zapRequest?.id ?? null;
  if (!pay) return { amountMsat, invoice: pr, paid: false, preimage: null, zapRequestId };
  const payment = await pay(pr);
  return { amountMsat, invoice: pr, paid: true, preimage: payment?.preimage ?? null, zapRequestId };
}

// 払えたかどうか分からない失敗か（返事がない・返事を読めない）。このときは、二重に払わないよう、同じ画面からもう一度送らせない
const UNCERTAIN = new Set(['timeout', 'bad-response', 'webln-no-preimage']);
export const isPaymentUncertain = (error) => UNCERTAIN.has(error?.code);

// 失敗の理由を、画面に出す文にする。事実と、次にできること。秘密や内部の詳しい値は出さない（foundation.voice）
const FAILURE_TEXT = Object.freeze({
  'confirm-cancelled': 'Face IDで確認できなかったので、送っていません。もう一度お試しください。',
  'bad-amount': '金額は1以上の整数で入れてください。',
  'amount-range': 'この人が受け取れる金額の外です。範囲の中の金額を入れてください。',
  'bad-range': 'この人の金額の範囲を読めませんでした。少し待ってから、もう一度お試しください。',
  'bad-address': 'この人のライトニングアドレスの形が正しくありません。',
  'not-pay-endpoint': 'この人は、ZAP を受け取れる設定になっていません。',
  network: 'この人の受け取り先に届きませんでした。通信を確かめて、もう一度お試しください。',
  http: 'この人の受け取り先が応答しませんでした。少し待ってから、もう一度お試しください。',
  service: 'この人の受け取り先が、支払いを断りました。',
  'bad-json': 'この人の受け取り先の返事を読めませんでした。少し待ってから、もう一度お試しください。',
  'bad-callback': 'この人の受け取り先の返事が正しくありません。',
  'bad-invoice': '請求書を受け取れませんでした。もう一度お試しください。',
  'invoice-amount': '請求書の金額が、入れた金額と違います。払っていません。',
  'invalid-invoice': '請求書を受け取れませんでした。もう一度お試しください。',
  'bad-zap-request': 'ZAP の依頼を作れませんでした。もう一度お試しください。',
  'no-relay': '送り先が分かりませんでした。もう一度お試しください。',
  'bad-pubkey': 'この人の情報を読めませんでした。',
  'invalid-uri': 'ウォレットの接続情報の形が違います。コピーし直して、貼ってください。',
  'relay-unreachable': 'ウォレットに届きませんでした。通信を確かめて、もう一度お試しください。',
  'save-failed': 'ウォレットの接続情報を、この端末に保存できませんでした。',
  rejected: 'ウォレットが、支払いの依頼を受け付けませんでした。',
  timeout: 'ウォレットから返事がありませんでした。払えたかどうかは、ウォレットで確かめてください。',
  'wallet-error': 'ウォレットが支払いを断りました。残高とウォレットの設定を確かめてください。',
  'bad-response': 'ウォレットの返事を確かめられませんでした。払えたかどうかは、ウォレットで確かめてください。',
});

const DEFAULT_FAILURE = 'ZAP を送れませんでした。もう一度お試しください。';

export function zapFailureText(error) {
  // WebAuthn の確認を取り消した（Face ID を閉じた・拒否した）ときは、送っていないことを伝える
  if (error?.name === 'NotAllowedError') return FAILURE_TEXT['confirm-cancelled'];
  // 拡張機能か署名アプリが署名しなかった（signer.js）
  if (error?.name === 'SignerError') return error.message;
  const code = typeof error?.code === 'string' ? error.code : '';
  return Object.hasOwn(FAILURE_TEXT, code) ? FAILURE_TEXT[code] : DEFAULT_FAILURE;
}
