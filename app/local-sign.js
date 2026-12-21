// 渡された秘密鍵（16進）で、イベントに公開鍵・id・署名をつける（NIP-01）。
// 鍵は保存しない。呼び出し側が受け取って、この関数に渡すだけ（NWC の依頼に使う）。
import { bytesToHex, hexToBytes, schnorr } from './vendor/nostr.js';
import { eventId } from './events.js';

export function publicKeyOf(secretHex) {
  return bytesToHex(schnorr.getPublicKey(hexToBytes(secretHex)));
}

export function signWithSecret(template, secretHex) {
  const event = { ...template, pubkey: publicKeyOf(secretHex) };
  const id = eventId(event);
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), hexToBytes(secretHex)));
  return { ...event, id, sig };
}
