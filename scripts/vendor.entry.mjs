// app/vendor/nostr.js の元。ブラウザに渡すのは、署名の検証と、パスキーで鍵を扱う部分（passkey.js）だけ。
// 変えたら `npm run vendor` で作り直す。依存はどれも MIT（@noble/*、nosskey-sdk）。
export { schnorr } from '@noble/curves/secp256k1.js';
export { sha256 } from '@noble/hashes/sha2.js';
export { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
export { NosskeyManager, isNostrKeyInfo, isPrfSupported } from 'nosskey-sdk';
