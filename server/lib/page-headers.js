// 画面のページ（/）のヘッダー。nitro.config.js の routeRules で付ける。読み込めるもの、つなげる先、枠に入れる相手を決める（ほかの @twig のアプリの vercel.json と同じ形）。
// 写真・動画・ZAP・NIP-05・Blossom は https、リレーは wss。frame-src の about: は、記事のプレビュー（app/screens/article-preview.js の srcdoc の枠）のため。
// 記事のページ（/a/<naddr>）のヘッダーは、article-page.js が自分で付ける
const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' wss: https:; frame-src 'self' about:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// 隅のゴーストの中に置かれる取り次ぎのページ（here.html）。ゴーストだけが枠に入れられる
const HERE_CSP = "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://ghost.atwig.xyz";
// referrer は same-origin：外のサイトには渡さず、自分の予約の窓口（server/lib/schedule-request.js の isOwnOrigin）には、送り元（Origin）が今までどおり届く
const headers = (csp) => ({ 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' });

export const PAGE_HEADERS = headers(PAGE_CSP);
export const HERE_HEADERS = headers(HERE_CSP);
