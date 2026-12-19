// 貼り付けられた秘密鍵を読む（nsec の bech32、または64文字の16進数）。形が合わない・範囲外（0 や n 以上）なら null。
// 文字列は、この関数の外に残さない。bytes は取り込みの中で SDK がゼロにする。
import { bytesToHex, hexToBytes, schnorr } from './vendor/nostr.js';
import { hexFromNsec } from './bech32.js';

export function parseSecret(text) {
  const value = String(text ?? '').trim();
  let hex = null;
  if (/^nsec1/i.test(value)) {
    try {
      hex = hexFromNsec(value.toLowerCase());
    } catch {
      return null;
    }
  } else if (/^[0-9a-f]{64}$/i.test(value)) {
    hex = value.toLowerCase();
  }
  if (!hex) return null;
  try {
    const bytes = hexToBytes(hex);
    const pubkey = bytesToHex(schnorr.getPublicKey(bytes));
    return { bytes, pubkey };
  } catch {
    return null;
  }
}
