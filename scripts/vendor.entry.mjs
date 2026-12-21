// app/vendor/nostr.js の元。ブラウザに渡すのは、署名の検証（relay-list）、パスキーで鍵を扱う部分（passkey）、
// ZAP と NWC の暗号化（nip04.js と nip44.js）に要るものだけ（secp256k1 の ECDH、HKDF、HMAC、ChaCha20）。
// 変えたら `npm run vendor` で作り直す。依存はどれも MIT（@noble/*、nosskey-sdk）。
export { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
export { sha256 } from '@noble/hashes/sha2.js';
export { extract, expand } from '@noble/hashes/hkdf.js';
export { hmac } from '@noble/hashes/hmac.js';
export { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
export { chacha20 } from '@noble/ciphers/chacha.js';
export { NosskeyManager, isNostrKeyInfo, isPrfSupported } from 'nosskey-sdk';
