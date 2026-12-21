// base64 の変換（NIP-04 と NIP-44 の暗号文に使う）。形が違う文字列は atob が例外にする（呼び出し側で捨てる）
export function toBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(text) {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}
