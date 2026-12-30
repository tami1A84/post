// Nostr Wallet Connect（NIP-47）の支払い（pay_invoice）と、接続の確認（get_info）。接続文字列を受け取り、ウォレットの案内（kind 13194）で使う暗号を決め、
// 依頼を送って、ウォレットの返事を待つ。接続文字列の秘密（secret）は、この関数の中で使うだけ。保存も表示もしない（呼び出し側が決める）。
import { isValidEvent } from './events.js';
import { normalizeRelayUrl } from './relay.js';
import { nip04Decrypt, nip04Encrypt } from './nip04.js';
import { nip44Decrypt, nip44Encrypt } from './nip44.js';
import { publicKeyOf, signWithSecret } from './local-sign.js';

export const PAY_REQUEST_KIND = 23194;
export const PAY_RESPONSE_KIND = 23195;
export const WALLET_INFO_KIND = 13194;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const INFO_TIMEOUT_MS = 5_000;
// 接続の確認（get_info）の返事を待つ時間。ウォレットの名前などを返すだけなので、支払い（60 秒）より短い
export const CHECK_TIMEOUT_MS = 15_000;
export const NIP04 = 'nip04';
export const NIP44 = 'nip44_v2';

const HEX64 = /^[0-9a-f]{64}$/;
const BOLT11 = /^ln[a-z0-9]+$/i;
const PREFIXES = ['nostr+walletconnect://', 'nostrwalletconnect://'];
const MAX_RELAYS = 5;

export class NwcError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'NwcError';
    this.code = code;
    this.detail = detail;
  }
}

