import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZAP_REQUEST_KIND, ZapError, buildZapRequestTemplate, parseSats, satsToMsat, isPaymentUncertain, sendZap } from '../../app/zap.js';
import { LnurlError } from '../../app/lnurl.js';
import { isValidEvent } from '../../app/events.js';
import { publicKeyOf, signWithSecret } from '../../app/local-sign.js';

const SENDER_SECRET = '0'.repeat(62) + '11';
const SENDER_PUB = publicKeyOf(SENDER_SECRET);
const RECIPIENT_PUB = publicKeyOf('0'.repeat(62) + '12');
const NOSTR_PUB = publicKeyOf('0'.repeat(62) + '13');
const RELAY = 'wss://relay.example.com/';
const PR = 'lnbc210n1pjzap0000000000000000000000000000000000000000000000000';

// 受け取る人の条件（送る前に読んでおく。fetchPayParams の結果の形）
const PARAMS = {
  tag: 'payRequest',
  callback: 'https://pay.example.com/cb',
  minSendable: 1000,
  maxSendable: 10_000_000,
  metadata: '[]',
  commentAllowed: 0,
  allowsNostr: true,
  nostrPubkey: NOSTR_PUB,
};

// 請求書の窓口（callback）を真似る。依頼の問い合わせは、ここに届く
function callbackFetch() {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith('https://pay.example.com/cb')) {
      return { ok: true, status: 200, json: async () => ({ pr: PR }) };
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, calls };
}

test('金額：sats を msat にする。0 や小数は bad-amount', () => {
  assert.equal(satsToMsat(21), 21_000);
  assert.throws(() => satsToMsat(0), (e) => e instanceof ZapError && e.code === 'bad-amount');
  assert.throws(() => satsToMsat(1.5), (e) => e.code === 'bad-amount');
});

test('金額の欄：1 以上の整数だけを受ける（全角の数字も）。空・0・小数・負の数・長すぎる数は null', () => {
  assert.equal(parseSats('21'), 21);
  assert.equal(parseSats(' ２１ '), 21);
  assert.equal(parseSats('999999999999'), 999_999_999_999);
  for (const text of ['', '0', '00', '1.5', '-1', '1e3', '12a', '1234567890123', null]) {
    assert.equal(parseSats(text), null, String(text));
  }
});

test('依頼の下書き：p・amount・relays のタグ。内容は空（ひとことは付けない）', () => {
  const template = buildZapRequestTemplate({
    senderPubkey: SENDER_PUB,
    recipientPubkey: RECIPIENT_PUB,
    amountMsat: 21_000,
    relays: ['wss://relay.example.com', 'ws://bad.example.com', 'wss://relay.example.com'],
    createdAt: 1_800_000_000,
  });
  assert.equal(template.kind, ZAP_REQUEST_KIND);
  assert.equal(template.kind, 9734);
  assert.equal(template.pubkey, SENDER_PUB);
  assert.equal(template.created_at, 1_800_000_000);
  assert.deepEqual(template.tags, [
    ['p', RECIPIENT_PUB],
    ['amount', '21000'],
    ['relays', RELAY],
  ]);
  assert.equal(template.content, '');
});

test('依頼の下書き：相手の鍵の形が違う、またはリレーが無い（wss:// が無い）ときは作らない', () => {
  const base = { senderPubkey: SENDER_PUB, recipientPubkey: RECIPIENT_PUB, amountMsat: 1000, createdAt: 1 };
  assert.throws(
    () => buildZapRequestTemplate({ ...base, recipientPubkey: 'not-a-key', relays: [RELAY] }),
    (e) => e instanceof ZapError && e.code === 'bad-pubkey',
  );
  assert.throws(
    () => buildZapRequestTemplate({ ...base, relays: ['ws://only.example.com'] }),
    (e) => e instanceof ZapError && e.code === 'no-relay',
  );
});

test('送る：依頼に署名して、窓口に渡し、受け取った請求書を支払う', async () => {
  const { fetchImpl, calls } = callbackFetch();
  const paid = [];
  const result = await sendZap({
    params: PARAMS,
    recipientPubkey: RECIPIENT_PUB,
    senderPubkey: SENDER_PUB,
    sats: 21,
    relays: [RELAY],
    signEvent: async (template) => signWithSecret(template, SENDER_SECRET),
    pay: async (pr) => {
      paid.push(pr);
      return { preimage: 'cd'.repeat(32) };
    },
    fetchImpl,
    now: 1_800_000_000,
  });
  assert.deepEqual(paid, [PR]);
  assert.deepEqual(
    { amountMsat: result.amountMsat, invoice: result.invoice, paid: result.paid, preimage: result.preimage },
    { amountMsat: 21_000, invoice: PR, paid: true, preimage: 'cd'.repeat(32) },
  );
  assert.match(result.zapRequestId, /^[0-9a-f]{64}$/);
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('amount'), '21000');
  const sent = JSON.parse(url.searchParams.get('nostr'));
  assert.equal(sent.id, result.zapRequestId);
  assert.equal(isValidEvent(sent), true);
  assert.equal(sent.kind, 9734);
  assert.equal(sent.content, '');
  assert.equal(sent.created_at, 1_800_000_000);
});

