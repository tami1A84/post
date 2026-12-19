// 受信ボックスの編集：箱の並びは、つまみをドラッグして決める（上下キーでも一つずつ動く）。並びは端末に残る。
import { expect, test } from '@playwright/test';
import { enterInbox } from '../support/app-helpers.mjs';

const sheet = (page) => page.getByRole('dialog');
const row = (page, id) => sheet(page).locator(`[data-box="${id}"]`);
const grip = (page, id) => sheet(page).locator(`[data-grip="${id}"]`);
const orderOfRows = (page) => sheet(page).locator('.box-row').evaluateAll((rows) => rows.map((node) => node.dataset.box));

async function openBoxes(page) {
  await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
  await page.getByRole('button', { name: '受信ボックスを編集', exact: true }).click();
  await expect(grip(page, 'drafts')).toBeVisible();
}

test.describe('受信ボックスの編集', () => {
  test('つまみをドラッグすると、箱の並びが変わり、閉じても残る', async ({ page, context }) => {
    await enterInbox(page, context);
    await openBoxes(page);
    await expect(grip(page, 'inbox')).toHaveCount(0);
    await page.screenshot({ path: '.scratch/shots/box-order-sheet.png' });

    const handle = await grip(page, 'drafts').boundingBox();
    const target = await row(page, 'sent').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, target.y + 4, { steps: 12 });
    await page.mouse.up();

    const ids = await orderOfRows(page);
    expect(ids.indexOf('drafts')).toBeLessThan(ids.indexOf('sent'));

    await sheet(page).getByRole('button', { name: '完了', exact: true }).click();
    const titles = await page.locator('.cell__title').allInnerTexts();
    expect(titles.indexOf('下書き')).toBeLessThan(titles.indexOf('送信済み'));
  });

  test('つまみにフォーカスして上下キーで動かせ、フォーカスは同じつまみに残る', async ({ page, context }) => {
    await enterInbox(page, context);
    await openBoxes(page);
    await grip(page, 'mutes').focus();
    await page.keyboard.press('ArrowUp');
    await expect(grip(page, 'mutes')).toBeFocused();
    const ids = await orderOfRows(page);
    expect(ids.indexOf('mutes')).toBeLessThan(ids.indexOf('bookmarks'));
  });
});
