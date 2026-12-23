// 本番（Vercel）の組み立て。画面は今までどおりの静的なファイルで、予約の窓口（server/）と待つ仕事（workflows/）だけを足す。
// 配るのは .public/（scripts/build-public.mjs が、配ってよいものだけを写す）。
import { defineConfig } from 'nitro';

export default defineConfig({
  serverDir: './server',
  modules: ['workflow/nitro'],
  publicAssets: [{ dir: '.public', baseURL: '/' }],
  renderer: false,
});
