// パスキーを新しく作ってよい場所（flow.signin）。
// 本番のドメインは、まだ人間に確認していないので空（null）にしてある。決まるまで、パスキーは localhost（開発とテスト）でだけ作れる。
// 本番のドメインが決まったら、PRODUCTION_HOST に書く（ガイド：本番のドメインは人間に確認する）。
export const PRODUCTION_HOST = null;
const DEVELOPMENT_HOSTS = ['localhost'];

export function canCreatePasskey(hostname) {
  return (PRODUCTION_HOST !== null && hostname === PRODUCTION_HOST) || DEVELOPMENT_HOSTS.includes(hostname);
}
