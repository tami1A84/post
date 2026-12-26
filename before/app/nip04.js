// NIP-04（NWC の通信に使う。ウォレットが NIP-44 を選べないときの暗号）。鍵の共有は secp256k1 の ECDH、暗号は AES-256-CBC（Web Crypto）。
// 暗号文は「base64 の本文?iv=base64 の iv」。NIP-44 は nip44.js。
import { hexToBytes, secp256k1 } from './vendor/nostr.js';
import { fromBase64, toBase64 } from './base64.js';

const HEX64 = /^[0-9a-f]{64}$/;
const FORMAT = /^([A-Za-z0-9+/]+={0,2})\?iv=([A-Za-z0-9+/]+={0,2})$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// 自分の秘密鍵と相手の公開鍵（x 座標）から、共有の鍵を作る。共有点の x 座標が AES の鍵
async function aesKey(secretHex, pubkeyHex) {
  if (!HEX64.test(secretHex) || !HEX64.test(pubkeyHex)) throw new Error('nip04-key');
  const point = secp256k1.getSharedSecret(hexToBytes(secretHex), hexToBytes(`02${pubkeyHex}`));
  return crypto.subtle.importKey('raw', point.slice(1, 33), { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
}

export async function nip04Encrypt(secretHex, pubkeyHex, plaintext) {
  const key = await aesKey(secretHex, pubkeyHex);
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, encoder.encode(plaintext)));
  return `${toBase64(cipher)}?iv=${toBase64(iv)}`;
}

// 形が合わない、または鍵が違うときは例外（呼び出し側で捨てる）
export async function nip04Decrypt(secretHex, pubkeyHex, payload) {
  const match = FORMAT.exec(typeof payload === 'string' ? payload : '');
  if (!match) throw new Error('nip04-format');
  const key = await aesKey(secretHex, pubkeyHex);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: fromBase64(match[2]) }, key, fromBase64(match[1]));
  return decoder.decode(plain);
}
