// テスト用の道具：決まった鍵で、正しく署名したイベントを作る（NIP-01 の id は、ここで独立に計算する）。
import { bytesToHex, hexToBytes, schnorr, sha256 } from '../../app/vendor/nostr.js';

const encoder = new TextEncoder();

export function keyFrom(seedHex) {
  const sk = hexToBytes(seedHex);
  return { sk, seedHex, pubkey: bytesToHex(schnorr.getPublicKey(sk)) };
}

export function signed(key, { kind = 1, content = '', tags = [], created_at = 1_700_000_000 } = {}) {
  const serialized = JSON.stringify([0, key.pubkey, created_at, kind, tags, content]);
  const id = bytesToHex(sha256(encoder.encode(serialized)));
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), key.sk));
  return { id, pubkey: key.pubkey, created_at, kind, tags, content, sig };
}

export const ALICE = keyFrom('1'.repeat(64));
export const BOB = keyFrom('2'.repeat(64));
export const CAROL = keyFrom('3'.repeat(64));
