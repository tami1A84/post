// 画面の枠：ステータスバーの帯（theme-color）と、シートの枠（フォーカスの線）。
import { expect, test } from '@playwright/test';
import { enterInbox } from '../support/app-helpers.mjs';

// いまのライト／ダークに合う theme-color の値（index.html の2つのうち、使われているほう）
const themeColor = (page) =>
  page.evaluate(() => {
    const scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    return document.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`).getAttribute('content');
  });

// トークン（tokens.css）の値。いまのライト／ダークの値
const token = (page, name) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);

test.describe('画面の枠', () => {
  test('受信と受信ボックスは、帯・画面の地・文書の地が同じ白になる（ステータスバーの帯を白にそろえる）', async ({ page, context }) => {
    // 文書の地（端を引っ張ったときや、下の安全域に出る色）も、画面の地と同じ
    const rootBg = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    const screenBg = () => page.evaluate(() => getComputedStyle(document.querySelector('.screen')).backgroundColor);
    await enterInbox(page, context);
    expect(await themeColor(page)).toBe(await token(page, '--bg-plain'));
    expect(await rootBg()).toBe(await screenBg());

    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await expect(page.getByRole('heading', { name: '受信ボックス', exact: true, level: 1 })).toBeVisible();
    expect(await themeColor(page)).toBe(await token(page, '--bg-plain'));
    expect(await rootBg()).toBe(await screenBg());
    // 画面は、画面の下の端まで届く（下に別の色が出ないように）
    expect(await page.evaluate(() => document.querySelector('.screen').getBoundingClientRect().bottom >= window.innerHeight)).toBe(true);
  });

  test('表示オプションを開いても、シートの枠に線は出ない（フォーカスの線を含む）', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    const popover = page.locator('dialog.sheet--popover');
    await expect(popover).toBeVisible();
    // キーボードで操作したあとに、シートそのものにフォーカスが来た状態（フォーカスの線が出る状態）で確かめる
    await page.keyboard.press('Tab');
    await popover.evaluate((node) => node.focus());
    expect(await popover.evaluate((node) => node.matches(':focus-visible'))).toBe(true);
    await expect(popover).toHaveCSS('outline-style', 'none');
    await expect(popover).toHaveCSS('border-top-style', 'none');
  });
});
