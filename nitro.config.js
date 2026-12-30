// 本番（Vercel）の組み立て。画面は今までどおりの静的なファイルで、予約の窓口（server/）と待つ仕事（workflows/）だけを足す。
// 配るのは .public/（scripts/build-public.mjs が、配ってよいものだけを写す）。
import { defineConfig } from 'nitro';
import { HERE_HEADERS, PAGE_HEADERS } from './server/lib/page-headers.js';

export default defineConfig({
  serverDir: './server',
  modules: ['workflow/nitro'],
  publicAssets: [{ dir: '.public', baseURL: '/' }],
  renderer: false,
  routeRules: {
    '/': { headers: PAGE_HEADERS },
    '/index.html': { headers: PAGE_HEADERS },
    '/here.html': { headers: HERE_HEADERS },
  },
  // 東京（hnd1）で動かす。yabu.me など日本のリレーは、日本の外からの書き込みを受け付けない。初期値はアメリカ（iad1）で、
  // そこから送ると、予約した投稿が出ない
  vercel: { functions: { regions: ['hnd1'] } },
});
