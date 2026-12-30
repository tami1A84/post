import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LnurlError, checkAmount, fetchPayParams, lnurlPayUrl, requestInvoice, invoiceAmountMsat } from '../../app/lnurl.js';

const PR21 = 'lnbc210n1pjzap0000'; // 21 sats

const NOSTR_PUB = 'a'.repeat(64);
const params = {
  tag: 'payRequest',
  callback: 'https://pay.example.com/cb/alice',
  minSendable: 1000,
  maxSendable: 100_000_000,
  commentAllowed: 120,
  allowsNostr: true,
  nostrPubkey: NOSTR_PUB,
};

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const route = routes.find((r) => String(url).startsWith(r.prefix));
    if (!route) throw new Error(`unexpected url ${url}`);
    return { ok: route.status === undefined || (route.status >= 200 && route.status < 300), status: route.status ?? 200, json: async () => route.json };
  };
  return { fetchImpl, calls };
}

test('ライトニングアドレス → LNURL-pay の URL（小文字にし、形が違えば null）', () => {
  assert.equal(lnurlPayUrl('Alice@Example.com'), 'https://example.com/.well-known/lnurlp/alice');
  assert.equal(lnurlPayUrl('no-at-sign'), null);
  assert.equal(lnurlPayUrl('bad name@example.com'), null);
  assert.equal(lnurlPayUrl(undefined), null);
});

test('支払いの条件：金額の範囲、https の callback、Zap に使えるかを読む', async () => {
  const { fetchImpl } = mockFetch([{ prefix: 'https://example.com/.well-known/lnurlp/alice', json: params }]);
  const result = await fetchPayParams('alice@example.com', { fetchImpl });
  assert.deepEqual(result, {
    callback: 'https://pay.example.com/cb/alice',
    minSendable: 1000,
    maxSendable: 100_000_000,
    commentAllowed: 120,
    allowsNostr: true,
    nostrPubkey: NOSTR_PUB,
  });
});

test('支払いの条件：allowsNostr が無ければ、Zap の記録は付けられない（nostrPubkey は null）', async () => {
  const { fetchImpl } = mockFetch([{ prefix: 'https://example.com/', json: { ...params, allowsNostr: false } }]);
  const result = await fetchPayParams('alice@example.com', { fetchImpl });
  assert.equal(result.allowsNostr, false);
  assert.equal(result.nostrPubkey, null);
});

test('支払いの条件：callback が https でなければ bad-callback', async () => {
  const { fetchImpl } = mockFetch([{ prefix: 'https://example.com/', json: { ...params, callback: 'http://pay.example.com/cb' } }]);
  await assert.rejects(fetchPayParams('alice@example.com', { fetchImpl }), (e) => e instanceof LnurlError && e.code === 'bad-callback');
});

test('支払いの条件：サービスがエラーを返したら、その理由を service で返す', async () => {
  const { fetchImpl } = mockFetch([{ prefix: 'https://example.com/', status: 400, json: { status: 'ERROR', reason: 'unknown user' } }]);
  await assert.rejects(fetchPayParams('alice@example.com', { fetchImpl }), (e) => e.code === 'service' && e.detail === 'unknown user');
});

test('請求書：金額と、署名済みの Zap の依頼を nostr の値として送り、pr を返す', async () => {
  const zapRequest = { kind: 9734, id: 'b'.repeat(64), pubkey: 'c'.repeat(64), tags: [['p', 'd'.repeat(64)]], content: 'thanks', created_at: 1, sig: 'e'.repeat(128) };
  const { fetchImpl, calls } = mockFetch([{ prefix: 'https://pay.example.com/cb/alice', json: { pr: PR21 } }]);
  const result = await requestInvoice({ params: { ...params, minSendable: 1000, maxSendable: 10_000_000 }, amountMsat: 21_000, zapRequest, comment: '', fetchImpl });
  assert.equal(result.pr, PR21);
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('amount'), '21000');
  assert.deepEqual(JSON.parse(url.searchParams.get('nostr')), zapRequest);
});

test('請求書：金額が範囲の外なら、通信の前に amount-range で止まる', async () => {
  const { fetchImpl, calls } = mockFetch([]);
  await assert.rejects(
    requestInvoice({ params: { ...params, minSendable: 5000, maxSendable: 6000 }, amountMsat: 7000, fetchImpl }),
    (e) => e instanceof LnurlError && e.code === 'amount-range',
  );
  assert.equal(calls.length, 0);
});

test('請求書：金額を msat で読む（単位ごと、大文字、金額なし、形の違うもの）', () => {
  const data = 'pjzap0000';
  for (const [head, msat] of [['lnbc210n', 21_000], ['lnbc1m', 100_000_000], ['lnbc2500u', 250_000_000], ['lnbc10p', 1], ['lnbc1', 100_000_000_000], ['lntb20m', 2_000_000_000], ['lnbcrt5u', 500_000]]) {
    assert.equal(invoiceAmountMsat(`${head}1${data}`), msat, head);
    assert.equal(invoiceAmountMsat(`${head}1${data}`.toUpperCase()), msat, head);
  }
  for (const pr of ['lnbc1pjzap0000', 'lnbc1p1pjzap0000', 'lnbc0n1pjzap0000', 'lnbc021n1pjzap0000', 'lnbc21x1pjzap0000', 'LNbc210n1pjzap0000', 'lnbc', 'lnbc210n1bio', 'lnurl1pjzap0000', '', null]) {
    assert.equal(invoiceAmountMsat(pr), null, String(pr));
  }
});

test('請求書：金額が頼んだものと違う、または金額がない請求書は使わない', async () => {
  for (const pr of ['lnbc10m1pjzap0000', 'lnbc211n1pjzap0000', 'lnbc200n1pjzap0000', 'lnbc1pjzap0000']) {
    const { fetchImpl } = mockFetch([{ prefix: 'https://pay.example.com/', json: { pr } }]);
    await assert.rejects(requestInvoice({ params, amountMsat: 21_000, fetchImpl }), (e) => e instanceof LnurlError && e.code === 'invoice-amount', pr);
  }
});

test('請求書：pr が請求書の形でなければ bad-invoice', async () => {
  const { fetchImpl } = mockFetch([{ prefix: 'https://pay.example.com/', json: { pr: 'hello' } }]);
  await assert.rejects(requestInvoice({ params, amountMsat: 21_000, fetchImpl }), (e) => e.code === 'bad-invoice');
});

test('金額の確認：範囲の中だけ通す', () => {
  assert.doesNotThrow(() => checkAmount(1000, params));
  assert.throws(() => checkAmount(999, params), (e) => e.code === 'amount-range');
  assert.throws(() => checkAmount(1.5, params), (e) => e.code === 'amount-range');
});
