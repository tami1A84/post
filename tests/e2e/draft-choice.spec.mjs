// 書きかけの投稿を閉じるときの選択（pattern.compose、issue #34）。文字だけの投稿と返信で、保存・削除・取り消しを確かめる。
import { expect, test } from '@playwright/test';
import { enterInbox } from '../support/app-helpers.mjs';

const composeDialog = (page, name = '新規ポスト') => page.getByRole('dialog', { name, exact: true });
const bodyField = (dialog) => dialog.getByRole('textbox', { name: '本文', exact: true });
const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const choice = (page) => page.getByText('書きかけの投稿があります。');

test.describe('書きかけの投稿を閉じるときの選択', () => {
  test('新規ポスト：書きかけのまま閉じると聞かれ、下書きを保存すると下書きの箱に残る', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('書きかけの一文');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();

    await expect(choice(page)).toBeVisible();
    await expect(page.getByRole('button', { name: '下書きを保存', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '下書きを削除', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'キャンセル', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '下書きを保存', exact: true }).click();

    await expect(page.getByText('下書きに保存しました')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await page.goto('/#/box/drafts');
    await expect(page.locator('button.row--draft', { hasText: '書きかけの一文' })).toBeVisible();
  });

  test('新規ポスト：下書きを削除すると閉じて、下書きは残らない', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('捨てる一文');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '下書きを削除', exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await page.goto('/#/box/drafts');
    await expect(page.locator('button.row--draft')).toHaveCount(0);
  });

  test('キャンセル：閉じずに、書いた文字をそのまま残す', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('続きを書く');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(choice(page)).toBeVisible();
    await page.getByRole('button', { name: 'キャンセル', exact: true }).click();

    await expect(choice(page)).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(bodyField(dialog)).toHaveValue('続きを書く');
  });

  test('Esc で閉じようとしても、同じ選択が出る（何も言わずに消えない）', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('Escで閉じる');
    await page.keyboard.press('Escape');

    await expect(choice(page)).toBeVisible();
    await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog).toBeVisible();
  });

  test('返信：下書きを保存すると、返信の下書きとして残る', async ({ page, context }) => {
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const reply = composeDialog(page, '返信');
    await bodyField(reply).fill('返信の途中');
    await reply.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '下書きを保存', exact: true }).click();

    await expect(reply).toHaveCount(0);
    await page.goto('/#/box/drafts');
    await expect(page.locator('button.row--draft', { hasText: '返信の途中' })).toBeVisible();
    await expect(page.locator('button.row--draft', { hasText: '返信の下書き' })).toHaveCount(1);
  });

  test('保存した下書きを開いて閉じると、同じ選択が出る。削除すると箱から消える', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('あとで続ける');
    await composeDialog(page).getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '下書きを保存', exact: true }).click();
    await expect(composeDialog(page)).toHaveCount(0);

    await page.goto('/#/box/drafts');
    await page.locator('button.row--draft', { hasText: 'あとで続ける' }).click();
    const dialog = composeDialog(page);
    await expect(bodyField(dialog)).toHaveValue('あとで続ける');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(choice(page)).toBeVisible();
    await page.getByRole('button', { name: '下書きを削除', exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.locator('button.row--draft')).toHaveCount(0);
  });

  test('返信：下書きを削除すると閉じて、返信の下書きは残らない', async ({ page, context }) => {
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const reply = composeDialog(page, '返信');
    await bodyField(reply).fill('捨てる返信');
    await reply.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '下書きを削除', exact: true }).click();

    await expect(reply).toHaveCount(0);
    await page.goto('/#/box/drafts');
    await expect(page.locator('button.row--draft')).toHaveCount(0);
  });
});
