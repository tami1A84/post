// 受信：フォローの投稿、あなた宛て、リアクションが混ざって並ぶ。自分の投稿は入らない。フィルター・検索・読む画面。
import { expect, test } from '@playwright/test';
import { BOB, CAROL, ME, connectRelay, enterInbox, eventsForInbox, importAccount, seed } from '../support/app-helpers.mjs';
import { neventFromHex } from '../../app/bech32.js';
import { signed } from '../support/signing.mjs';
import { trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';
import { statefulRelay, stubRelays } from '../support/relay-mock.mjs';

// 1x1 の PNG（カスタム絵文字の画像の代わり）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const mention = (page) => page.getByRole('link', { name: /あなたへのメンションです/ });
const reactionRow = (page) => page.locator('.row--reaction');

test.describe('受信', () => {
  test('フォローの投稿・あなた宛て・リアクションが並ぶ。すべてのイベントには自分の投稿も入る', async ({ page, context }) => {
    const errors = trackErrors(page);
    await enterInbox(page, context);
    await expect(followsNote(page)).toBeVisible();
    await expect(mention(page).getByLabel('メンション')).toBeAttached();
    await expect(reactionRow(page)).toContainText('ボブ');
    // 自分の投稿も、すべてのイベントの行に入る（リアクションの行には、その投稿の引用として出る）
    await expect(page.locator('.row:not(.row--reaction)', { hasText: 'わたしの投稿です' })).toHaveCount(1);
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

  test('横にはみ出さない（iPhone 12 mini の幅で、受信・読む画面・受信ボックス・鍵とセキュリティ）', async ({ page, context }) => {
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

  test('新規ポストやポップオーバーが開いているあいだ、後ろの受信は動かず、閉じると元の位置に戻る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const many = Array.from({ length: 40 }, (_, index) => signed(BOB.sk, { content: `たくさんの投稿 ${index}`, created_at: now - 600 - index * 60 }));
    await connectRelay(page, [...events, ...many]);
    await useAuthenticator(context, page);
    await importAccount(page);
    await expect(page.locator('.row').nth(20)).toBeAttached();
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const before = await page.evaluate(() => window.scrollY);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '新規ポスト', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe('fixed');
    await page.evaluate(() => window.scrollBy(0, 300));
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe('');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

    // 表示オプションのポップオーバーも、同じように止める
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe('fixed');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe('');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  });

  test('スクロールすると、上に「受信」がガラスで出る。左右のボタンの真ん中にあり、押すと先頭へ戻って消える', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const many = Array.from({ length: 40 }, (_, index) => signed(BOB.sk, { content: `たくさんの投稿 ${index}`, created_at: now - 600 - index * 60 }));
    await connectRelay(page, [...events, ...many]);
    await useAuthenticator(context, page);
    await importAccount(page);
    await expect(page.locator('.row').nth(20)).toBeAttached();
    const title = page.getByRole('button', { name: '受信の先頭へ戻る', exact: true });
    await expect(title).toHaveCount(0); // 先頭では、読み上げにも出ない

    await page.evaluate(() => window.scrollTo(0, 900));
    await expect(title).toBeVisible();
    expect(await title.evaluate((node) => getComputedStyle(node).backdropFilter)).toContain('blur');
    const box = await title.boundingBox();
    const back = await page.getByRole('link', { name: '受信ボックス', exact: true }).boundingBox();
    const more = await page.getByRole('button', { name: 'その他', exact: true }).boundingBox();
    expect(box.height).toBe(back.height);
    expect(box.x).toBeGreaterThan(back.x + back.width);
    expect(box.x + box.width).toBeLessThan(more.x);
    expect(Math.abs(box.x + box.width / 2 - page.viewportSize().width / 2)).toBeLessThanOrEqual(1);

    await title.click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expect(title).toHaveCount(0);
  });

  test('読む画面：本文の写真と、手元にある投稿の参照は、本文に文字のリンクを出さず、本文の下に出る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const quoted = signed(CAROL.sk, { content: '引用される投稿です', created_at: now - 900 });
    const photoNote = signed(BOB.sk, {
      content: `写真を見て https://img.example/cat.png 可愛い nostr:${neventFromHex(quoted.id, { author: CAROL.pubkey, kind: 1 })}`,
      created_at: now - 200,
    });
    await connectRelay(page, [...events, photoNote, quoted]);
    await page.route('https://img.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.getByRole('link', { name: /写真を見て/ }).click();
    await expect(page.locator('.reader__body')).toHaveText('写真を見て 可愛い');
    await expect(page.locator('.reader__body a')).toHaveCount(0);
    await expect(page.locator('.reader__photo img')).toHaveAttribute('src', 'https://img.example/cat.png');
    await expect(page.locator('a.quote')).toContainText('引用される投稿です');
  });

  test('読む画面：写真が3枚の投稿は、ひとつの面に並び、大きい1枚の横に小さい2枚が収まる。どれも押せる', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const urls = ['a', 'b', 'c'].map((name) => `https://img.example/${name}.png`);
    const note = signed(BOB.sk, { content: `三枚の写真 ${urls.join(' ')}`, created_at: Math.floor(Date.now() / 1000) - 200 });
    await connectRelay(page, [...events, note]);
    await page.route('https://img.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.getByRole('link', { name: /三枚の写真/ }).click();
    const items = page.locator('.photos a');
    await expect(items).toHaveCount(3);
    await expect(page.locator('.reader__photo')).toHaveCount(0);
    for (const [index, url] of urls.entries()) await expect(items.nth(index)).toHaveAttribute('href', url);
    const [large, top, bottom] = await items.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    expect(large.width).toBeGreaterThan(top.width * 1.9);
    expect(top.left).toBeGreaterThan(large.right);
    expect(bottom.top).toBeGreaterThan(top.bottom);
    expect(Math.abs(bottom.bottom - large.bottom)).toBeLessThan(1);
  });

  test('読む画面：動画は URL を文字にせず、再生の印を重ねた枠で出る。写真と並ぶときは同じ面に入る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const one = signed(BOB.sk, { content: '一本の動画 https://v.example/a.mp4', created_at: now - 200 });
    const mixed = signed(BOB.sk, { content: '混ざった投稿 https://img.example/a.png https://v.example/b.mp4', created_at: now - 210 });
    await connectRelay(page, [...events, one, mixed]);
    await page.route('https://img.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await page.route('https://v.example/**', () => {}); // 返事をしない（読み込みの途中のまま）
    await useAuthenticator(context, page);
    await importAccount(page);
    await expect(page.getByRole('link', { name: /一本の動画/ }).getByRole('img', { name: '動画' })).toBeVisible();
    await page.getByRole('link', { name: /一本の動画/ }).click();
    await expect(page.locator('.reader__body')).toHaveText('一本の動画');
    await page.getByRole('button', { name: '動画を再生' }).click();
    await expect(page.locator('.reader__video video')).toHaveAttribute('controls', '');
    await page.goto('/#/box/inbox');
    await page.getByRole('link', { name: /混ざった投稿/ }).click();
    await expect(page.locator('.photos > *')).toHaveCount(2);
    await expect(page.getByRole('button', { name: '動画を再生 2件のうち2件目' })).toBeVisible();
  });

  test('読む画面：手元になく読めない投稿の参照は、本文にリンクのまま出る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const missing = signed(CAROL.sk, { content: '届かない投稿です', created_at: now - 900 });
    const note = signed(BOB.sk, { content: `続きは nostr:${neventFromHex(missing.id, { author: CAROL.pubkey, kind: 1 })}`, created_at: now - 200 });
    await connectRelay(page, [...events, note]);
    await useAuthenticator(context, page);
    await importAccount(page);
    await page.getByRole('link', { name: /続きは/ }).click();
    await expect(page.locator('.reader__body a.link')).toContainText('nostr:nevent1');
    await expect(page.locator('a.quote')).toHaveCount(0);
  });

  test('受信の行：写真・リンク・引用は、文字では出ず、本文の頭に印（アイコン）で出る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const quoted = signed(CAROL.sk, { content: '引用される投稿です', created_at: now - 900 });
    const photo = signed(BOB.sk, { content: '写真です https://img.example/cat.png', created_at: now - 200 });
    const article = signed(BOB.sk, { content: 'この記事です https://example.com/article', created_at: now - 210 });
    const cited = signed(BOB.sk, { content: `この投稿です nostr:${neventFromHex(quoted.id, { author: CAROL.pubkey, kind: 1 })}`, created_at: now - 220 });
    await connectRelay(page, [...events, quoted, photo, article, cited]);
    await useAuthenticator(context, page);
    await importAccount(page);
    const photoRow = page.getByRole('link', { name: /写真です/ });
    await expect(photoRow.getByRole('img', { name: '写真' })).toBeAttached();
    await expect(photoRow).not.toContainText('img.example');
    const articleRow = page.getByRole('link', { name: /この記事です/ });
    await expect(articleRow.getByRole('img', { name: 'リンク' })).toBeAttached();
    await expect(articleRow).not.toContainText('example.com');
    const citedRow = page.getByRole('link', { name: /この投稿です/ });
    await expect(citedRow.getByRole('img', { name: '引用' })).toBeAttached();
    await expect(citedRow).not.toContainText('nevent1');
  });

  test('受信の行：リアクションの行で引用される、あなたの投稿の頭にも、同じ印が出る', async ({ page, context }) => {
    const { events } = eventsForInbox();
    const now = Math.floor(Date.now() / 1000);
    const mine = signed(ME.sk, { content: 'わたしの写真です https://img.example/mine.png https://example.com/mine', created_at: now - 7000 });
    const heart = signed(CAROL.sk, { kind: 7, content: '+', tags: [['e', mine.id], ['p', ME.pubkey], ['k', '1']], created_at: now - 100 });
    await connectRelay(page, [...events, mine, heart]);
    await useAuthenticator(context, page);
    await importAccount(page);
    const quote = page.locator('.row--reaction .row__quote', { hasText: 'わたしの写真です' });
    await expect(quote).toHaveText('わたしの写真です');
    await expect(quote.getByRole('img', { name: '写真' })).toBeAttached();
    await expect(quote.getByRole('img', { name: 'リンク' })).toBeAttached();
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
    await expect(replyLink.locator('.row__reply')).toHaveText('返信先：キャロル');
    await expect(followsNote(page).locator('.row__reply')).toHaveCount(0);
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

    test('左へ、名前が全部見えるところまで動かして離すと、受信から消えて、ブックマークの箱に入る', async ({ page, context }) => {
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
      await expect(row).toHaveCount(0);
      await page.goto('/#/box/bookmarks');
      await followsNote(page).click();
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

test.describe('受信のフィルターと表示オプション', () => {
  test('フィルター：宛先の返信を選ぶと、返信がなければ「条件に合う投稿はありません」。メンションに変えると、メンションが出る', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: 'フィルター', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'フィルター', exact: true });
    await expect(sheet.getByText('含める', { exact: true })).toBeVisible();
    await expect(sheet.getByRole('menuitemcheckbox', { name: '未読', exact: true })).toHaveAttribute('aria-checked', 'false');
    await expect(sheet.getByRole('switch', { name: 'VIPからのみ', exact: true })).not.toBeChecked();
    await expect(sheet.getByRole('switch', { name: 'VIPからのみ', exact: true })).toHaveAttribute('switch', '');
    await sheet.getByRole('menuitemcheckbox', { name: '宛先：自分（返信）', exact: true }).click();
    await expect(sheet.getByRole('menuitemcheckbox', { name: '宛先：自分（返信）', exact: true })).toHaveAttribute('aria-checked', 'true');
    await sheet.getByRole('button', { name: '完了', exact: true }).click();
    await expect(page.getByText('条件に合う投稿はなく、フィルターを外すと、ここに出ます。', { exact: true })).toBeVisible();
    await expect(followsNote(page)).toHaveCount(0);
    await expect(mention(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'フィルター', exact: true }).click();
    await sheet.getByRole('menuitemcheckbox', { name: '宛先：自分（返信）', exact: true }).click();
    await sheet.getByRole('menuitemcheckbox', { name: 'Cc：自分（メンション）', exact: true }).click();
    await sheet.getByRole('button', { name: '完了', exact: true }).click();
    await expect(mention(page)).toBeVisible();
    await expect(followsNote(page)).toHaveCount(0);
  });

  test('表示オプション：「…」の真下に、ポップオーバーで出る。外を押すと閉じる。受信ボックスの編集は出ない', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: '表示オプション', exact: true });
    await expect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    const view = page.viewportSize();
    expect(box.y).toBeLessThan(view.height / 4);
    expect(view.width - (box.x + box.width)).toBeLessThanOrEqual(24);
    await expect(sheet.getByRole('button', { name: 'すべて既読にする', exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: '受信ボックスを編集', exact: true })).toHaveCount(0);
    await page.mouse.click(view.width / 2, view.height - 40);
    await expect(sheet).toBeHidden();
  });

  test('表示オプション：連絡先の写真をオフにすると、どの人の写真も頭文字の丸も出ず、文字は左に詰まる。カテゴリを隠せて、読み直しても残る', async ({ page, context }) => {
    const errors = trackErrors(page);
    const now = Math.floor(Date.now() / 1000);
    const { events } = eventsForInbox();
    const pictures = [
      signed(BOB.sk, { kind: 0, content: JSON.stringify({ name: 'ボブ', picture: 'https://pics.example/bob.png' }), created_at: now - 60 }),
      signed(CAROL.sk, { kind: 0, content: JSON.stringify({ name: 'キャロル', picture: 'https://pics.example/carol.png' }), created_at: now - 60 }),
    ];
    await connectRelay(page, [...events, ...pictures]);
    await page.route('https://pics.example/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await useAuthenticator(context, page);
    await importAccount(page);
    // 文字の左端までの距離（行の左端から）。写真の欄があるときは 80px ほど、ないときは 30px ほど
    const textLeft = async (link) => {
      const row = await link.boundingBox();
      const text = await link.locator('.row__text').boundingBox();
      return text.x - row.x;
    };
    await expect(followsNote(page).locator('img.avatar')).toHaveCount(1);
    // フォローしていない人（キャロル）の写真は読み込まず、頭文字の丸（foundation.family）
    await expect(mention(page).locator('img.avatar')).toHaveCount(0);
    await expect(mention(page).locator('.avatar--fallback')).toHaveCount(1);
    expect(await textLeft(followsNote(page))).toBeGreaterThan(60);

    await page.getByRole('button', { name: 'その他', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: '表示オプション', exact: true });
    await sheet.getByRole('menuitemcheckbox', { name: '連絡先の写真を表示', exact: true }).click();
    await sheet.getByRole('menuitemcheckbox', { name: 'カテゴリを表示', exact: true }).click();
    const view = page.viewportSize();
    await page.mouse.click(view.width / 2, view.height - 40);
    await expect(sheet).toBeHidden();

    await expect(page.getByRole('tablist', { name: 'フィルター' })).toBeHidden();
    await expect(page.locator('.rows .avatar')).toHaveCount(0);
    expect(await textLeft(followsNote(page))).toBeLessThan(40);
    expect(await textLeft(mention(page))).toBeLessThan(40);

    // オンに戻すと、写真が出る（読み直す前に確かめる）
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await sheet.getByRole('menuitemcheckbox', { name: '連絡先の写真を表示', exact: true }).click();
    await page.mouse.click(view.width / 2, view.height - 40);
    await expect(sheet).toBeHidden();
    await expect(followsNote(page).locator('img.avatar')).toHaveCount(1);

    // オフにして読み直しても、オフのまま
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await sheet.getByRole('menuitemcheckbox', { name: '連絡先の写真を表示', exact: true }).click();
    await page.mouse.click(view.width / 2, view.height - 40);
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(1000);
    await stubRelays(page, {});
    await page.reload();
    await expect(followsNote(page)).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'フィルター' })).toBeHidden();
    await expect(page.locator('.rows .avatar')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('表示オプション：カテゴリについては、四つの説明を出す', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await page.getByRole('dialog', { name: '表示オプション', exact: true }).getByRole('button', { name: 'カテゴリについて', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'カテゴリについて', exact: true });
    await expect(help).toContainText('フォロー：フォローしている人の投稿を、返信を入れずに出します。');
    await expect(help).toContainText('すべてのイベント：投稿、返信、リアクションのすべてを出します。');
  });
});
