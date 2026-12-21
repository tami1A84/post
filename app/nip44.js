// NIP-44 v2（NWC の通信に使う。ウォレットの案内（kind 13194）が nip44_v2 を挙げたときだけ）。
// 鍵の共有は secp256k1 の ECDH（x 座標）。会話の鍵は HKDF-extract（塩は "nip44-v2"）、
// 1 通ごとの鍵は HKDF-expand（nonce を info に）。暗号は ChaCha20、改ざんの検出は HMAC-SHA256。
// 仕様：https://github.com/nostr-protocol/nips/blob/master/44.md
import { chacha20, expand, extract, hexToBytes, hmac, secp256k1, sha256 } from './vendor/nostr.js';
import { fromBase64, toBase64 } from './base64.js';

const VERSION = 2;
const HEX64 = /^[0-9a-f]{64}$/;
const SALT = new TextEncoder().encode('nip44-v2');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// 平文の長さから、詰め物の長さを決める（NIP-44 の calc_padded_len）
export function paddedLength(length) {
  if (length <= 32) return 32;
  let next = 1; // 1 << (floor(log2(length - 1)) + 1)：length - 1 より大きい最小の 2 の冪
  while (next <= length - 1) next *= 2;
  const chunk = next <= 256 ? 32 : next / 8;
  return chunk * (Math.floor((length - 1) / chunk) + 1);
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// 比べる時間が、中身によらないように（改ざんの検出）
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

// 会話の鍵：自分の秘密鍵と相手の公開鍵から。やり取りする二人の間で同じ値になる
export function conversationKey(secretHex, pubkeyHex) {
  if (!HEX64.test(secretHex) || !HEX64.test(pubkeyHex)) throw new Error('nip44-key');
  const point = secp256k1.getSharedSecret(hexToBytes(secretHex), hexToBytes(`02${pubkeyHex}`));
  return extract(sha256, point.slice(1, 33), SALT);
}

// 1 通ごとの鍵：ChaCha20 の鍵（32）、nonce（12）、HMAC の鍵（32）
export function messageKeys(key, nonce) {
  const keys = expand(sha256, key, nonce, 76);
  return { chachaKey: keys.subarray(0, 32), chachaNonce: keys.subarray(32, 44), hmacKey: keys.subarray(44, 76) };
}

// 平文を、先頭に 2 バイトの長さ（big-endian）、後ろに 0 の詰め物をつけて、長さを隠す
function pad(plain) {
  if (plain.length < 1 || plain.length > 65535) throw new Error('nip44-length'); // 平文は 1〜65535 バイト
  const padded = new Uint8Array(2 + paddedLength(plain.length));
  new DataView(padded.buffer).setUint16(0, plain.length);
  padded.set(plain, 2);
  return padded;
}

function unpad(padded) {
  const length = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint16(0);
  if (length < 1 || padded.length !== 2 + paddedLength(length)) throw new Error('nip44-padding');
  return padded.subarray(2, 2 + length);
}

function macOf(hmacKey, nonce, ciphertext) {
  return hmac(sha256, hmacKey, concat(nonce, ciphertext));
}

// 鍵と nonce を指定して暗号化する（テストの既知の答えと比べるため）。結果は base64 の文字列
export function nip44EncryptWithKey(key, plaintext, nonce) {
  if (nonce.length !== 32) throw new Error('nip44-nonce');
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(key, nonce);
  const ciphertext = chacha20(chachaKey, chachaNonce, pad(encoder.encode(plaintext)));
  return toBase64(concat(Uint8Array.of(VERSION), nonce, ciphertext, macOf(hmacKey, nonce, ciphertext)));
}

// 鍵を指定して復号する。形が違う、改ざんされている、版が違うときは例外
export function nip44DecryptWithKey(key, payload) {
  if (typeof payload !== 'string' || payload.length < 132 || payload.length > 87472) throw new Error('nip44-format');
  const data = fromBase64(payload);
  if (data.length < 99 || data.length > 65603 || data[0] !== VERSION) throw new Error('nip44-format');
  const nonce = data.subarray(1, 33);
  const ciphertext = data.subarray(33, data.length - 32);
  const mac = data.subarray(data.length - 32);
  const { chachaKey, chachaNonce, hmacKey } = messageKeys(key, nonce);
  if (!sameBytes(macOf(hmacKey, nonce, ciphertext), mac)) throw new Error('nip44-mac');
  return decoder.decode(unpad(chacha20(chachaKey, chachaNonce, ciphertext)));
}

export async function nip44Encrypt(secretHex, pubkeyHex, plaintext) {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  return nip44EncryptWithKey(conversationKey(secretHex, pubkeyHex), plaintext, nonce);
}

export async function nip44Decrypt(secretHex, pubkeyHex, payload) {
  return nip44DecryptWithKey(conversationKey(secretHex, pubkeyHex), payload);
}
