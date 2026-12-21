// パスキーを新しく作ってよい場所（flow.signin）。
// 本番のドメインは www.npost.xyz（オーナーの依頼、2026-12-20）。npost.xyz は www へ転送する（Vercel）。
// このドメインで作ったパスキーは、別のドメインでは使えない（rpId はホスト名に結びつく）。
//
// atwig.xyz への引っ越し（オーナーの決定、2026-12-21。連絡先 issue #20）：
// 4つのアプリ（連絡先・メッセージ・ポスト・リレー）を atwig.xyz のサブドメインにまとめ、パスキーを atwig.xyz の1つにする。
// post.atwig.xyz で動くときだけ rpId を atwig.xyz にする。www.npost.xyz での動きは変えない（rpId はホスト名のまま）。
export const PRODUCTION_HOST = 'www.npost.xyz';
const DEVELOPMENT_HOSTS = ['localhost'];

export const FAMILY_DOMAIN = 'atwig.xyz';
export const FAMILY_HOST = 'post.atwig.xyz';

export function onFamilyDomain(hostname) {
  return hostname === FAMILY_HOST;
}

// パスキーの rpId。post.atwig.xyz では atwig.xyz（4つのアプリで共通）。ほかはホスト名のまま
export function rpIdFor(hostname) {
  return onFamilyDomain(hostname) ? FAMILY_DOMAIN : hostname;
}

export function canCreatePasskey(hostname) {
  return (PRODUCTION_HOST !== null && hostname === PRODUCTION_HOST) || onFamilyDomain(hostname) || DEVELOPMENT_HOSTS.includes(hostname);
}
