// 下書きの「…」：下書きを選んで消す、すべて消す。確かめてから消し、読み直しても戻らない。
import { expect, test } from '@playwright/test';
import { enterInbox } from '../support/app-helpers.mjs';

const rows = (page) => page.locator('button.row--draft');
const press = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

async function keep(page, text) {
  await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(text);
  await page.getByRole('dialog').getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '下書きを保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test.describe('下書きの「…」', () => {
  test('選んで消し、残りの一件も消せる。「受信ボックスを編集」は出ない', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.goto('/#/box/drafts');
    await keep(page, '残す下書き');
    await keep(page, '消す下書き');
    await expect(rows(page)).toHaveCount(2);

    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: '受信ボックスを編集' })).toHaveCount(0);
    await press(page, '下書きを選んで削除');
    await page.screenshot({ path: '.scratch/shots/drafts-picker.png' });
    await page.getByRole('dialog').getByRole('button', { name: /^消す下書き/ }).click();
    await press(page, '下書きを削除');
    await expect(rows(page)).toHaveCount(1);
    await press(page, '閉じる');

    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await press(page, '下書きを削除');
    await press(page, 'やめる');
    await expect(rows(page)).toHaveText(/残す下書き/);
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await press(page, '下書きを削除');
    await press(page, '下書きを削除');
    await expect(rows(page)).toHaveCount(0);
  });

  test('すべての下書きを削除', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.goto('/#/box/drafts');
    await keep(page, '一つ目');
    await keep(page, '二つ目');
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await press(page, 'すべての下書きを削除');
    await expect(page.getByText('2件の下書きを削除します。元には戻せません。')).toBeVisible();
    await press(page, 'すべての下書きを削除');
    await expect(rows(page)).toHaveCount(0);
  });
});
