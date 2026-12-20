// パスキーを新しく作ってよい場所（flow.signin）。
// 本番のドメインは www.npost.xyz（オーナーの依頼、2026-12-20）。npost.xyz は www へ転送する（Vercel）。
// このドメインで作ったパスキーは、別のドメインでは使えない（rpId はホスト名に結びつく）。
export const PRODUCTION_HOST = 'www.npost.xyz';
const DEVELOPMENT_HOSTS = ['localhost'];

export function canCreatePasskey(hostname) {
  return (PRODUCTION_HOST !== null && hostname === PRODUCTION_HOST) || DEVELOPMENT_HOSTS.includes(hostname);
}
