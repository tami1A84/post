// 記事：新規ポストの長押しから開いて、タイトルと本文を書いて送る。送信済みから記事のページを開ける。下書きは、記事のまま続きを書ける。
import { expect, test } from '@playwright/test';
import { ME, enterInbox } from '../support/app-helpers.mjs';
import { signed } from '../support/signing.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';

const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByRole('textbox', { name, exact: true });

async function openArticle(page) {
  await button(page, '新規ポスト').click({ delay: 700 }); // 長押し
  await button(dialog(page, '新規ポスト'), '記事').click();
  const sheet = dialog(page, '記事');
  await expect(sheet).toBeVisible();
  return sheet;
}

test.describe('記事を書く', () => {
  test('ふつうに押すと短い投稿。長く押すと、離してもメニューが残り、短い投稿は開かない。右クリックでも出る', async ({ page, context }) => {
    await enterInbox(page, context);
    const menu = button(dialog(page, '新規ポスト'), '記事');
    await button(page, '新規ポスト').click();
    await expect(field(dialog(page, '新規ポスト'), '本文')).toBeVisible();
    await expect(menu).toHaveCount(0);
    await button(dialog(page, '新規ポスト'), '閉じる').click();
    await button(page, '新規ポスト').click({ delay: 700 });
    await expect(menu).toBeVisible();
    await expect(field(dialog(page, '新規ポスト'), '本文')).toHaveCount(0);
    await page.screenshot({ path: '.scratch/shots/compose-menu.png' });
    await page.mouse.click(10, 10);
    await expect(menu).toHaveCount(0);
    await button(page, '新規ポスト').click({ button: 'right' });
    await expect(menu).toBeVisible();
  });

  test('タイトルと本文がそろうと送れて、送信済みから記事のページを開ける。短い投稿は送らない', async ({ page, context }) => {
    const errors = trackErrors(page);
    const { relay } = await enterInbox(page, context);
    const sheet = await openArticle(page);
    await expect(field(sheet, 'タイトル')).toBeFocused();
    await expect(button(sheet, '日時を決めて送る')).toHaveCount(0);
    await field(sheet, 'タイトル').fill('秋の畑');
    await expect(button(sheet, '送信')).toBeDisabled();
    await field(sheet, 'タイトル').press('Enter');
    await expect(field(sheet, '本文')).toBeFocused();
    await field(sheet, '本文').fill('## 収穫\n\n大根を抜いた');
    await page.screenshot({ path: '.scratch/shots/article-compose.png' });
    const before = relay.published.length;
    await button(sheet, '送信').click();
    await expect(sheet).toBeHidden();

    await expect.poll(() => relay.published.length).toBeGreaterThan(before);
    const fresh = relay.published.slice(before);
    expect(new Set(fresh.map((event) => event.kind))).toEqual(new Set([30023]));
    expect(fresh[0].pubkey).toBe(ME.pubkey);
    expect(fresh[0].content).toBe('## 収穫\n\n大根を抜いた');

    await page.goto('/#/box/sent');
    await expect(page.locator('a.row', { hasText: '秋の畑' })).toHaveAttribute('href', /\/a\/naddr1/);
    await page.screenshot({ path: '.scratch/shots/article-sent.png' });
    expect(errors).toEqual([]);
  });

  test('下書きは記事のまま残り、続きを開くとタイトルも本文も戻る', async ({ page, context }) => {
    await enterInbox(page, context);
    const sheet = await openArticle(page);
    await field(sheet, 'タイトル').fill('書きかけの題');
    await button(sheet, '閉じる').click();
    await button(page, '下書きを保存').click();
    await page.goto('/#/box/drafts');
    await page.locator('button.row--draft', { hasText: '記事の下書き' }).click();
    await expect(field(dialog(page, '記事'), 'タイトル')).toHaveValue('書きかけの題');
  });

  test('公開した記事を、送信済みの長押しから直す。何も直さなければ、そのまま閉じる', async ({ page, context }) => {
    const mine = signed(ME.sk, { kind: 30023, tags: [['d', 'field'], ['title', '秋の畑'], ['t', '畑']], content: '大根を抜いた', created_at: Math.floor(Date.now() / 1000) - 600 });
    const { relay } = await enterInbox(page, context, { extra: [mine] });
    await page.goto('/#/box/sent');
    const row = page.locator('a.row', { hasText: '秋の畑' });
    const open = async () => {
      await row.click({ delay: 700 });
      await button(dialog(page, '記事'), '記事を直す').click();
      return dialog(page, '記事を直す');
    };
    const sheet = await open();
    await expect(field(sheet, '本文')).toHaveValue('大根を抜いた');
    await button(sheet, '閉じる').click();
    await expect(sheet).toBeHidden();
    await open();
    await field(sheet, '本文').fill('大根を抜いた。蕪も抜いた');
    await page.screenshot({ path: '.scratch/shots/article-edit.png' });
    await button(sheet, '送信').click();
    await expect(sheet).toBeHidden();
    const [saved] = relay.published.filter((event) => event.kind === 30023);
    expect(saved.content).toBe('大根を抜いた。蕪も抜いた');
    expect(saved.tags).toContainEqual(['d', 'field']);
    expect(saved.tags).toContainEqual(['t', '畑']);
  });

  test('編集とプレビューを切り替えられる。戻ると続きから打てて、プレビューからも公開できる', async ({ page, context }) => {
    const errors = trackErrors(page);
    const { relay } = await enterInbox(page, context);
    const sheet = await openArticle(page);
    await field(sheet, 'タイトル').fill('秋の畑');
    await field(sheet, '本文').fill('## 収穫\n\n[畑](https://example.com/)の大根<script>window.top.hacked = 1</script>');
    await field(sheet, '本文').evaluate((area) => area.setSelectionRange(3, 3));
    const before = relay.published.length;
    await button(sheet, 'プレビュー').click();
    const inside = page.frameLocator('iframe[title="記事のプレビュー"]');
    await expect(inside.getByRole('heading', { name: '秋の畑' })).toBeVisible();
    await expect(inside.getByRole('heading', { name: '収穫' })).toBeVisible();
    await expect(inside.locator('a[href], script')).toHaveCount(0);
    await expect(field(sheet, '本文')).toBeHidden();
    await page.screenshot({ path: '.scratch/shots/article-preview.png' });
    expect(relay.published.length).toBe(before);
    await button(sheet, '編集').click();
    await expect(field(sheet, '本文')).toBeFocused();
    await page.keyboard.type('秋の');
    await expect(field(sheet, '本文')).toHaveValue(/^## 秋の収穫/);
    await button(sheet, 'プレビュー').click();
    await expect(inside.getByRole('heading', { name: '秋の収穫' })).toBeVisible();
    await button(sheet, '送信').click();
    await expect(sheet).toBeHidden();
    await expect.poll(() => relay.published.slice(before).map((event) => event.kind)).toContain(30023);
    expect(await page.evaluate(() => window.hacked)).toBeUndefined();
    expect(errors).toEqual([]);
  });

  test('長い本文の途中を直しても、直している所から離れない', async ({ page, context }) => {
    await enterInbox(page, context);
    const sheet = await openArticle(page);
    const body = field(sheet, '本文');
    await body.fill(Array.from({ length: 80 }, (_, i) => `${i + 1}行め`).join('\n'));
    const pane = sheet.locator('.compose__page');
    await body.evaluate((area) => {
      area.focus();
      area.setSelectionRange(3, 3);
    });
    await pane.evaluate((node) => (node.scrollTop = 0));
    await page.keyboard.type('a');
    const height = await pane.evaluate((node) => node.clientHeight);
    expect(await pane.evaluate((node) => node.scrollTop)).toBeLessThan(height);
  });
});
