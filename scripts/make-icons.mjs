// アプリのアイコンを作り直す：icons/app-icon-source.jpg（原本。.ghost/materials から複製。描き直さない）から、各サイズのPNG。
// 描画は Chromium で行う（CHROMIUM_PATH で実行ファイルを指定できる）。
// 角の丸めは iPhone のホーム画面が行うので、書き出すのは正方形の全面。maskable は、安全な円の中に封筒が収まるよう、
// 原本を80%に縮めて白い地の中央に置く（foundation.* の platform.safari「アプリアイコン」）。
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const SOURCE = 'icons/app-icon-source.jpg';
const BACKGROUND = '#FFFFFF'; // 原本の地の色（白。透過にしない）
const MASKABLE_SCALE = 0.8;

const source = await readFile(SOURCE);
const uri = `data:image/jpeg;base64,${source.toString('base64')}`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function render(size, file, scale = 1) {
  const inner = Math.round(size * scale);
  const offset = Math.round((size - inner) / 2);
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;overflow:hidden;background:${BACKGROUND}">` +
      `<img src="${uri}" style="position:absolute;left:${offset}px;top:${offset}px;width:${inner}px;height:${inner}px">` +
      '</body></html>',
  );
  await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: size, height: size } });
  console.log(`wrote ${file} (${size}px)`);
}

await render(180, 'icons/apple-touch-icon.png');
await render(192, 'icons/icon-192.png');
await render(512, 'icons/icon-512.png');
await render(512, 'icons/icon-maskable-512.png', MASKABLE_SCALE);

await browser.close();
