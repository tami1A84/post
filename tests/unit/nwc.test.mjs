import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NIP04,
  NIP44,
  NwcError,
  PAY_RESPONSE_KIND,
  WALLET_INFO_KIND,
  buildGetInfoRequest,
  buildPayInvoiceRequest,
  checkWalletConnection,
  encryptionOf,
  parseNwcUri,
  payInvoiceWithNwc,
  walletEncryption,
} from '../../app/nwc.js';
import { isValidEvent } from '../../app/events.js';
import { nip04Decrypt, nip04Encrypt } from '../../app/nip04.js';
import { nip44Decrypt, nip44Encrypt } from '../../app/nip44.js';
import { publicKeyOf, signWithSecret } from '../../app/local-sign.js';

const WALLET_SECRET = '0'.repeat(62) + '03';
const CLIENT_SECRET = '0'.repeat(62) + '05';
const ATTACKER_SECRET = '0'.repeat(62) + '07';
const WALLET_PUB = publicKeyOf(WALLET_SECRET);
const CLIENT_PUB = publicKeyOf(CLIENT_SECRET);
const RELAY = 'wss://wallet.example.com/';
const INVOICE = 'lnbc10n1pjtestinvoice0000000000000000000000000000000000000000';
const PREIMAGE = 'ab'.repeat(32);

const uriWith = (relays = [RELAY], secret = CLIENT_SECRET) =>
  `nostr+walletconnect://${WALLET_PUB}?${relays.map((r) => `relay=${encodeURIComponent(r)}`).join('&')}&secret=${secret}`;

