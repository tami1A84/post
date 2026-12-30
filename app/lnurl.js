// LNURL-pay（LUD-06・LUD-16・NIP-57）。ライトニングアドレスから金額の範囲を読み、請求書（bolt11）を受け取る。
// 通信は、渡された fetch で行う（テストでは置き換える）。鍵は扱わない。
const HEX64 = /^[0-9a-f]{64}$/;
const LUD16 = /^([a-z0-9._-]{1,64})@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;
const BOLT11 = /^ln[a-z0-9]+$/i;
const TIMEOUT_MS = 15_000;

export class LnurlError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'LnurlError';
    this.code = code;
    this.detail = detail;
  }
}

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;

// 請求書（BOLT 11）に書かれた金額を msat で読む。金額がない、または形が違えば null。
// 頭は「ln」＋通貨＋金額＋単位で、最後の「1」までが頭（後ろのデータに「1」は出ない）
const INVOICE_HEAD = /^ln(?:bcrt|bc|tbs|tb|sb)([1-9][0-9]{0,17})([munp]?)$/;
const INVOICE_DATA = /^[02-9ac-hj-np-z]+$/;
const TENTHS_PER_UNIT = { '': 1_000_000_000_000n, m: 1_000_000_000n, u: 1_000_000n, n: 1_000n, p: 1n }; // 0.1 msat を1とした、単位ごとの大きさ

export function invoiceAmountMsat(pr) {
  if (typeof pr !== 'string' || (pr !== pr.toLowerCase() && pr !== pr.toUpperCase())) return null;
  const text = pr.toLowerCase();
  const split = text.lastIndexOf('1');
  const head = INVOICE_HEAD.exec(text.slice(0, Math.max(split, 0)));
  if (!head || !INVOICE_DATA.test(text.slice(split + 1))) return null;
  const tenths = BigInt(head[1]) * TENTHS_PER_UNIT[head[2]];
  if (tenths % 10n !== 0n) return null; // msat より細かい金額は、BOLT 11 でも無効
  const msat = tenths / 10n;
  return msat <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(msat) : null;
}

// name@domain を https の LNURL-pay の URL にする。形が違えば null
export function lnurlPayUrl(lud16) {
  const match = LUD16.exec(typeof lud16 === 'string' ? lud16.trim() : '');
  if (!match) return null;
  return `https://${match[2].toLowerCase()}/.well-known/lnurlp/${match[1].toLowerCase()}`;
}

async function getJson(url, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: controller.signal });
  } catch {
    throw new LnurlError('network');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // 本文が JSON でないときは、下の状態で判断する
  }
  if (data && typeof data === 'object' && data.status === 'ERROR') {
    throw new LnurlError('service', typeof data.reason === 'string' ? data.reason.slice(0, 200) : 'unknown');
  }
  if (!response.ok) throw new LnurlError('http', String(response.status));
  if (!data || typeof data !== 'object') throw new LnurlError('bad-json');
  return data;
}

// 支払いの条件（金額の範囲、Zap に使えるか）を読む
export async function fetchPayParams(lud16, { fetchImpl = globalThis.fetch } = {}) {
  const url = lnurlPayUrl(lud16);
  if (!url) throw new LnurlError('bad-address');
  const data = await getJson(url, fetchImpl);
  if (data.tag !== 'payRequest') throw new LnurlError('not-pay-endpoint');
  let callback = null;
  try {
    const parsed = new URL(data.callback);
    if (parsed.protocol === 'https:') callback = parsed.href;
  } catch {
    callback = null;
  }
  if (!callback) throw new LnurlError('bad-callback');
  const { minSendable, maxSendable } = data;
  if (!isPositiveInt(minSendable) || !isPositiveInt(maxSendable) || minSendable > maxSendable) {
    throw new LnurlError('bad-range');
  }
  const allowsNostr = data.allowsNostr === true && HEX64.test(data.nostrPubkey ?? '');
  const commentAllowed = isPositiveInt(data.commentAllowed) ? data.commentAllowed : 0;
  return {
    callback,
    minSendable,
    maxSendable,
    commentAllowed,
    allowsNostr,
    nostrPubkey: allowsNostr ? data.nostrPubkey : null,
  };
}

export function checkAmount(amountMsat, params) {
  if (!isPositiveInt(amountMsat) || amountMsat < params.minSendable || amountMsat > params.maxSendable) {
    throw new LnurlError('amount-range', `${params.minSendable}-${params.maxSendable}`);
  }
}

// 請求書を受け取り、金額が頼んだものと同じかを確かめる。zapRequest（署名済みの kind 9734）があれば nostr の値として渡す
export async function requestInvoice({ params, amountMsat, zapRequest = null, comment = '', fetchImpl = globalThis.fetch }) {
  checkAmount(amountMsat, params);
  const url = new URL(params.callback);
  url.searchParams.set('amount', String(amountMsat));
  if (zapRequest) url.searchParams.set('nostr', JSON.stringify(zapRequest));
  if (comment) url.searchParams.set('comment', comment);
  const data = await getJson(url.href, fetchImpl);
  if (typeof data.pr !== 'string' || !BOLT11.test(data.pr)) throw new LnurlError('bad-invoice');
  // 頼んだ金額ちょうどの請求書だけを使う（金額のない請求書も使わない）
  if (invoiceAmountMsat(data.pr) !== amountMsat) throw new LnurlError('invoice-amount');
  return { pr: data.pr };
}
