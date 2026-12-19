// 受信：フォローの投稿、あなた宛て、リアクションが混ざって並ぶ。自分の投稿は入らない。フィルター・検索・読む画面。
import { expect, test } from '@playwright/test';
import { BOB, CAROL, ME, connectRelay, enterInbox, eventsForInbox, importAccount, seed } from '../support/app-helpers.mjs';
import { signed } from '../support/signing.mjs';
import { trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';
import { statefulRelay, stubRelays } from '../support/relay-mock.mjs';

// 1x1 の PNG（カスタム絵文字の画像の代わり）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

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

  test('横にはみ出さない（iPhone 12 mini の幅で、受信・読む画面・受信ボックス・鍵とセキュリティ・リレー）', async ({ page, context }) => {
    await enterInbox(page, context);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await expect(followsNote(page)).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);

    await page.goto('/#/mailboxes');
    await expect(page.getByRole('heading', { name: '受信ボックス', exact: true, level: 1 })).toBeVisible();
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

  test('フィルターは四つ。選んだ項目だけ文字で出し、ほかはアイコンだけ', async ({ page, context }) => {
    await enterInbox(page, context);
    await expect(page.getByRole('tab')).toHaveCount(4);
    await expect(page.getByRole('tab', { name: 'フォロー', exact: true }).locator('.chip__text')).toBeHidden();
    await expect(page.getByRole('tab', { name: 'あなた宛て', exact: true }).locator('.chip__text')).toBeHidden();
    await expect(page.getByRole('tab', { name: 'リアクション', exact: true }).locator('.chip__text')).toBeHidden();
    await expect(page.getByRole('tab', { name: 'すべてのイベント', exact: true }).locator('.chip__text')).toBeVisible();
  });

  test('フォローを選ぶと、フォローしている人の投稿だけになる', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('tab', { name: 'フォロー', exact: true }).click();
    await expect(followsNote(page)).toBeVisible();
    await expect(mention(page)).toHaveCount(0);
    await expect(reactionRow(page)).toHaveCount(0);
  });

  test('本文のカスタム絵文字は、一覧でも、読む画面でも、引用でも画像で出る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const emojiNote = signed(BOB.sk, {
      content: ':blobcat: 今日の一枚です',
      tags: [['emoji', 'blobcat', 'https://emoji.example/blobcat.png']],
      created_at: now - 300,
    });
    const reply = signed(BOB.sk, { content: 'その返信です', tags: [['e', emojiNote.id, '', 'root'], ['p', ME.pubkey]], created_at: now - 60 });
    await connectRelay(page, [...events, emojiNote, reply]);
    await page.route('https://emoji.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    const row = page.getByRole('link', { name: /今日の一枚です/ });
    await expect(row.locator('img.emoji-img')).toHaveAttribute('alt', ':blobcat:');
    await expect(row.locator('img.emoji-img')).toHaveAttribute('src', 'https://emoji.example/blobcat.png');
    await row.click();
    await expect(page.locator('.reader__body img.emoji-img')).toHaveAttribute('alt', ':blobcat:');
    await expect(page.locator('.reader__body')).toContainText('今日の一枚です');
    await page.getByRole('link', { name: /その返信です/ }).click();
    await expect(page.locator('a.quote img.emoji-img')).toHaveAttribute('alt', ':blobcat:');
    await expect(page.locator('a.quote')).toContainText('今日の一枚です');
  });

  test('フォローには、フォローしている人の返信を入れない。すべてのイベントには入る', async ({ page, context }) => {
    const { events, ids } = eventsForInbox();
    const reply = signed(BOB.sk, {
      content: 'フォローの人の返信です',
      tags: [['e', ids.carolMention, '', 'root'], ['p', CAROL.pubkey]],
      created_at: Math.floor(Date.now() / 1000) - 120,
    });
    await connectRelay(page, [...events, reply]);
    await useAuthenticator(context, page);
    await importAccount(page);
    const replyLink = page.getByRole('link', { name: /フォローの人の返信です/ });
    await expect(replyLink).toBeVisible();
    await page.getByRole('tab', { name: 'フォロー', exact: true }).click();
    await expect(followsNote(page)).toBeVisible();
    await expect(replyLink).toHaveCount(0);
    await page.getByRole('tab', { name: 'すべてのイベント', exact: true }).click();
    await expect(replyLink).toBeVisible();
  });

  test('カスタム絵文字のリアクションは、画像で出る', async ({ page, context }) => {
    const { events, ids } = eventsForInbox();
    const custom = signed(CAROL.sk, {
      kind: 7,
      content: ':blobcat:',
      tags: [['e', ids.myNote], ['p', ME.pubkey], ['emoji', 'blobcat', 'https://emoji.example/blobcat.png']],
      created_at: Math.floor(Date.now() / 1000) - 60,
    });
    await connectRelay(page, [...events, custom]);
    await page.route('https://emoji.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    const image = reactionRow(page).locator('img.emoji-img');
    await expect(image).toHaveAttribute('alt', ':blobcat:');
    await expect(image).toHaveAttribute('src', 'https://emoji.example/blobcat.png');
    await expect(image).toBeVisible();
  });

  test('リアクションの先の投稿が、最新の投稿の外にあっても、行に引用が出て、開ける', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    // 古いご自身の投稿。普通の読みには出ず、id で聞かれたときだけ返す（最新の投稿の外にある場合）
    const old = signed(ME.sk, { content: '古いわたしの投稿です', created_at: now - 3 * 86400 });
    const reaction = signed(BOB.sk, { kind: 7, content: '+', tags: [['e', old.id], ['p', ME.pubkey]], created_at: now - 300 });
    const relay = statefulRelay();
    seed(relay, [...events, reaction]);
    const reveal = (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message[0] === 'REQ' && message.slice(2).some((filter) => Array.isArray(filter.ids) && filter.ids.includes(old.id))) relay.store.set(old.id, old);
    };
    const handler = (ws) =>
      relay.handler({
        send: (data) => ws.send(data),
        onMessage: (callback) =>
          ws.onMessage((raw) => {
            reveal(raw);
            callback(raw);
          }),
      });
    await stubRelays(page, { 'directory.yabu.me': handler, 'yabu.me': handler });
    await useAuthenticator(context, page);
    await importAccount(page);
    const oldRow = page.locator('.row--reaction', { hasText: '古いわたしの投稿です' });
    await expect(oldRow.locator('.row__quote')).toHaveText('古いわたしの投稿です');
    await oldRow.click();
    await expect(page.locator('.reader__body')).toHaveText('古いわたしの投稿です');
  });

  test.describe('スワイプ（ライトモード）', () => {
    test('左へ動かすと、「保存」の名前が、行にかからずに全部見える', async ({ page, context }) => {
      await enterInbox(page, context);
      const row = followsNote(page);
      const box = await row.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 170, y, { steps: 10 });
      const panel = row.locator('xpath=..').locator('.swipe__back--left');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('保存');
      // 名前は、行が動いて空いた面の中に全部収まる
      const label = await panel.locator('.swipe__label').boundingBox();
      const moved = await row.boundingBox();
      expect(label.x).toBeGreaterThanOrEqual(moved.x + moved.width - 1);
      expect(label.x + label.width).toBeLessThanOrEqual(box.x + box.width + 1);
      await page.mouse.move(x, y, { steps: 10 });
      await page.mouse.up();
    });

    test('左へ、名前が全部見えるところまで動かして離すと、ブックマークに入る', async ({ page, context }) => {
      const { relay } = await enterInbox(page, context);
      // 読みのリレーにつながってから動かす。つながる前は、書く前の最新を読めず、送らずに止まる（no-read）
      await expect.poll(() => relay.messages.filter((type) => type === 'REQ').length).toBeGreaterThan(0);
      const row = followsNote(page);
      const box = await row.boundingBox();
      const x = box.x + box.width - 60;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 200, y, { steps: 10 });
      await page.mouse.up();
      await row.click();
      await expect(page.getByRole('button', { name: 'ブックマーク', exact: true })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  test.describe('スワイプ（ダークモード）', () => {
    test.use({ colorScheme: 'dark' });

    test('投稿を右へ動かすと、操作の名前とアイコンが行の下に見える', async ({ page, context }) => {
      await enterInbox(page, context);
      const row = followsNote(page);
      const box = await row.boundingBox();
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 100, y, { steps: 10 });
      const panel = row.locator('xpath=..').locator('.swipe__back--right');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(/既読にする|未読にする/);
      // 面は --tint（ダークでは白に近い灰色）。文字と同じ色の面にならない
      expect(await panel.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe('rgb(245, 245, 247)');
      await page.mouse.up();
    });
  });
});
