// 書き出したバックアップ（NostrKeyInfoのJSON）を読む。同じパスキーのものだけ受け付ける。
import { isNostrKeyInfo } from './vendor/nostr.js';

const HEX64 = /^[0-9a-f]{64}$/i;

// 戻り値は { keyInfo } か { error }。error は 'format'（読めない）か 'credential'（別のパスキーのもの）
// credentialId を渡さないときは、パスキーを問わない（「バックアップのファイルで入る」。パスキーで確かめるのは passkey.js）
export function parseBackup(text, credentialId) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: 'format' };
  }
  if (!isNostrKeyInfo(data) || !HEX64.test(data.pubkey)) return { error: 'format' };
  if (credentialId !== undefined && data.credentialId.toLowerCase() !== credentialId.toLowerCase()) return { error: 'credential' };
  return { keyInfo: data };
}
