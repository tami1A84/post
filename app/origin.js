// パスキーを新しく作ってよい場所（flow.signin）。
// 一旦（オーナーの依頼、2026-12-20）：Vercel のドメインでも作れるようにする。本番のドメインが決まったら、ここを差し替える（ガイド：本番のドメインは人間に確認する）。
// このドメインで作ったパスキーは、別のドメインでは使えない（rpId はホスト名に結びつく）。
export const PRODUCTION_HOST = 'post-azure-iota.vercel.app';
const DEVELOPMENT_HOSTS = ['localhost'];

export function canCreatePasskey(hostname) {
  return (PRODUCTION_HOST !== null && hostname === PRODUCTION_HOST) || DEVELOPMENT_HOSTS.includes(hostname);
}
