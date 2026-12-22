// はじめて使うとき：はじめの画面、パスキーで始める、秘密鍵の取り込み、ログアウト、パスキーでの入り直し。
import { expect, test } from '@playwright/test';
import { ME_SECRET_HEX, connectRelay, importAccount } from '../support/app-helpers.mjs';
import { forgetThisDevice, keyInfoOf, trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';

const startButton = (page) => page.getByRole('button', { name: 'パスキーで始める', exact: true });
const existingButton = (page) => page.getByRole('button', { name: '既存のキーではじめる', exact: true });
const inboxHeading = (page) => page.getByRole('heading', { name: '受信', exact: true, level: 1 });

// アカウントの見出しを開き、シートに出る npub の短い形を読む（閉じて、受信ボックスに残る）
async function accountNpub(page) {
  await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
  await page.locator('.account__name').click();
  const dialog = page.getByRole('dialog');
  const npub = await dialog.locator('.sheet__text').first().innerText();
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  return npub;
}

test.describe('はじめて使うとき', () => {
  test('はじめの画面には、ボタンが二つだけある', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'ポスト', exact: true, level: 1 })).toBeVisible();
    await expect(startButton(page)).toBeVisible();
    await expect(existingButton(page)).toBeVisible();
    await expect(page.locator('#app button')).toHaveCount(2);
    expect(errors).toEqual([]);
  });

  test('既存のキーではじめると、パスキー・バックアップのファイル・秘密鍵の道が出る', async ({ page }) => {
    await page.goto('/');
    await existingButton(page).click();
    const sheet = page.getByRole('dialog', { name: '既存のキーではじめる' });
    await expect(sheet.getByRole('button', { name: 'パスキーでサインイン', exact: true })).toBeVisible();
    await expect(sheet.getByText('バックアップのファイルで入る', { exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: '秘密鍵を取り込む', exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'やめる', exact: true })).toBeVisible();
  });

  test('パスキーで始めると、空の受信に入り、鍵はこの端末に残る', async ({ page, context }) => {
    const errors = trackErrors(page);
    await connectRelay(page);
    await useAuthenticator(context, page);
    await page.goto('/');
    await expect(startButton(page)).toBeEnabled();
    await startButton(page).click();
    await expect(inboxHeading(page)).toBeVisible();
    await expect(page.getByText('フォローしている人の投稿と、あなた宛ての返信がここに届きます')).toBeVisible();
    expect(await keyInfoOf(page)).not.toBeNull();
    expect(errors).toEqual([]);
  });

  test('秘密鍵を取り込むと、バックアップを保存してから受信に入る。再読み込みしても入ったまま', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.reload();
    await expect(inboxHeading(page)).toBeVisible();
  });

  test('バックアップを保存するまで、取り込みは完了できない', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await page.goto('/');
    await existingButton(page).click();
    await page.getByRole('button', { name: '秘密鍵を取り込む', exact: true }).click();
    await page.getByRole('textbox', { name: '秘密鍵', exact: true }).fill(ME_SECRET_HEX);
    await page.getByRole('button', { name: '取り込む', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'バックアップを保存' })).toBeVisible();
    await expect(page.getByRole('button', { name: '完了', exact: true })).toBeDisabled();
  });

  test('名前のないアカウントは、見出しに npub を出さず「ユーザー名」と出す', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await page.goto('/');
    await startButton(page).click();
    await expect(inboxHeading(page)).toBeVisible();
    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await expect(page.locator('.account__name')).toHaveText('ユーザー名');
  });

  test('ログアウトすると、はじめの画面に戻り、この端末の鍵は消える', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await page.locator('.account__name').click();
    // アカウントの一覧 →「鍵とセキュリティ」→「この端末からログアウト」→ 確認のシートの「ログアウト」
    await page.getByRole('dialog').getByRole('link', { name: '鍵とセキュリティ', exact: true }).click();
    await page.getByRole('button', { name: 'この端末からログアウト', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(startButton(page)).toBeVisible();
    expect(await keyInfoOf(page)).toBeNull();
  });

  test('パスキーで作ったアカウントは、この端末の記録を消しても、同じパスキーで開ける', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await page.goto('/');
    await startButton(page).click();
    await expect(inboxHeading(page)).toBeVisible();
    const before = await accountNpub(page);

    await forgetThisDevice(page);
    await page.reload();
    await existingButton(page).click();
    await page.getByRole('button', { name: 'パスキーでサインイン', exact: true }).click();
    // この端末にない鍵：「このパスキーの鍵で始める」は、確認してから開く（4つのアプリで同じ）
    const sheet = page.getByRole('dialog', { name: '既存のキーではじめる' });
    await expect(sheet.getByText('この端末には、このパスキーの鍵の情報がありません。', { exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: 'このパスキーの鍵で始める', exact: true }).click();
    await expect(sheet.getByText('以前、別の鍵を取り込んで使っていた場合は、別のアカウントになります。', { exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: '始める', exact: true }).click();
    await expect(inboxHeading(page)).toBeVisible();
    expect(await accountNpub(page)).toBe(before);
  });
});