// 接続文字列を読む。形が合わなければ null。秘密を含むので、エラーには中身を出さない
export function parseNwcUri(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const prefix = PREFIXES.find((p) => text.slice(0, p.length).toLowerCase() === p);
  if (!prefix) return null;
  const rest = text.slice(prefix.length);
  const cut = rest.indexOf('?');
  const walletPubkey = (cut === -1 ? rest : rest.slice(0, cut)).toLowerCase();
  if (!HEX64.test(walletPubkey)) return null;
  const params = new URLSearchParams(cut === -1 ? '' : rest.slice(cut + 1));
  const secret = (params.get('secret') ?? '').toLowerCase();
  if (!HEX64.test(secret)) return null;
  let clientPubkey;
  try {
    clientPubkey = publicKeyOf(secret);
  } catch {
    return null;
  }
  const relays = [...new Set(params.getAll('relay').map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_RELAYS);
  if (relays.length === 0) return null;
  return { walletPubkey, relays, secret, clientPubkey, lud16: params.get('lud16') || null };
}

// ウォレットの案内（kind 13194）の encryption タグから、使う暗号を決める。NIP-44 があれば NIP-44。タグがなければ NIP-04（NIP-47）
export function encryptionOf(info) {
  const tag = info.tags.find((t) => t[0] === 'encryption');
  return (tag?.[1] ?? '').split(/\s+/).includes(NIP44) ? NIP44 : NIP04;
}

function assertInvoice(invoice) {
  if (typeof invoice !== 'string' || !BOLT11.test(invoice)) throw new NwcError('invalid-invoice');
}

// 依頼（kind 23194）。内容は選んだ暗号で包み、接続文字列の秘密で署名する。NIP-44 のときは、その旨をタグに書く
async function buildRequest({ secret, walletPubkey, method, params, createdAt, encryption }) {
  if (!HEX64.test(walletPubkey)) throw new NwcError('invalid-uri', 'wallet');
  if (encryption !== NIP04 && encryption !== NIP44) throw new NwcError('invalid-encryption');
  const plain = JSON.stringify({ method, params });
  const nip44 = encryption === NIP44;
  const content = nip44 ? await nip44Encrypt(secret, walletPubkey, plain) : await nip04Encrypt(secret, walletPubkey, plain);
  const tags = nip44 ? [['p', walletPubkey], ['encryption', NIP44]] : [['p', walletPubkey]];
  return signWithSecret({ kind: PAY_REQUEST_KIND, created_at: createdAt, tags, content }, secret);
}

// 支払いの依頼（pay_invoice）
export async function buildPayInvoiceRequest({ secret, walletPubkey, invoice, createdAt = Math.floor(Date.now() / 1000), encryption = NIP04 }) {
  assertInvoice(invoice);
  return buildRequest({ secret, walletPubkey, method: 'pay_invoice', params: { invoice }, createdAt, encryption });
}

// 接続の確認の依頼（get_info）。残高や支払いには触らず、ウォレットの名前などを返すだけ
export async function buildGetInfoRequest({ secret, walletPubkey, createdAt = Math.floor(Date.now() / 1000), encryption = NIP04 }) {
  return buildRequest({ secret, walletPubkey, method: 'get_info', params: {}, createdAt, encryption });
}

// 返事が、この依頼へのものかを確かめる（ウォレットの公開鍵、e タグ、p タグ、署名）
function isResponseFor(event, { requestId, walletPubkey, clientPubkey }) {
  if (!event || event.kind !== PAY_RESPONSE_KIND || event.pubkey !== walletPubkey) return false;
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const hasE = tags.some((tag) => tag[0] === 'e' && tag[1] === requestId);
  const hasP = tags.some((tag) => tag[0] === 'p' && tag[1] === clientPubkey);
  return hasE && hasP && isValidEvent(event);
}

// 案内が、ウォレット本人の署名つきで、案内（kind 13194）であるか
function isInfoFrom(event, walletPubkey) {
  return Boolean(event) && event.kind === WALLET_INFO_KIND && event.pubkey === walletPubkey && isValidEvent(event);
}

// 開いている窓を閉じ、接続を閉じる（閉じられなくても、結果は変わらない）
function closeSockets(sockets, subId) {
  for (const socket of sockets) {
    try {
      if (socket.readyState === 1) socket.send(JSON.stringify(['CLOSE', subId]));
    } catch {
      // 閉じられなくても結果は変わらない
    }
    try {
      socket.close();
    } catch {
      // 同上
    }
  }
}

// ウォレットの案内を読み、使う暗号を決める。案内がないとき（どのリレーも返さない、時間切れ）は NIP-04（NIP-47 の決まり）。
// どのリレーにもつながらないときは relay-unreachable。案内は、ウォレット本人の署名があるものだけ使う
export function walletEncryption({ relays, walletPubkey, timeoutMs = INFO_TIMEOUT_MS, WebSocketImpl = globalThis.WebSocket }) {
  if (!Array.isArray(relays) || relays.length === 0) return Promise.reject(new NwcError('relay-unreachable', 'no-relay'));
  return new Promise((resolve, reject) => {
    const subId = `nwc-info-${Math.random().toString(36).slice(2, 10)}`;
    const sockets = [];
    // 各リレーの状態：open（待っている）、answered（案内の窓を閉じた）、failed（つながらなかった）
    const states = relays.map(() => 'open');
    let finished = false;
    let timer = null;

    const finish = (settle, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      closeSockets(sockets, subId);
      settle(value);
    };
    const settleIfDone = () => {
      if (states.every((state) => state === 'failed')) finish(reject, new NwcError('relay-unreachable', 'info'));
      else if (states.every((state) => state !== 'open')) finish(resolve, NIP04);
    };
    const mark = (index, state) => {
      if (finished || states[index] !== 'open') return;
      states[index] = state;
      settleIfDone();
    };

    timer = setTimeout(() => finish(resolve, NIP04), timeoutMs);
    relays.forEach((url, index) => {
      if (finished) return;
      let socket;
      try {
        socket = new WebSocketImpl(url);
      } catch {
        mark(index, 'failed');
        return;
      }
      sockets.push(socket);
      socket.onopen = () => {
        try {
          socket.send(JSON.stringify(['REQ', subId, { kinds: [WALLET_INFO_KIND], authors: [walletPubkey], limit: 1 }]));
        } catch {
          mark(index, 'failed');
        }
      };
      socket.onmessage = (message) => {
        if (finished) return;
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (!Array.isArray(data) || data[1] !== subId) return;
        if (data[0] === 'EVENT' && isInfoFrom(data[2], walletPubkey)) finish(resolve, encryptionOf(data[2]));
        if (data[0] === 'EOSE') mark(index, 'answered');
      };
      socket.onerror = () => mark(index, 'failed');
      socket.onclose = () => mark(index, 'failed');
    });
  });
}

// 依頼を送り、返事（kind 23195）を待つ。最初に確かめられた返事を使い、そのほかは捨てる
export function exchangeWithWallet({
  relays,
  request,
  walletPubkey,
  clientPubkey,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  WebSocketImpl = globalThis.WebSocket,
}) {
  if (!Array.isArray(relays) || relays.length === 0) return Promise.reject(new NwcError('relay-unreachable', 'no-relay'));
  return new Promise((resolve, reject) => {
    const subId = `nwc-${Math.random().toString(36).slice(2, 10)}`;
    const sockets = [];
    let finished = false;
    let failedRelays = 0;
    let maybeDelivered = false; // どこかのリレーに依頼を送ったあとで切れた
    let timer = null;

    const finish = (settle, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      closeSockets(sockets, subId);
      settle(value);
    };

    const relayFailed = (message) => {
      failedRelays += 1;
      if (failedRelays !== relays.length) return;
      // 依頼を送ったあとで切れたときは、ウォレットに届いたかもしれない。「届かなかった」とはせず、返事がないものとして扱う
      finish(reject, maybeDelivered ? new NwcError('timeout', message) : new NwcError('relay-unreachable', message));
    };

    timer = setTimeout(() => finish(reject, new NwcError('timeout')), timeoutMs);
    for (const url of relays) {
      let socket;
      try {
        socket = new WebSocketImpl(url);
      } catch {
        relayFailed('connect-failed');
        continue;
      }
      sockets.push(socket);
      let done = false;
      let sent = false;
      const doneHere = (message) => {
        if (done) return;
        done = true;
        if (sent && message !== 'rejected' && message !== 'send-failed') maybeDelivered = true;
        relayFailed(message);
      };
      socket.onopen = () => {
        try {
          // 返事を受ける窓（REQ）を先に開き、そのあとで依頼（EVENT）を送る
          socket.send(
            JSON.stringify([
              'REQ',
              subId,
              {
                kinds: [PAY_RESPONSE_KIND],
                authors: [walletPubkey],
                '#p': [clientPubkey],
                '#e': [request.id],
                since: request.created_at - 300,
              },
            ]),
          );
          sent = true;
          socket.send(JSON.stringify(['EVENT', request]));
        } catch {
          doneHere('send-failed');
        }
      };
      socket.onmessage = (message) => {
        if (finished) return;
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (!Array.isArray(data)) return;
        if (data[0] === 'OK' && data[1] === request.id && data[2] === false) {
          doneHere('rejected');
          return;
        }
        if (data[0] === 'EVENT' && data[1] === subId && isResponseFor(data[2], { requestId: request.id, walletPubkey, clientPubkey })) {
          finish(resolve, data[2]);
        }
      };
      socket.onerror = () => doneHere('connection-error');
      socket.onclose = () => doneHere('connection-closed');
    }
  });
}

// ウォレットの返事を読む（依頼と同じ暗号で）。種類（result_type）が違えば bad-response、エラーの返事は wallet-error（コードだけを残す）。
// 返事の中身（result）を返す
export async function readWalletResponse(event, { secret, walletPubkey, encryption = NIP04, resultType }) {
  let data;
  try {
    const plain =
      encryption === NIP44
        ? await nip44Decrypt(secret, walletPubkey, event.content)
        : await nip04Decrypt(secret, walletPubkey, event.content);
    data = JSON.parse(plain);
  } catch {
    throw new NwcError('bad-response');
  }
  if (!data || data.result_type !== resultType) throw new NwcError('bad-response', 'result-type');
  if (data.error) throw new NwcError('wallet-error', String(data.error.code ?? 'UNKNOWN'));
  return data.result && typeof data.result === 'object' ? data.result : {};
}

// 支払いの返事を読む。preimage を返す
export async function readPayResponse(event, { secret, walletPubkey, encryption = NIP04 }) {
  const result = await readWalletResponse(event, { secret, walletPubkey, encryption, resultType: 'pay_invoice' });
  const preimage = result.preimage;
  if (typeof preimage !== 'string' || !HEX64.test(preimage.toLowerCase())) throw new NwcError('bad-response', 'preimage');
  return { preimage: preimage.toLowerCase(), feesPaid: Number.isSafeInteger(result.fees_paid) ? result.fees_paid : null };
}

// 接続文字列のウォレットで請求書を払う。案内で暗号を決め、依頼を送り、返事を読む。成功なら preimage を返す
export async function payInvoiceWithNwc({ uri, invoice, now = Math.floor(Date.now() / 1000), timeoutMs, infoTimeoutMs, WebSocketImpl }) {
  const connection = parseNwcUri(uri);
  if (!connection) throw new NwcError('invalid-uri');
  assertInvoice(invoice);
  const encryption = await walletEncryption({
    relays: connection.relays,
    walletPubkey: connection.walletPubkey,
    timeoutMs: infoTimeoutMs,
    WebSocketImpl,
  });
  const request = await buildPayInvoiceRequest({
    secret: connection.secret,
    walletPubkey: connection.walletPubkey,
    invoice,
    createdAt: now,
    encryption,
  });
  const response = await exchangeWithWallet({
    relays: connection.relays,
    request,
    walletPubkey: connection.walletPubkey,
    clientPubkey: connection.clientPubkey,
    timeoutMs,
    WebSocketImpl,
  });
  return readPayResponse(response, { secret: connection.secret, walletPubkey: connection.walletPubkey, encryption });
}

// 接続が使えるかを確かめる。ウォレットに get_info を送り、返事を待つ。返事があれば、ウォレットの情報（名前など）を返す。
// 残高や支払いには触らない。返事がなければ timeout、エラーの返事は wallet-error、どのリレーにもつながらなければ relay-unreachable
export async function checkWalletConnection({ uri, now = Math.floor(Date.now() / 1000), timeoutMs = CHECK_TIMEOUT_MS, infoTimeoutMs, WebSocketImpl }) {
  const connection = parseNwcUri(uri);
  if (!connection) throw new NwcError('invalid-uri');
  const encryption = await walletEncryption({
    relays: connection.relays,
    walletPubkey: connection.walletPubkey,
    timeoutMs: infoTimeoutMs,
    WebSocketImpl,
  });
  const request = await buildGetInfoRequest({ secret: connection.secret, walletPubkey: connection.walletPubkey, createdAt: now, encryption });
  const response = await exchangeWithWallet({
    relays: connection.relays,
    request,
    walletPubkey: connection.walletPubkey,
    clientPubkey: connection.clientPubkey,
    timeoutMs,
    WebSocketImpl,
  });
  return readWalletResponse(response, { secret: connection.secret, walletPubkey: connection.walletPubkey, encryption, resultType: 'get_info' });
}

