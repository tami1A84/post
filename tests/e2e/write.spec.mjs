// 書き込み：リアクションと取り消し、返信、新規ポスト（初めての確認）、ミュート、ブックマーク（最後の一件の確認）、オフラインの下書き。
// 送られた EVENT は、リレーの published で見る（署名は relay-mock が確かめる。受け付けられたものだけ OK になる）。
import { expect, test } from '@playwright/test';
import { BOB, ME, enterInbox } from '../support/app-helpers.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';

const published = (relay, kind) => relay.published.filter((event) => event.kind === kind);
const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const composeDialog = (page, name = '新規ポスト') => page.getByRole('dialog', { name, exact: true });
const sendButton = (dialog) => dialog.getByRole('button', { name: '送信', exact: true });
const bodyField = (dialog) => dialog.getByRole('textbox', { name: '本文', exact: true });
const confirmFirstPost = (page) => page.getByRole('dialog', { name: '投稿の前に' }).getByRole('button', { name: '投稿する', exact: true });

test.describe('書き込み', () => {
  test('ハートで署名つきのリアクション（kind 7）が送られ、もう一度押すと取り消し（kind 5）が送られる', async ({ page, context }) => {
    const errors = trackErrors(page);
    const { relay, ids } = await enterInbox(page, context);
    await followsNote(page).click();
    await page.getByRole('button', { name: 'リアクション', exact: true }).click();
    await expect(page.getByRole('button', { name: 'リアクション済み', exact: true })).toBeVisible();

    await expect.poll(() => published(relay, 7).length).toBe(1);
    const [reaction] = published(relay, 7);
    expect(reaction.pubkey).toBe(ME.pubkey);
    expect(reaction.content).toBe('+');
    expect(reaction.tags).toEqual(expect.arrayContaining([['e', ids.bobNote], ['p', BOB.pubkey], ['k', '1']]));

    await page.getByRole('button', { name: 'リアクション済み', exact: true }).click();
    await expect.poll(() => published(relay, 5).length).toBe(1);
    const [deletion] = published(relay, 5);
    expect(deletion.tags).toEqual(expect.arrayContaining([['e', reaction.id], ['k', '7']]));
    await expect(page.getByRole('button', { name: 'リアクション', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('返信は、元の投稿を指す root のタグと、相手への p タグをつけて送られる', async ({ page, context }) => {
    const { relay, ids } = await enterInbox(page, context);
    await followsNote(page).click();
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const reply = page.getByRole('dialog', { name: '返信', exact: true });
    await expect(reply.getByText('返信先：ボブ')).toBeVisible();
    await bodyField(reply).fill('ありがとう');
    await sendButton(reply).click();
    // 初めての投稿は、公開の確認を挟む
    await confirmFirstPost(page).click();

    await expect.poll(() => published(relay, 1).length).toBe(1);
    const [note] = published(relay, 1);
    expect(note.pubkey).toBe(ME.pubkey);
    expect(note.content).toBe('ありがとう');
    expect(note.tags).toEqual(expect.arrayContaining([['e', ids.bobNote, '', 'root'], ['p', BOB.pubkey]]));
    await expect(page.getByRole('dialog', { name: '返信', exact: true })).toHaveCount(0);
  });

  test('新規ポストは、初めての一度だけ公開の確認を出す。二つ目からは確認なしで送られる', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('はじめての投稿');
    await sendButton(composeDialog(page)).click();
    await expect(page.getByRole('dialog', { name: '投稿の前に' })).toBeVisible();
    await confirmFirstPost(page).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('二つ目の投稿');
    await sendButton(composeDialog(page)).click();
    await expect.poll(() => published(relay, 1).length).toBe(2);
    expect(published(relay, 1).map((event) => event.content)).toEqual(['はじめての投稿', '二つ目の投稿']);
    await expect(page.getByRole('dialog', { name: '投稿の前に' })).toHaveCount(0);
  });

  test('人の画面からミュートすると、ミュートの一覧（kind 10000）が送られ、ミュートの箱に出る', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    await followsNote(page).click();
    await page.locator('.from__link').click();
    await expect(page.getByRole('heading', { name: 'ボブ', exact: true, level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await page.getByRole('dialog', { name: 'ボブ', exact: true }).getByRole('button', { name: 'ミュートする', exact: true }).click();

    await expect.poll(() => published(relay, 10000).length).toBe(1);
    const [mutes] = published(relay, 10000);
    expect(mutes.pubkey).toBe(ME.pubkey);
    expect(mutes.tags).toEqual(expect.arrayContaining([['p', BOB.pubkey]]));

    await page.goto('/#/box/mutes');
    await expect(page.locator('.row--mute', { hasText: 'ボブ' })).toBeVisible();
  });

  test('ブックマークは一覧（kind 10003）として送られる。最後の一件を外すときは確認を出す', async ({ page, context }) => {
    const { relay, ids } = await enterInbox(page, context);
    await followsNote(page).click();
    await page.getByRole('button', { name: 'ブックマーク', exact: true }).click();
    await expect.poll(() => published(relay, 10003).length).toBe(1);
    expect(published(relay, 10003)[0].tags).toEqual(expect.arrayContaining([['e', ids.bobNote]]));

    await page.getByRole('button', { name: 'ブックマーク', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'ブックマークを変える', exact: true });
    await expect(confirm.getByText('1件から0件に減ります。変えてよいですか？')).toBeVisible();
    await expect(published(relay, 10003)).toHaveLength(1);
    await confirm.getByRole('button', { name: '変える', exact: true }).click();

    await expect.poll(() => published(relay, 10003).length).toBe(2);
    expect(published(relay, 10003)[1].tags.filter((tag) => tag[0] === 'e')).toEqual([]);
  });

  test('オフラインでは送らず下書きに残す。つながったら、下書きから送れる', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    // 初めての投稿の確認は、先に済ませておく
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('最初の投稿');
    await sendButton(composeDialog(page)).click();
    await confirmFirstPost(page).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);

    await context.setOffline(true);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('電波のない所から');
    await sendButton(composeDialog(page)).click();
    await expect(page.getByText('オフラインのため、下書きに残しました')).toBeVisible();
    expect(published(relay, 1)).toHaveLength(1);

    await context.setOffline(false);
    await page.goto('/#/box/drafts');
    const draft = page.locator('button.row--draft', { hasText: '電波のない所から' });
    await expect(draft).toBeVisible();
    await draft.click();
    await bodyField(composeDialog(page)).fill('電波のない所から、送りました');
    await sendButton(composeDialog(page)).click();

    await expect.poll(() => published(relay, 1).length).toBe(2);
    expect(published(relay, 1)[1].content).toBe('電波のない所から、送りました');
    await expect(page.locator('button.row--draft')).toHaveCount(0);
  });
});
