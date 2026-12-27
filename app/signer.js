// パスキーのほかの、隠した入り口（サインインの flow の「隠した入り口」。オーナーの依頼、2026-12-27）。
// NIP-07 の拡張機能と、Nostr Login（NIP-46 の署名アプリ）。TypeScript のアプリの src/lib/signer.ts と同じ働き。連絡先とポストで1文字も違わない。
// 秘密鍵は、拡張機能か署名アプリの中にあり、このアプリには来ない。署名・暗号化・復号を、1つずつ頼む。
// nostr-login のライブラリは使わない（よそのページを iframe とポップアップで開くため）。
import { NosskeyManager, bytesToHex } from './vendor/nostr.js';
import { isValidEvent } from './events.js';
import { publicKeyOf, signWithSecret } from './local-sign.js';
import { conversationKey, nip44DecryptWithKey, nip44EncryptWithKey } from './nip44.js';
import { normalizeRelayUrl } from './relay.js';

export const TEXT = Object.freeze({
  noExtension: 'このブラウザに、NIP-07の拡張機能が見つかりません。',
  badAddress: '接続先が正しくありません。',
  otherAccount: '拡張機能のアカウントが、サインインしたときと違います。',
  signExtension: '拡張機能が署名しませんでした。もう一度お試しください。',
  signApp: '署名アプリが署名しませんでした。もう一度お試しください。',
  silent: '署名アプリから返事がありません。署名アプリを開いてから、もう一度お試しください。',
  noCipher: 'この拡張機能では、暗号化したものを扱えません。',
  notSealed: '暗号化できませんでした。もう一度お試しください。',
  notOpened: '暗号化したものを開けませんでした。',
});

// 理由は message の1文。画面は、これをそのまま出す（write.js・zap.js・signin.js）
export class SignerError extends Error {
  constructor(code) {
    super(TEXT[code]);
    this.name = 'SignerError';
    this.code = code;
  }
}

const SLOT = 'atwig:signer';
const HEX64 = /^[0-9a-f]{64}$/;
const CONNECT_KIND = 24133;
const MAX_RELAYS = 5;
// 署名アプリの返事を待つ時間（スマートフォンを手に取って、許可を押すまで）。確認のページを開いたときは、長く待つ
const WAIT_MS = 45_000;
const PAGE_WAIT_MS = 5 * 60_000;

// いま使っている入り口。{ type: 'nip07', pubkey } か { type: 'nip46', pubkey, client, remote, relays }。
// client は、この端末と署名アプリのあいだの通信だけに使う鍵。人の秘密鍵ではない
let saved = load();

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(SLOT) ?? 'null');
    if (!HEX64.test(v?.pubkey ?? '')) return null;
    if (v.type === 'nip07') return { type: 'nip07', pubkey: v.pubkey };
    if (v.type !== 'nip46' || !HEX64.test(v.client) || !HEX64.test(v.remote)) return null;
    const relays = cleanRelays(v.relays);
    return relays.length ? { type: 'nip46', pubkey: v.pubkey, client: v.client, remote: v.remote, relays } : null;
  } catch {
    return null;
  }
}

function cleanRelays(list) {
  return [...new Set((Array.isArray(list) ? list : []).map(normalizeRelayUrl).filter(Boolean))].slice(0, MAX_RELAYS);
}

function keep(next) {
  saved = next;
  try {
    localStorage.setItem(SLOT, JSON.stringify(next));
  } catch {
    // 残せなければ、開き直したときに、もう一度サインインする
  }
  return { pubkey: next.pubkey };
}

// 隠した入り口から入っているときの、自分の公開鍵。パスキーで入っているときは null
export const otherPubkey = () => saved?.pubkey ?? null;

export function forgetOther() {
  saved = null;
  try {
    localStorage.removeItem(SLOT);
  } catch {
    // 消せなくても、この起動のあいだは使わない
  }
}

// 画面の側で出すもの（signer-sheets.js）：押していないときに開けなかった理由の1文と、署名アプリの確認のページ
let tell = () => {};
let openPage = () => {};
export function watchSigner(on) {
  tell = on.tell;
  openPage = on.openPage;
}

// 押していないとき（ブロックの一覧が変わったとき）に開けなかった理由を伝える。結果は、そのまま呼んだ側に返す
export function tellIfRefused(opening) {
  return opening.catch((error) => {
    if (error instanceof SignerError) tell(error.message);
    throw error;
  });
}

// ---- NIP-07 の拡張機能 ----------------------------------------------------------