// 仮のウォレットのリレー。案内（kind 13194）を求められると、あれば返して窓を閉じる。依頼（EVENT）を受けると、ウォレットの返事を作って送る。
// schemes は読める暗号（既定は NIP-04 だけ）。読めない暗号の依頼には返事をしない（本物のウォレットと同じ）。
// info は案内の encryption タグの中身（null なら案内を出さない）。infoSecret で案内の署名の鍵を変えると、なりすましになる。
function fakeWalletRelay({
  mode = 'reply',
  body = { result_type: 'pay_invoice', error: null, result: { preimage: PREIMAGE } },
  signerSecret = WALLET_SECRET,
  schemes = ['nip04'],
  info = null,
  infoSecret = WALLET_SECRET,
  infoSilent = false,
} = {}) {
  const seen = { urls: [], requests: [], filters: [] };
  class FakeSocket {
    constructor(url) {
      seen.urls.push(url);
      this.url = url;
      this.readyState = 0;
      this.sub = null;
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(text) {
      const message = JSON.parse(text);
      if (message[0] === 'REQ') {
        const [, subId, filter] = message;
        seen.filters.push(filter);
        if (filter.kinds?.includes(WALLET_INFO_KIND)) {
          if (info !== null) {
            const event = signWithSecret(
              { kind: WALLET_INFO_KIND, created_at: 1_800_000_000, tags: [['encryption', info]], content: 'pay_invoice' },
              infoSecret,
            );
            this.onmessage({ data: JSON.stringify(['EVENT', subId, event]) });
          }
          if (!infoSilent) this.onmessage({ data: JSON.stringify(['EOSE', subId]) });
        } else {
          this.sub = subId;
        }
        return;
      }
      if (message[0] !== 'EVENT') return;
      const request = message[1];
      seen.requests.push(request);
      if (mode === 'reject') {
        this.onmessage({ data: JSON.stringify(['OK', request.id, false, 'blocked']) });
        return;
      }
      if (mode === 'drop') {
        this.onclose?.();
        return;
      }
      this.onmessage({ data: JSON.stringify(['OK', request.id, true, '']) });
      if (mode === 'silent') return;
      const scheme = request.tags.some((tag) => tag[0] === 'encryption' && tag[1] === NIP44) ? NIP44 : NIP04;
      if (!schemes.includes(scheme)) return;
      (async () => {
        const text = JSON.stringify(body);
        const content =
          scheme === NIP44
            ? await nip44Encrypt(WALLET_SECRET, CLIENT_PUB, text)
            : await nip04Encrypt(WALLET_SECRET, CLIENT_PUB, text);
        const event = signWithSecret(
          { kind: PAY_RESPONSE_KIND, created_at: request.created_at + 1, tags: [['p', CLIENT_PUB], ['e', request.id]], content },
          signerSecret,
        );
        this.onmessage({ data: JSON.stringify(['EVENT', this.sub, event]) });
      })();
    }
    close() {
      this.readyState = 3;
    }
  }
  return { WebSocketImpl: FakeSocket, seen };
}

test('接続文字列：ウォレットの公開鍵、リレー、秘密、クライアントの公開鍵を読む', () => {
  const connection = parseNwcUri(uriWith());
  assert.equal(connection.walletPubkey, WALLET_PUB);
  assert.deepEqual(connection.relays, [RELAY]);
  assert.equal(connection.secret, CLIENT_SECRET);
  assert.equal(connection.clientPubkey, CLIENT_PUB);
});

test('接続文字列：nostrwalletconnect:// も受け、リレーは重なりを外し、ws:// は捨てる', () => {
  const raw = `nostrwalletconnect://${WALLET_PUB}?relay=${encodeURIComponent('wss://a.example.com')}&relay=${encodeURIComponent(RELAY)}&relay=${encodeURIComponent('ws://insecure.example.com')}&relay=${encodeURIComponent('wss://a.example.com')}&secret=${CLIENT_SECRET}`;
  const connection = parseNwcUri(raw);
  assert.deepEqual(connection.relays, ['wss://a.example.com/', RELAY]);
});

test('接続文字列：形が違うものは null（秘密の値は例外に出さない）', () => {
  assert.equal(parseNwcUri('https://example.com/?secret=' + CLIENT_SECRET), null);
  assert.equal(parseNwcUri(`nostr+walletconnect://xyz?relay=${encodeURIComponent(RELAY)}&secret=${CLIENT_SECRET}`), null);
  assert.equal(parseNwcUri(`nostr+walletconnect://${WALLET_PUB}?relay=${encodeURIComponent(RELAY)}&secret=1234`), null);
  assert.equal(parseNwcUri(`nostr+walletconnect://${WALLET_PUB}?relay=${encodeURIComponent('ws://only.example.com')}&secret=${CLIENT_SECRET}`), null);
  assert.equal(parseNwcUri(`nostr+walletconnect://${WALLET_PUB}?secret=${CLIENT_SECRET}`), null);
  assert.equal(parseNwcUri(null), null);
});

test('支払いの依頼：kind 23194、ウォレットへの p タグ、署名が正しく、内容は NIP-04 で invoice を含む', async () => {
  const request = await buildPayInvoiceRequest({ secret: CLIENT_SECRET, walletPubkey: WALLET_PUB, invoice: INVOICE, createdAt: 1_800_000_000 });
  assert.equal(request.kind, 23194);
  assert.equal(request.pubkey, CLIENT_PUB);
  assert.deepEqual(request.tags, [['p', WALLET_PUB]]);
  assert.equal(isValidEvent(request), true);
  const body = JSON.parse(await nip04Decrypt(WALLET_SECRET, CLIENT_PUB, request.content));
  assert.deepEqual(body, { method: 'pay_invoice', params: { invoice: INVOICE } });
});

test('支払いの依頼：NIP-44 を選んだときは、encryption タグを付け、NIP-44 で包む。知らない暗号は作らない', async () => {
  const request = await buildPayInvoiceRequest({
    secret: CLIENT_SECRET,
    walletPubkey: WALLET_PUB,
    invoice: INVOICE,
    createdAt: 1_800_000_000,
    encryption: NIP44,
  });
  assert.deepEqual(request.tags, [['p', WALLET_PUB], ['encryption', NIP44]]);
  assert.equal(isValidEvent(request), true);
  const body = JSON.parse(await nip44Decrypt(WALLET_SECRET, CLIENT_PUB, request.content));
  assert.deepEqual(body, { method: 'pay_invoice', params: { invoice: INVOICE } });
  await assert.rejects(
    buildPayInvoiceRequest({ secret: CLIENT_SECRET, walletPubkey: WALLET_PUB, invoice: INVOICE, encryption: 'nip99' }),
    (error) => error instanceof NwcError && error.code === 'invalid-encryption',
  );
});

test('支払いの依頼：請求書の形が違うものは作らない', async () => {
  await assert.rejects(buildPayInvoiceRequest({ secret: CLIENT_SECRET, walletPubkey: WALLET_PUB, invoice: 'not an invoice' }), NwcError);
});

test('案内：encryption タグの nip44_v2 を選び、タグがなければ NIP-04', () => {
  assert.equal(encryptionOf({ tags: [['encryption', 'nip44_v2 nip04']] }), NIP44);
  assert.equal(encryptionOf({ tags: [['encryption', 'nip04']] }), NIP04);
  assert.equal(encryptionOf({ tags: [['d', 'x']] }), NIP04);
});

test('案内：ウォレットが NIP-44 を挙げたら、依頼は NIP-44 で、encryption タグつき。返事も NIP-44 で読む', async () => {
  const relay = fakeWalletRelay({ schemes: [NIP44], info: 'nip44_v2 nip04' });
  const result = await payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, now: 1_800_000_000, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(result, { preimage: PREIMAGE, feesPaid: null });
  assert.equal(relay.seen.requests.length, 1);
  const [request] = relay.seen.requests;
  assert.deepEqual(request.tags, [['p', WALLET_PUB], ['encryption', NIP44]]);
  assert.equal(JSON.parse(await nip44Decrypt(CLIENT_SECRET, WALLET_PUB, request.content)).params.invoice, INVOICE);
});

test('案内：NIP-04 だけを挙げたウォレットには、NIP-04 で依頼する（タグは付けない）', async () => {
  const relay = fakeWalletRelay({ schemes: ['nip04'], info: 'nip04' });
  const result = await payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(result, { preimage: PREIMAGE, feesPaid: null });
  assert.deepEqual(relay.seen.requests[0].tags, [['p', WALLET_PUB]]);
  assert.match(relay.seen.requests[0].content, /\?iv=/);
});

test('案内：案内を出さないウォレットは NIP-04（NIP-47 の決まり）', async () => {
  const relay = fakeWalletRelay({ schemes: ['nip04'], info: null });
  const result = await payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(result, { preimage: PREIMAGE, feesPaid: null });
  assert.deepEqual(relay.seen.requests[0].tags, [['p', WALLET_PUB]]);
});

test('案内：ウォレットの鍵で署名されていない案内は読まない（NIP-04 のまま）', async () => {
  const relay = fakeWalletRelay({ schemes: ['nip04'], info: 'nip44_v2', infoSecret: ATTACKER_SECRET });
  const result = await payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(result, { preimage: PREIMAGE, feesPaid: null });
  assert.deepEqual(relay.seen.requests[0].tags, [['p', WALLET_PUB]]);
});

test('案内：時間切れまでに窓が閉じなければ NIP-04 にして、支払いは続ける。どのリレーにもつながらなければ relay-unreachable', async () => {
  const silent = fakeWalletRelay({ infoSilent: true });
  assert.equal(await walletEncryption({ relays: [RELAY], walletPubkey: WALLET_PUB, timeoutMs: 50, WebSocketImpl: silent.WebSocketImpl }), NIP04);
  class Broken {
    constructor() {
      throw new Error('no socket');
    }
  }
  await assert.rejects(
    walletEncryption({ relays: [RELAY], walletPubkey: WALLET_PUB, WebSocketImpl: Broken }),
    (error) => error instanceof NwcError && error.code === 'relay-unreachable',
  );
});

test('支払い：ウォレットの返事が来たら、その preimage を返す。依頼は接続先のリレーへ、返事の窓（REQ）は依頼の id で絞る', async () => {
  const relay = fakeWalletRelay();
  const result = await payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, now: 1_800_000_000, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(result, { preimage: PREIMAGE, feesPaid: null });
  assert.deepEqual([...new Set(relay.seen.urls)], [RELAY]);
  assert.equal(relay.seen.requests.length, 1);
  const responseFilter = relay.seen.filters.find((filter) => filter.kinds?.includes(PAY_RESPONSE_KIND));
  assert.equal(responseFilter['#e'][0], relay.seen.requests[0].id);
  assert.deepEqual(responseFilter.authors, [WALLET_PUB]);
});

test('支払い：ウォレットがエラーを返したら、そのコードを wallet-error で返す', async () => {
  const relay = fakeWalletRelay({ body: { result_type: 'pay_invoice', error: { code: 'INSUFFICIENT_BALANCE', message: 'x' }, result: null } });
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'wallet-error' && error.detail === 'INSUFFICIENT_BALANCE',
  );
});

