// 鍵とセキュリティ・リレー：公開鍵（16進）と鍵の操作、秘密鍵の書き出し（Face ID で確かめてから表示）、
// この端末からの削除、リレーの表示（読むだけ。入力欄はない）。
import { expect, test } from '@playwright/test';
import { nsecFromHex } from '../../app/bech32.js';
import { ME, ME_SECRET_HEX, connectRelay, enterInbox, eventsForInbox, importAccount } from '../support/app-helpers.mjs';
import { keyInfoOf, trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';
import { signed } from '../support/signing.mjs';

const startButton = (page) => page.getByRole('button', { name: 'パスキーで始める', exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 });

// 受信ボックス →（アカウントの見出し）→ 一覧の行（鍵とセキュリティ、リレー）
async function openFromAccount(page, name) {
  await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
  await page.locator('.account__name').click();
  await page.getByRole('dialog').getByRole('link', { name, exact: true }).click();
}

test.describe('鍵とセキュリティ', () => {
  test('開いても確認のシートは出ず、公開鍵（16進）は省略して出す。鍵の操作が並ぶ', async ({ page, context }) => {
    const errors = trackErrors(page);
    await enterInbox(page, context);
    await openFromAccount(page, '鍵とセキュリティ');
    await expect(heading(page, '鍵とセキュリティ')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '公開鍵（16進）をコピー', exact: true })).toContainText(`${ME.pubkey.slice(0, 8)}…${ME.pubkey.slice(-4)}`);
    // 取り込んだ鍵なので、バックアップの行もある
    for (const name of ['秘密鍵を取り込む', 'バックアップを保存', '秘密鍵を書き出す', 'この端末からログアウト', 'この端末からアカウントを削除']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // 戻るボタンで、受信ボックスに戻る
    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await expect(heading(page, '受信ボックス')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('公開鍵（16進）のコピーは、省略していない全部を取る', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await enterInbox(page, context);
    await openFromAccount(page, '鍵とセキュリティ');
    await page.getByRole('button', { name: '公開鍵（16進）をコピー', exact: true }).click();
    await expect(page.locator('.notice-line')).toHaveText('コピーしました');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ME.pubkey);
  });

  test('秘密鍵は、Face ID で確かめてから表示し、閉じると消える', async ({ page, context }) => {
    const errors = trackErrors(page);
    await enterInbox(page, context);
    await openFromAccount(page, '鍵とセキュリティ');
    await page.getByRole('button', { name: '秘密鍵を書き出す', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '秘密鍵を書き出しますか', exact: true })).toBeVisible();
    // 確認の前は、秘密鍵をどこにも出さない
    await expect(page.locator('.keys-secret')).toHaveCount(0);

    await page.getByRole('button', { name: 'Face IDで確認して表示', exact: true }).click();
    const shown = page.getByRole('dialog', { name: '秘密鍵', exact: true });
    await expect(shown.locator('.keys-secret')).toHaveText(nsecFromHex(ME_SECRET_HEX));
    expect(nsecFromHex(ME_SECRET_HEX)).toMatch(/^nsec1/);

    await shown.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(page.locator('.keys-secret')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('秘密鍵を表示したあと、画面を離れると表示は消える', async ({ page, context }) => {
    await enterInbox(page, context);
    await openFromAccount(page, '鍵とセキュリティ');
    await page.getByRole('button', { name: '秘密鍵を書き出す', exact: true }).click();
    await page.getByRole('button', { name: 'Face IDで確認して表示', exact: true }).click();
    await expect(page.locator('.keys-secret')).toBeVisible();
    // シートが開いたままでも、戻る（左端のスワイプと同じ履歴）で画面を離れる。開いていた表示は消える
    await page.goBack();
    await expect(page.locator('.keys-secret')).toHaveCount(0);
    await expect(heading(page, '受信ボックス')).toBeVisible();
  });

  test('取り込んだ鍵を削除すると、バックアップがないと戻せないと伝え、はじめの画面に戻る', async ({ page, context }) => {
    await enterInbox(page, context);
    await openFromAccount(page, '鍵とセキュリティ');
    await page.getByRole('button', { name: 'この端末からアカウントを削除', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'この端末から削除しますか', exact: true });
    await expect(sheet).toContainText('バックアップのファイルがないと戻せません');
    await sheet.getByRole('button', { name: 'アカウントを削除', exact: true }).click();
    await expect(startButton(page)).toBeVisible();
    expect(await keyInfoOf(page)).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('nosskey_accounts') ?? '')).not.toContain(ME.pubkey);
  });

  test('パスキーで作ったアカウントには、バックアップの行がなく、削除はパスキーが残ると伝える', async ({ page, context }) => {
    await connectRelay(page);
    await useAuthenticator(context, page);
    await page.goto('/');
    await startButton(page).click();
    await expect(heading(page, '受信')).toBeVisible();
    await openFromAccount(page, '鍵とセキュリティ');
    await expect(page.getByRole('button', { name: '秘密鍵を書き出す', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'バックアップを保存', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'この端末からアカウントを削除', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'この端末から削除しますか', exact: true })).toContainText('パスキーは消えないので');
  });
});

test.describe('アカウントの一覧', () => {
  test('鍵とセキュリティとリレーへの行だけを出し、取り込み・ログアウトは鍵の画面に置く', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await page.locator('.account__name').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link', { name: '鍵とセキュリティ', exact: true })).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'リレー', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'ログアウト', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'バックアップを保存', exact: true })).toHaveCount(0);
  });
});

test.describe('リレー', () => {
  test('読むリレー・送るリレー・問い合わせ先を出す。入力欄はない（関係リストがないとき）', async ({ page, context }) => {
    await enterInbox(page, context);
    await openFromAccount(page, 'リレー');
    await expect(heading(page, 'リレー')).toBeVisible();
    await expect(page.getByText('関係リストは、まだ見つかっていません')).toBeVisible();
    // 読むと送るの両方に yabu.me。問い合わせ先はインデクサー
    await expect(page.locator('.relay-url', { hasText: 'wss://yabu.me' })).toHaveCount(2);
    await expect(page.getByText('wss://directory.yabu.me', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
  });

  test('ご自身の関係リスト（kind:10002）があるときは、その一覧から読みと送りを決める', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const relayList = signed(ME.sk, { kind: 10002, tags: [['r', 'wss://relay.example.test']], created_at: Math.floor(Date.now() / 1000) - 600 });
    await connectRelay(page, [...events, relayList]);
    await useAuthenticator(context, page);
    await importAccount(page);
    await openFromAccount(page, 'リレー');
    await expect(page.getByText('あなたの関係リスト（kind:10002）から決めています。')).toBeVisible();
    // 読みと送りの両方に、その一覧のリレー
    await expect(page.locator('.relay-url', { hasText: 'relay.example.test' })).toHaveCount(2);
  });
});

test.describe('ご自身の名前', () => {
  test('ご自身の kind:0 の名前を、リレーから読んで、アカウントの見出しに出す', async ({ page, context }) => {
    // enterInbox が置くご自身の kind:0 の名前は「わたし」
    await enterInbox(page, context);
    await page.getByRole('link', { name: '受信ボックス', exact: true }).click();
    await expect(page.locator('.account__name')).toHaveText('わたし');
  });
});
