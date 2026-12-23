// アプリのアイコンを作り直す。ホーム画面とタブのアイコンは、白い地を残さず、粘土の色を端まで（オーナーの依頼、2026-12-23）。
//   .ghost/materials/app-icon-square.jpg    元の絵の粘土の地を端まで延ばした正方形
//   .ghost/materials/app-icon-maskable.jpg  同じものを引きにして、被写体を安全な円に収めたもの
// アプリの中の画面で見せる絵（icons/art-192.png）は、元の絵（icons/app-icon-source.jpg）を縮めるだけ。
// 描画は Chromium で行う（CHROMIUM_PATH で実行ファイルを指定できる）。
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const SQUARE = '.ghost/materials/app-icon-square.jpg';
const MASKABLE = '.ghost/materials/app-icon-maskable.jpg';
const SOURCE = 'icons/app-icon-source.jpg';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function render(source, size, file) {
  const uri = `data:image/jpeg;base64,${(await readFile(source)).toString('base64')}`;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    '<!doctype html><html><body style="margin:0;overflow:hidden">' +
      `<img src="${uri}" style="display:block;width:${size}px;height:${size}px">` +
      '</body></html>',
  );
  await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: size, height: size } });
  console.log(`wrote ${file} (${size}px)`);
}

// 角の丸めは iPhone のホーム画面が行うので、正方形の全面にする
await render(SQUARE, 180, 'icons/apple-touch-icon.png');
await render(SQUARE, 192, 'icons/icon-192.png');
await render(SQUARE, 512, 'icons/icon-512.png');
await render(MASKABLE, 512, 'icons/icon-maskable-512.png');
await render(SOURCE, 192, 'icons/art-192.png');

await browser.close();
