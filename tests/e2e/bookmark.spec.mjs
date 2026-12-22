// ブックマーク（issue #21）：フォローしていない人の投稿をブックマークしても、その人の名前と写真が出る。写真の読み込みに失敗しても、あとで読み直して写真に替わる。
import { expect, test } from '@playwright/test';
import { BOB, ME, connectRelay, importAccount } from '../support/app-helpers.mjs';
import { signed } from '../support/signing.mjs';
import { useAuthenticator } from '../support/passkey-helpers.mjs';

// 1x1 の PNG（写真の代わり）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PICTURE = 'https://pics.example/bob.png';

const savedRow = (page) => page.locator('.row', { hasText: 'ブックマークの投稿です' });

// ボブの投稿を、ご自身がブックマークしている。ボブの名前と写真（kind:0）もある。follow のときは、ご自身がボブをフォローしている
function savedEvents({ follow = false } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const note = signed(BOB.sk, { content: 'ブックマークの投稿です', created_at: now - 3600 });
  const bookmarks = signed(ME.sk, { kind: 10003, tags: [['e', note.id]], created_at: now - 600 });
  const profile = signed(BOB.sk, { kind: 0, content: JSON.stringify({ name: 'ボブ', picture: PICTURE }), created_at: now - 60 });
  const events = [note, bookmarks, profile];
  if (follow) events.push(signed(ME.sk, { kind: 3, tags: [['p', BOB.pubkey]], created_at: now - 900 }));
  return events;
}

test.describe('ブックマーク', () => {
  test('フォローしていない人の投稿をブックマークすると、その人の名前が出る。写真は読み込まず頭文字の丸（foundation.family）', async ({ page, context }) => {
    await connectRelay(page, savedEvents());
    await page.route('https://pics.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.goto('/#/box/bookmarks');
    await expect(savedRow(page)).toContainText('ボブ');
    await expect(savedRow(page).locator('.avatar--fallback')).toBeVisible();
    await expect(savedRow(page).locator('img.avatar')).toHaveCount(0);
  });

  test('フォローしている人の投稿のブックマークには、その人の写真が出る', async ({ page, context }) => {
    await connectRelay(page, savedEvents({ follow: true }));
    await page.route('https://pics.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    await expect(page.locator('.status', { hasText: 'アップデート' })).toBeVisible();
    await page.goto('/#/box/bookmarks');
    await expect(savedRow(page).locator('img.avatar')).toHaveAttribute('src', PICTURE, { timeout: 15_000 });
  });

  test('写真の読み込みに失敗しても、あとで読み直して写真に替わる', async ({ page, context }) => {
    await connectRelay(page, savedEvents({ follow: true }));
    let failing = true;
    await page.route('https://pics.example/**', (route) => (failing ? route.abort() : route.fulfill({ status: 200, contentType: 'image/png', body: PNG })));
    await useAuthenticator(context, page);
    await importAccount(page);
    // 同期が終わってから開く（同期のあとの描き直しで、読み直されないように）
    await expect(page.locator('.status', { hasText: 'アップデート' })).toBeVisible();
    await page.goto('/#/box/bookmarks');
    await expect(savedRow(page).locator('.avatar--fallback')).toBeVisible();
    failing = false;
    // 描き直しを待たず、読み直しで写真に替わる（最初の読み直しは5秒あと）
    await expect(savedRow(page).locator('img.avatar')).toHaveAttribute('src', PICTURE, { timeout: 15_000 });
  });
});