test('支払い：ウォレットが返事をしなければ、時間切れ（timeout）', async () => {
  const relay = fakeWalletRelay({ mode: 'silent' });
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, timeoutMs: 60, WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'timeout',
  );
});

test('支払い：ウォレットの鍵で署名されていない返事は捨てる（なりすましは時間切れになる）', async () => {
  const relay = fakeWalletRelay({ signerSecret: ATTACKER_SECRET });
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, timeoutMs: 80, WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'timeout',
  );
});

test('支払い：依頼を送ったあとで接続が切れたら、払えたか分からないので timeout（届かなかったとは言わない）', async () => {
  const relay = fakeWalletRelay({ mode: 'drop' });
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, timeoutMs: 500, WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'timeout',
  );
});

test('支払い：リレーが依頼を断ったら、relay-unreachable（理由つき）', async () => {
  const relay = fakeWalletRelay({ mode: 'reject' });
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: INVOICE, timeoutMs: 500, WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'relay-unreachable' && error.message.includes('rejected'),
  );
});

test('支払い：接続文字列が読めないときは invalid-uri（請求書の形が違うときは、ウォレットに何も聞かない）', async () => {
  await assert.rejects(payInvoiceWithNwc({ uri: 'bogus', invoice: INVOICE }), (error) => error.code === 'invalid-uri');
  const relay = fakeWalletRelay();
  await assert.rejects(
    payInvoiceWithNwc({ uri: uriWith(), invoice: 'not an invoice', WebSocketImpl: relay.WebSocketImpl }),
    (error) => error.code === 'invalid-invoice',
  );
  assert.equal(relay.seen.urls.length, 0);
});

