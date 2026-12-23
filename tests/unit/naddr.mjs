// NIP-19 の naddr を、テスト側で組み立てる（アプリは読むだけで、作らない）
export function naddr(identifier, { author, kind = 30023, relays = [] } = {}) {
  const tlv = (type, bytes) => [type, bytes.length, ...bytes];
  const bytes = [
    ...tlv(0, [...new TextEncoder().encode(identifier)]),
    ...relays.flatMap((relay) => tlv(1, [...new TextEncoder().encode(relay)])),
    ...tlv(2, [...Buffer.from(author, 'hex')]),
    ...tlv(3, [(kind >>> 24) & 255, (kind >>> 16) & 255, (kind >>> 8) & 255, kind & 255]),
  ];
  const charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const data = [];
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = ((acc << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >>> bits) & 31);
    }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const hrp = 'naddr';
  const polymod = (values) =>
    values.reduce((chk, value) => {
      const top = chk >>> 25;
      let next = ((chk & 0x1ffffff) << 5) ^ value;
      [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => {
        if ((top >>> i) & 1) next ^= g;
      });
      return next;
    }, 1);
  const expanded = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expanded, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((p) => (mod >>> (5 * (5 - p))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => charset[d]).join('')}`;
}
