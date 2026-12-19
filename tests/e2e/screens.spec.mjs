// 主な画面の写真（確かめの証拠）。.scratch/shots/ に、明るい地と暗い地で撮る（.scratch は捨ててよい。コミットしない）。
// 画面が出ていることだけを確かめる。見た目の判定は、撮った画像を見て行う。
import { expect, test } from '@playwright/test';
import { connectRelay, enterInbox } from '../support/app-helpers.mjs';
import { useAuthenticator } from '../support/passkey-helpers.mjs';

const SHOTS = '.scratch/shots';

for (const scheme of ['light', 'dark']) {
  test.describe(`見た目（${scheme}）`, () => {
    test.use({ colorScheme: scheme });

    test(`はじめの画面と、既存のキーの画面（${scheme}）`, async ({ page, context }) => {
      await connectRelay(page);
      await useAuthenticator(context, page);
      await page.goto('/');
      await expect(page.getByRole('button', { name: 'パスキーで始める', exact: true })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-welcome.png` });
      await page.getByRole('button', { name: '既存のキーではじめる', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '既存のキーではじめる' })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-existing-sheet.png` });
    });

    test(`受信・読む画面・新規ポスト・シート（${scheme}）`, async ({ page, context }) => {
      await enterInbox(page, context);
      await expect(page.getByRole('link', { name: /フォローの投稿です/ })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-inbox.png` });

      await page.getByRole('link', { name: /フォローの投稿です/ }).click();
      await expect(page.locator('.reader__body')).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-reader.png` });

      await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '投稿', exact: true })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-note-menu.png` });
      await page.getByRole('dialog').getByRole('button', { name: 'やめる', exact: true }).click();

      await page.getByRole('button', { name: '返信', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '返信', exact: true })).toBeVisible();
      await page.getByRole('textbox', { name: '本文', exact: true }).fill('写真の確認です');
      await page.screenshot({ path: `${SHOTS}/${scheme}-compose.png` });
    });

    test(`受信ボックス（${scheme}）`, async ({ page, context }) => {
      await enterInbox(page, context);
      await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
      await expect(page.getByRole('heading', { name: '受信ボックス', exact: true, level: 1 })).toBeVisible();
      // ご自身の名前は、リレーから読んだあとに出る（読み終わってから撮る）
      await expect(page.locator('.account__name')).toHaveText('わたし');
      await page.screenshot({ path: `${SHOTS}/${scheme}-mailboxes.png` });
    });

    test(`鍵とセキュリティ・書き出し・リレー（${scheme}）`, async ({ page, context }) => {
      await enterInbox(page, context);
      await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
      await page.locator('.account__name').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-account-sheet.png` });
      await page.getByRole('dialog').getByRole('link', { name: '鍵とセキュリティ', exact: true }).click();
      await expect(page.getByRole('heading', { name: '鍵とセキュリティ', exact: true, level: 1 })).toBeVisible();
      // 画面の切り替え（View Transitions）が終わってから撮る
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/${scheme}-keys.png` });

      await page.getByRole('button', { name: '秘密鍵を書き出す', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '秘密鍵を書き出しますか', exact: true })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-export-warn.png` });
      await page.getByRole('button', { name: 'Face IDで確認して表示', exact: true }).click();
      await expect(page.locator('.keys-secret')).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${scheme}-export-shown.png` });
      await page.getByRole('button', { name: '閉じる', exact: true }).click();

      await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
      await page.locator('.account__name').click();
      await page.getByRole('dialog').getByRole('link', { name: 'リレー', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'リレー', exact: true, level: 1 })).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/${scheme}-relays.png` });
    });
  });
}
