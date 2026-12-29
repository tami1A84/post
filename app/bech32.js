// NIP-19 の bech32 を、外部ライブラリなしで扱う（BIP-173）。
// npub・nsec（鍵）、note・nevent（投稿）、nprofile（人）、naddr（長文記事などの住所）を読み書きする。nevent・nprofile・naddr は TLV なので、長さは BIP-173 の 90 字を超えうる。
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_LENGTH = 2000;
const TLV_SPECIAL = 0;
const TLV_RELAY = 1;
const TLV_AUTHOR = 2;
const TLV_KIND = 3;

function polymod(values) {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= GENERATORS[i];
    }
  }
  return chk;
}

function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function createChecksum(hrp, data) {
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const out = [];
  for (let p = 0; p < 6; p++) out.push((mod >>> (5 * (5 - p))) & 31);
  return out;
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxValue = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;
  for (const value of data) {
    if (value < 0 || value >> fromBits !== 0) throw new Error('bech32: 値が範囲外です');
    acc = ((acc << fromBits) | value) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxValue);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxValue);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxValue) !== 0) {
    throw new Error('bech32: パディングが不正です');
  }
  return out;
}

function encodeBech32(hrp, bytes) {
  const data = convertBits(bytes, 8, 5, true);
  return `${hrp}1${[...data, ...createChecksum(hrp, data)].map((d) => CHARSET[d]).join('')}`;
}

function decodeBech32(text) {
  const raw = String(text ?? '');
  if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) throw new Error('bech32: 大文字と小文字が混ざっています');
  const str = raw.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length || str.length > MAX_LENGTH) throw new Error('bech32: 形式が不正です');
  const hrp = str.slice(0, pos);
  const data = [];
  for (const ch of str.slice(pos + 1)) {
    const value = CHARSET.indexOf(ch);
    if (value === -1) throw new Error('bech32: 使えない文字があります');
    data.push(value);
  }
  if (polymod([...hrpExpand(hrp), ...data]) !== 1) throw new Error('bech32: チェックサムが合いません');
  return { hrp, data: data.slice(0, -6) };
}

const bytesOfHex = (hex) => {
  if (!HEX64.test(hex)) throw new Error('形式が不正です');
  const bytes = [];
  for (let i = 0; i < 64; i += 2) bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  return bytes;
};
const hexOfBytes = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');

function hexFromTyped(text, hrp) {
  const { hrp: found, data } = decodeBech32(text);
  if (found !== hrp) throw new Error(`${hrp} ではありません`);
  const bytes = convertBits(data, 5, 8, false);
  if (bytes.length !== 32) throw new Error(`${hrp} の長さが不正です`);
  return hexOfBytes(bytes);
}

export function npubFromHex(hex) {
  return encodeBech32('npub', bytesOfHex(hex));
}

export function hexFromNpub(npub) {
  return hexFromTyped(npub, 'npub');
}

// 秘密鍵（16進）を nsec にする。取り込みの読み（secret.js）と、テストで使う
export function nsecFromHex(hex) {
  return encodeBech32('nsec', bytesOfHex(hex));
}

export function hexFromNsec(nsec) {
  return hexFromTyped(nsec, 'nsec');
}

export function noteFromHex(hex) {
  return encodeBech32('note', bytesOfHex(hex));
}

const tlv = (type, value) => [type, value.length, ...value];
const utf8Bytes = (text) => [...new TextEncoder().encode(text)];
const kindBytes = (kind) => [(kind >>> 24) & 255, (kind >>> 16) & 255, (kind >>> 8) & 255, kind & 255];

// 投稿の場所（nevent）。relays・author・kind は分かるときだけ付ける（NIP-19）
export function neventFromHex(id, { relays = [], author, kind } = {}) {
  const parts = [...tlv(TLV_SPECIAL, bytesOfHex(id))];
  for (const relay of relays.slice(0, 4)) parts.push(...tlv(TLV_RELAY, utf8Bytes(relay)));
  if (author !== undefined) parts.push(...tlv(TLV_AUTHOR, bytesOfHex(author)));
  if (kind !== undefined) parts.push(...tlv(TLV_KIND, kindBytes(kind)));
  return encodeBech32('nevent', parts);
}

// 置き換えられるイベントの住所（naddr）。identifier は d タグの値（UTF-8 で 255 バイトまで。NIP-19）
export function naddrFrom({ identifier, author, kind, relays = [] }) {
  const name = utf8Bytes(identifier);
  if (name.length > 255) throw new Error('naddr: d タグが長すぎます');
  const parts = [...tlv(TLV_SPECIAL, name)];
  for (const relay of relays.slice(0, 4)) parts.push(...tlv(TLV_RELAY, utf8Bytes(relay)));
  parts.push(...tlv(TLV_AUTHOR, bytesOfHex(author)), ...tlv(TLV_KIND, kindBytes(kind)));
  return encodeBech32('naddr', parts);
}

export function nprofileFromHex(pubkey, { relays = [] } = {}) {
  const parts = [...tlv(TLV_SPECIAL, bytesOfHex(pubkey))];
  for (const relay of relays.slice(0, 4)) parts.push(...tlv(TLV_RELAY, utf8Bytes(relay)));
  return encodeBech32('nprofile', parts);
}

// 文字列（npub、note、nevent、nprofile、naddr）を読む。戻り値は { type, hex, relays, author, kind }（naddr は hex が空で、identifier＝d タグの値が付く）。読めなければ例外を投げる
export function decodeEntity(text) {
  const { hrp, data } = decodeBech32(text);
  const bytes = convertBits(data, 5, 8, false);
  if (hrp === 'npub' || hrp === 'note') {
    if (bytes.length !== 32) throw new Error(`${hrp} の長さが不正です`);
    return { type: hrp, hex: hexOfBytes(bytes), relays: [], author: undefined, kind: undefined };
  }
  if (hrp !== 'nevent' && hrp !== 'nprofile' && hrp !== 'naddr') throw new Error('知らない形式です');
  const entity = { type: hrp, hex: '', relays: [], author: undefined, kind: undefined };
  const isAddress = hrp === 'naddr'; // naddr の 0 番は、id ではなく d タグの値（UTF-8。空もある）
  let index = 0;
  while (index < bytes.length) {
    const type = bytes[index];
    const length = bytes[index + 1];
    const value = bytes.slice(index + 2, index + 2 + length);
    if (length === undefined || value.length !== length) throw new Error('TLV の長さが不正です');
    index += 2 + length;
    if (type === TLV_SPECIAL && isAddress) entity.identifier ??= new TextDecoder().decode(new Uint8Array(value));
    else if (type === TLV_SPECIAL && !entity.hex && length === 32) entity.hex = hexOfBytes(value);
    else if (type === TLV_RELAY) entity.relays.push(String.fromCharCode(...value));
    else if (type === TLV_AUTHOR && length === 32 && entity.author === undefined) entity.author = hexOfBytes(value);
    else if (type === TLV_KIND && length === 4) entity.kind = (value[0] << 24) | (value[1] << 16) | (value[2] << 8) | value[3];
  }
  if (isAddress) {
    if (entity.identifier === undefined || entity.author === undefined || entity.kind === undefined) throw new Error('naddr の中身が足りません');
  } else if (!entity.hex) throw new Error('ID がありません');
  return entity;
}
