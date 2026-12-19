// 受信：フォローの投稿、あなた宛て、リアクションが混ざって並ぶ。自分の投稿は入らない。フィルター・検索・読む画面。
import { expect, test } from '@playwright/test';
import { enterInbox } from '../support/app-helpers.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';
import { stubRelays } from '../support/relay-mock.mjs';

const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const mention = (page) => page.getByRole('link', { name: /あなたへのメンションです/ });
const reactionRow = (page) => page.locator('.row--reaction');

test.describe('受信', () => {
  test('フォローの投稿・あなた宛て・リアクションが並ぶ。自分の投稿は入らない', async ({ page, context }) => {
    const errors = trackErrors(page);
    await enterInbox(page, context);
    await expect(followsNote(page)).toBeVisible();
    await expect(mention(page).getByLabel('メンション')).toBeAttached();
    await expect(reactionRow(page)).toContainText('ボブ');
    // 自分の投稿は、行としては入らない（リアクションの行には、その投稿の引用として出る）
    await expect(page.locator('.row:not(.row--reaction)', { hasText: 'わたしの投稿です' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('フィルターで、あなた宛てとリアクションだけに絞れる', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('tab', { name: 'あなた宛て', exact: true }).click();
    await expect(followsNote(page)).toHaveCount(0);
    await expect(mention(page)).toBeVisible();
    await page.getByRole('tab', { name: 'リアクション', exact: true }).click();
    await expect(mention(page)).toHaveCount(0);
    await expect(reactionRow(page)).toHaveCount(1);
  });

  test('検索で、本文から絞れる', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('searchbox', { name: '受信を検索' }).fill('メンション');
    await expect(followsNote(page)).toHaveCount(0);
    await expect(mention(page)).toBeVisible();
  });

  test('投稿を開くと、本文と差出人が出る。戻ると受信に戻る', async ({ page, context }) => {
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toHaveText('フォローの投稿です');
    await expect(page.locator('.from__name')).toHaveText('ボブ');
    await page.getByRole('link', { name: '受信', exact: true }).click();
    await expect(page.getByRole('heading', { name: '受信', exact: true, level: 1 })).toBeVisible();
  });

  test('リアクションの行を開くと、リアクションされた投稿が開く', async ({ page, context }) => {
    await enterInbox(page, context);
    await reactionRow(page).click();
    await expect(page.locator('.reader__body')).toHaveText('わたしの投稿です');
    await expect(page.locator('.reactions')).toBeVisible();
  });

  test('横にはみ出さない（iPhone 12 mini の幅で、受信・読む画面・メールボックス・鍵とセキュリティ・リレー）', async ({ page, context }) => {
    await enterInbox(page, context);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await expect(followsNote(page)).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.goto('/#/mailboxes');
    await expect(page.getByRole('heading', { name: 'メールボックス', exact: true, level: 1 })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.goto('/#/keys');
    await expect(page.getByRole('heading', { name: '鍵とセキュリティ', exact: true, level: 1 })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.goto('/#/relays');
    await expect(page.getByRole('heading', { name: 'リレー', exact: true, level: 1 })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });

  test('保存した受信は、リレーにつながらなくても、読み直したときに先に出る', async ({ page, context }) => {
    await enterInbox(page, context);
    await expect(followsNote(page)).toBeVisible();
    // 保存は少し遅らせてまとめて行う（saveSoon の 400ms）。そのあとに、どのリレーにもつながらないようにして読み直す
    await page.waitForTimeout(1000);
    await stubRelays(page, {});
    await page.reload();
    await expect(followsNote(page)).toBeVisible();
  });
});