test('送る：相手が Zap の記録を受けないときは、依頼に署名せず、窓口にも依頼を渡さない', async () => {
  const { fetchImpl, calls } = callbackFetch();
  let signed = false;
  const result = await sendZap({
    params: { ...PARAMS, allowsNostr: false, nostrPubkey: undefined },
    recipientPubkey: RECIPIENT_PUB,
    senderPubkey: SENDER_PUB,
    sats: 21,
    relays: [RELAY],
    signEvent: async () => {
      signed = true;
      throw new Error('should not sign');
    },
    pay: async () => ({ preimage: 'ee'.repeat(32) }),
    fetchImpl,
  });
  assert.equal(signed, false);
  assert.equal(result.zapRequestId, null);
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('nostr'), null);
  assert.equal(url.searchParams.get('amount'), '21000');
});

test('外のウォレットで払うとき（pay がない）は、払わずに請求書を返す', async () => {
  const { fetchImpl } = callbackFetch();
  const result = await sendZap({
    params: { ...PARAMS, allowsNostr: false },
    recipientPubkey: RECIPIENT_PUB,
    senderPubkey: SENDER_PUB,
    sats: 21,
    relays: [RELAY],
    signEvent: async (template) => signWithSecret(template, SENDER_SECRET),
    pay: null,
    fetchImpl,
  });
  assert.deepEqual(result, { amountMsat: 21_000, invoice: PR, paid: false, preimage: null, zapRequestId: null });
});

test('送る：金額が範囲の外なら、署名も支払いも窓口への問い合わせもしない', async () => {
  const { fetchImpl, calls } = callbackFetch();
  let signed = false;
  let paid = false;
  await assert.rejects(
    sendZap({
      params: { ...PARAMS, maxSendable: 5000 },
      recipientPubkey: RECIPIENT_PUB,
      senderPubkey: SENDER_PUB,
      sats: 21,
      relays: [RELAY],
      signEvent: async (template) => {
        signed = true;
        return signWithSecret(template, SENDER_SECRET);
      },
      pay: async () => {
        paid = true;
        return { preimage: 'ff'.repeat(32) };
      },
      fetchImpl,
    }),
    (e) => e instanceof LnurlError && e.code === 'amount-range',
  );
  assert.equal(signed, false);
  assert.equal(paid, false);
  assert.equal(calls.length, 0);
});

test('送る：署名された依頼が 9734 の正しい形でなければ、窓口へ送らない', async () => {
  const { fetchImpl, calls } = callbackFetch();
  await assert.rejects(
    sendZap({
      params: PARAMS,
      recipientPubkey: RECIPIENT_PUB,
      senderPubkey: SENDER_PUB,
      sats: 21,
      relays: [RELAY],
      signEvent: async (template) => ({ ...signWithSecret(template, SENDER_SECRET), kind: 1 }),
      fetchImpl,
    }),
    (e) => e instanceof ZapError && e.code === 'bad-zap-request',
  );
  assert.equal(calls.length, 0);
});

test('送る：支払いが失敗したら、その失敗をそのまま返す', async () => {
  const { fetchImpl } = callbackFetch();
  await assert.rejects(
    sendZap({
      params: PARAMS,
      recipientPubkey: RECIPIENT_PUB,
      senderPubkey: SENDER_PUB,
      sats: 21,
      relays: [RELAY],
      signEvent: async (template) => signWithSecret(template, SENDER_SECRET),
      pay: async () => {
        throw new Error('wallet-down');
      },
      fetchImpl,
    }),
    /wallet-down/,
  );
});

test('送る：請求書の金額が、入れた金額と違うとき・書いていないときは、ウォレットに渡さない', async () => {
  for (const pr of ['lnbc10m1pjzap0000', 'lnbc220n1pjzap0000', 'lnbc1pjzap0000']) {
    const paid = [];
    const fetchImpl = async (url) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).includes('/.well-known/') ? { tag: 'payRequest', callback: 'https://pay.example.com/cb', minSendable: 1000, maxSendable: 100_000_000, metadata: '[]' } : { pr }),
    });
    await assert.rejects(
      sendZap({
        params: { ...PARAMS, allowsNostr: false, nostrPubkey: undefined },
        recipientPubkey: RECIPIENT_PUB,
        senderPubkey: SENDER_PUB,
        sats: 21,
        relays: [RELAY],
        signEvent: async () => assert.fail('署名は要らない'),
        pay: async (invoice) => paid.push(invoice),
        fetchImpl,
      }),
      (e) => e.code === 'invoice-amount',
    );
    assert.deepEqual(paid, [], pr);
  }
});

test('払えたか分からない失敗だけを見分ける（二重に払わないため）', () => {
  for (const code of ['timeout', 'bad-response', 'webln-no-preimage']) assert.equal(isPaymentUncertain({ code }), true, code);
  for (const code of ['wallet-error', 'relay-unreachable', 'invoice-amount', 'network']) assert.equal(isPaymentUncertain({ code }), false, code);
  assert.equal(isPaymentUncertain(new Error('x')), false);
});