test('接続の確認の依頼：kind 23194、ウォレットへの p タグ、内容は get_info（params は空）。NIP-44 を選んだときは encryption タグつき', async () => {
  const request = await buildGetInfoRequest({ secret: CLIENT_SECRET, walletPubkey: WALLET_PUB, createdAt: 1_800_000_000 });
  assert.equal(request.kind, 23194);
  assert.deepEqual(request.tags, [['p', WALLET_PUB]]);
  assert.equal(isValidEvent(request), true);
  assert.deepEqual(JSON.parse(await nip04Decrypt(WALLET_SECRET, CLIENT_PUB, request.content)), { method: 'get_info', params: {} });
  const v2 = await buildGetInfoRequest({ secret: CLIENT_SECRET, walletPubkey: WALLET_PUB, createdAt: 1_800_000_000, encryption: NIP44 });
  assert.deepEqual(v2.tags, [['p', WALLET_PUB], ['encryption', NIP44]]);
  assert.deepEqual(JSON.parse(await nip44Decrypt(WALLET_SECRET, CLIENT_PUB, v2.content)), { method: 'get_info', params: {} });
});

test('接続の確認：ウォレットが get_info に返事をしたら、その中身を返す。依頼は接続先のリレーへ、1件だけ', async () => {
  const relay = fakeWalletRelay({ body: { result_type: 'get_info', error: null, result: { alias: 'テスト', methods: ['pay_invoice'] } } });
  const info = await checkWalletConnection({ uri: uriWith(), now: 1_800_000_000, WebSocketImpl: relay.WebSocketImpl });
  assert.deepEqual(info, { alias: 'テスト', methods: ['pay_invoice'] });
  assert.deepEqual([...new Set(relay.seen.urls)], [RELAY]);
  assert.equal(relay.seen.requests.length, 1);
  assert.deepEqual(JSON.parse(await nip04Decrypt(WALLET_SECRET, CLIENT_PUB, relay.seen.requests[0].content)), { method: 'get_info', params: {} });
});

test('接続の確認：返事が来なければ timeout、エラーの返事は wallet-error、種類の違う返事は bad-response', async () => {
  const silent = fakeWalletRelay({ mode: 'silent' });
  await assert.rejects(
    checkWalletConnection({ uri: uriWith(), timeoutMs: 60, WebSocketImpl: silent.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'timeout',
  );
  const refused = fakeWalletRelay({ body: { result_type: 'get_info', error: { code: 'UNAUTHORIZED', message: 'x' }, result: null } });
  await assert.rejects(
    checkWalletConnection({ uri: uriWith(), WebSocketImpl: refused.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'wallet-error' && error.detail === 'UNAUTHORIZED',
  );
  const other = fakeWalletRelay({ body: { result_type: 'pay_invoice', error: null, result: { preimage: PREIMAGE } } });
  await assert.rejects(
    checkWalletConnection({ uri: uriWith(), WebSocketImpl: other.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'bad-response' && error.detail === 'result-type',
  );
});

test('接続の確認：接続文字列が読めないときは invalid-uri（ウォレットに何も聞かない）', async () => {
  const relay = fakeWalletRelay();
  await assert.rejects(
    checkWalletConnection({ uri: 'https://example.com', WebSocketImpl: relay.WebSocketImpl }),
    (error) => error instanceof NwcError && error.code === 'invalid-uri',
  );
  assert.deepEqual(relay.seen.urls, []);
});