// 拡張機能は、ページより少し遅れて入ることがある
async function findExtension() {
  for (let i = 0; ; i += 1) {
    const found = globalThis.nostr;
    if (typeof found?.signEvent === 'function') return found;
    if (i === 10) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// 確認の窓が重なると取りこぼす拡張機能があるので、1つずつ頼む
let turn = Promise.resolve();
function inTurn(job) {
  const run = turn.then(job);
  turn = run.catch(() => {});
  return run;
}

export async function signInWithExtension() {
  const extension = await findExtension();
  if (!extension) throw new SignerError('noExtension');
  const pubkey = String(await extension.getPublicKey()).toLowerCase();
  if (!HEX64.test(pubkey)) throw new Error('bad pubkey');
  return keep({ type: 'nip07', pubkey });
}

// ---- Nostr Login（NIP-46） ------------------------------------------------------

// 頼むことの一覧（NIP-46 の perms）と、署名アプリに見せる名前。鍵の口を作るとき（passkey.js）に渡す
let perms = [];
let appName = '';

// 署名アプリの接続先。bunker://<鍵>?relay=…&secret=… か、name@example.com（NIP-05 の nip46）。読めなければ null
export async function parseAddress(input, fetchFn = globalThis.fetch) {
  const text = String(input ?? '').trim();
  const bunker = /^bunker:\/\/([0-9a-f]{64})(?:\?(.*))?$/i.exec(text);
  if (bunker) {
    const params = new URLSearchParams(bunker[2] ?? '');
    const relays = cleanRelays(params.getAll('relay'));
    return relays.length ? { pubkey: bunker[1].toLowerCase(), relays, secret: params.get('secret') ?? '' } : null;
  }
  const address = /^(?:([\w.+-]+)@)?([\w-]+(?:\.[\w-]+)+)$/.exec(text);
  if (!address) return null;
  try {
    const name = address[1] ?? '_';
    const response = await fetchFn(`https://${address[2]}/.well-known/nostr.json?name=${encodeURIComponent(name)}`, {
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    const found = await response.json();
    const pubkey = found.names?.[name];
    const relays = cleanRelays(found.nip46?.[pubkey]);
    return HEX64.test(pubkey) && relays.length ? { pubkey, relays, secret: '' } : null;
  } catch {
    return null;
  }
}

// 署名アプリに1つ頼み、返事を待つ。頼むたびにつなぎ、終わったら閉じる（スマートフォンが眠っても、次はつなぎ直す）。
// 返事は署名アプリの鍵で確かめ、id の合うものだけを使う。返事がない・つながらないときは silent、断られたら Error
export function askApp({ client, remote, relays }, method, params, { waitMs = WAIT_MS, WebSocketImpl = globalThis.WebSocket } = {}) {
  const key = conversationKey(client, remote);
  const id = bytesToHex(crypto.getRandomValues(new Uint8Array(8)));
  const content = nip44EncryptWithKey(key, JSON.stringify({ id, method, params }), crypto.getRandomValues(new Uint8Array(32)));
  const request = signWithSecret({ kind: CONNECT_KIND, created_at: Math.floor(Date.now() / 1000), tags: [['p', remote]], content }, client);
  const filter = { kinds: [CONNECT_KIND], authors: [remote], '#p': [publicKeyOf(client)], since: request.created_at - 60 };
  return new Promise((resolve, reject) => {
    const sockets = [];
    let finished = false;
    let failed = 0;
    let timer = null;
    const finish = (settle, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          // 閉じられなくても、結果は変わらない
        }
      }
      settle(value);
    };
    const waitFor = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(reject, new SignerError('silent')), ms);
    };
    const read = (event) => {
      if (event?.kind !== CONNECT_KIND || event.pubkey !== remote || !isValidEvent(event)) return;
      let answer;
      try {
        answer = JSON.parse(nip44DecryptWithKey(key, event.content));
      } catch {
        return;
      }
      if (answer?.id !== id) return;
      if (answer.result === 'auth_url') {
        // 署名アプリの確認のページ。同じ id の返事が、許可のあとに届く
        if (/^https:\/\//.test(answer.error ?? '')) openPage(answer.error);
        waitFor(PAGE_WAIT_MS);
      } else if (answer.error) finish(reject, new Error(String(answer.error)));
      else if (typeof answer.result === 'string') finish(resolve, answer.result);
      else finish(reject, new Error('bad response'));
    };
    waitFor(waitMs);
    for (const url of relays) {
      let down = false;
      const lost = () => {
        if (down) return;
        down = true;
        failed += 1;
        if (failed === relays.length) finish(reject, new SignerError('silent'));
      };
      let socket;
      try {
        socket = new WebSocketImpl(url);
      } catch {
        lost();
        continue;
      }
      sockets.push(socket);
      socket.onopen = () => {
        // 返事を受ける窓（REQ）を先に開き、そのあとで頼む（EVENT）
        socket.send(JSON.stringify(['REQ', id, filter]));
        socket.send(JSON.stringify(['EVENT', request]));
      };
      socket.onmessage = (message) => {
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (data?.[0] === 'EVENT' && data[1] === id) read(data[2]);
        if (data?.[0] === 'OK' && data[1] === request.id && data[2] === false) lost();
      };
      socket.onerror = lost;
      socket.onclose = lost;
    }
  });
}

export async function signInWithApp(input) {
  const to = await parseAddress(input);
  if (!to) throw new SignerError('badAddress');
  const link = { client: newSecret(), remote: to.pubkey, relays: to.relays };
  await askApp(link, 'connect', [to.pubkey, to.secret, perms.join(','), JSON.stringify({ name: appName, url: location.origin })]);
  // 接続先の鍵と、人の鍵は、違うことがある
  const pubkey = String(await askApp(link, 'get_public_key', [])).toLowerCase();
  if (!HEX64.test(pubkey)) throw new Error('bad pubkey');
  return keep({ type: 'nip46', pubkey, ...link });
}

function newSecret() {
  for (;;) {
    const hex = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    try {
      publicKeyOf(hex);
      return hex;
    } catch {
      // 秘密鍵に使えない値（ほとんど起きない）。作り直す
    }
  }
}

// ---- 頼む ----------------------------------------------------------------------

async function signOther(s, { kind, created_at, tags, content }) {
  const template = { kind, created_at, tags, content };
  let signed;
  try {
    if (s.type === 'nip07') {
      const extension = await findExtension();
      if (!extension) throw new SignerError('noExtension');
      signed = await inTurn(() => extension.signEvent(structuredClone(template)));
    } else signed = JSON.parse(await askApp(s, 'sign_event', [JSON.stringify(template)]));
  } catch (error) {
    if (error instanceof SignerError) throw error;
    throw new SignerError(s.type === 'nip07' ? 'signExtension' : 'signApp');
  }
  if (signed?.pubkey !== s.pubkey) throw new SignerError(s.type === 'nip07' ? 'otherAccount' : 'signApp');
  // 頼んだものと同じかは、呼んだ側（write.js）でも確かめる
  if (!isValidEvent(signed)) throw new SignerError(s.type === 'nip07' ? 'signExtension' : 'signApp');
  return signed;
}

async function cipher(s, way, act, peer, text) {
  if (s.type === 'nip07') {
    const box = (await findExtension())?.[way];
    if (typeof box?.[act] !== 'function') throw new SignerError('noCipher');
    return inTurn(() => box[act](peer, text));
  }
  return askApp(s, `${way}_${act}`, [peer, text]);
}

async function seal(s, way, peer, text) {
  try {
    return await cipher(s, way, 'encrypt', peer, text);
  } catch (error) {
    throw error instanceof SignerError ? error : new SignerError('notSealed');
  }
}

// 開けなかった一覧を、同じ起動のあいだに頼み直さないのは、一覧の側（blocks.js）
async function unseal(s, way, peer, payload) {
  try {
    return await cipher(s, way, 'decrypt', peer, payload);
  } catch (error) {
    throw error instanceof SignerError ? error : new SignerError('notOpened');
  }
}

// 鍵を使う口。隠した入り口から入っているときは、拡張機能か署名アプリに頼む。
// パスキーで入っているときは、NosskeyManager のまま（何も変わらない）
export class Keys extends NosskeyManager {
  constructor(options, { name, kinds }) {
    super(options);
    appName = name;
    perms = [...kinds.map((kind) => `sign_event:${kind}`), 'nip44_encrypt', 'nip44_decrypt', 'nip04_decrypt'];
  }
  getCurrentKeyInfo() {
    return saved ? null : super.getCurrentKeyInfo();
  }
  // パスキーの鍵に替えたら、隠した入り口のほうは忘れる
  setCurrentKeyInfo(keyInfo) {
    if (saved) forgetOther();
    super.setCurrentKeyInfo(keyInfo);
  }
  clearCurrentKeyInfo() {
    if (saved) forgetOther();
    super.clearCurrentKeyInfo();
  }
  async signEvent(template) {
    return saved ? signOther(saved, template) : super.signEvent(template);
  }
  async nip44Encrypt(peer, text) {
    return saved ? seal(saved, 'nip44', peer, text) : super.nip44Encrypt(peer, text);
  }
  async nip44Decrypt(peer, payload) {
    return saved ? unseal(saved, 'nip44', peer, payload) : super.nip44Decrypt(peer, payload);
  }
  async nip04Decrypt(peer, payload) {
    return saved ? unseal(saved, 'nip04', peer, payload) : super.nip04Decrypt(peer, payload);
  }
}
