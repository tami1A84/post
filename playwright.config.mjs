import { defineConfig, devices } from '@playwright/test';

// 実行ファイルは CHROMIUM_PATH で指定できる（未指定なら Playwright 同梱のもの）。
// WebKit は、このホストでは起動できない（共有ライブラリ不足）ので、ここでは使わない（Safari の確認は実機）。
const iphone = devices['iPhone 15'];
const executablePath = process.env.CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    // パスキーは https か localhost でだけ動く（IPアドレスの場所では作れない）。Chromium では localhost を使う
    baseURL: 'http://localhost:4173',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/serve.mjs',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: 'iphone',
      // 375px の確認は、下の iphone-12-mini で行う（二度は回さない）
      grepInvert: /横にはみ出さない/,
      use: {
        browserName: 'chromium',
        viewport: iphone.viewport,
        deviceScaleFactor: iphone.deviceScaleFactor,
        isMobile: true,
        hasTouch: true,
        launchOptions: { executablePath },
      },
    },
    {
      // iPhone 12 mini（375×812）。はみ出しとアクションの並びだけを見る
      name: 'iphone-12-mini',
      grep: /横にはみ出さない/,
      use: {
        browserName: 'chromium',
        viewport: { width: 375, height: 812 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        launchOptions: { executablePath },
      },
    },
  ],
});
