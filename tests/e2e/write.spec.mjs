// 書き込み：リアクションと取り消し、返信、新規ポスト、ブロック、ブックマーク（最後の一件の確認）、オフラインの下書き。
// 送られた EVENT は、リレーの published で見る（署名は relay-mock が確かめる。受け付けられたものだけ OK になる）。
import { expect, test } from '@playwright/test';
import { BOB, ME, connectRelay, enterInbox, eventsForInbox, importAccount } from '../support/app-helpers.mjs';
import { signed } from '../support/signing.mjs';
import { trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';

const published = (relay, kind) => relay.published.filter((event) => event.kind === kind);
// カスタム絵文字の画像の代わり（1x1 の PNG。外へは出さない）
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const composeDialog = (page, name = '新規ポスト') => page.getByRole('dialog', { name, exact: true });
const sendButton = (dialog) => dialog.getByRole('button', { name: '送信', exact: true });
const bodyField = (dialog) => dialog.getByRole('textbox', { name: '本文', exact: true });

// キーボードが出たときの見え方（visualViewport）を、ここで作る。見えている場所は、テストから変えられる
async function useFakeKeyboard(page) {
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    viewport.offsetTop = 0;
    viewport.height = window.innerHeight;
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    window.__fakeViewport = viewport;
  });
}

async function showVisibleArea(page, { offsetTop, height }) {
  await page.evaluate(
    ({ offsetTop, height }) => {
      const viewport = window.__fakeViewport;
      viewport.offsetTop = offsetTop;
      viewport.height = height;
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    },
    { offsetTop, height },
  );
}

// 本文の欄は、見えている場所（と本文の領域）の中で、少なくとも 3 行ぶんは見えている（rows の 3 行）。
// atEnd のときは、中身が 3 行より長く、打っている行（下端）が、ほかのもの（下の写真の行など）に隠れていない
async function expectTypingAreaShown(page, field, { offsetTop, height }, { atEnd = false } = {}) {
  const { visible, line } = await field.evaluate(
    (area, { top, bottom }) => {
      const pane = area.closest('.compose__page').getBoundingClientRect();
      const box = area.getBoundingClientRect();
      const style = getComputedStyle(area);
      return {
        visible: Math.min(box.bottom, pane.bottom, bottom) - Math.max(box.top, pane.top, top),
        line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2,
      };
    },
    { top: offsetTop, bottom: offsetTop + height },
  );
  expect(visible).toBeGreaterThanOrEqual(line * 3 - 1);
  if (!atEnd) return;
  const box = await field.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height - 6;
  expect(y).toBeGreaterThanOrEqual(offsetTop);
  expect(y).toBeLessThanOrEqual(offsetTop + height);
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className ?? '', [x, y]);
  expect(hit).toContain('compose__body');
}

// 本文より上の見出し・「返信先」・引用は、見えている場所の中で切れて残らない（全部見えるか、全部隠れている）
async function expectHeadersNotCut(field) {
  const cut = await field.evaluate((area) => {
    const page = area.closest('.compose__page');
    const pane = page.getBoundingClientRect();
    return [...page.children]
      .filter((child) => child.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING)
      .map((child) => {
        const box = child.getBoundingClientRect();
        return { text: child.textContent.slice(0, 8), shown: Math.round(Math.min(box.bottom, pane.bottom) - Math.max(box.top, pane.top)), height: Math.round(box.height) };
      })
      .filter(({ shown, height }) => shown > 1 && shown < height - 1);
  });
  expect(cut).toEqual([]);
}

// 本文より上の見出し・「返信先」・引用が、見えている場所の中でどれだけ見えているか（全部見えていれば、shown は height と同じ）
async function headerShown(field) {
  return field.evaluate((area) => {
    const page = area.closest('.compose__page');
    const pane = page.getBoundingClientRect();
    return [...page.children]
      .filter((child) => child.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING)
      .map((child) => {
        const box = child.getBoundingClientRect();
        return { shown: Math.round(Math.min(box.bottom, pane.bottom) - Math.max(box.top, pane.top)), height: Math.round(box.height) };
      });
  });
}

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

  test('カスタム絵文字の一覧（kind 10030）があると、リアクションを選ぶシートはその絵文字を並べ、選ぶと :名前: と emoji タグで送られる', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events, ids } = eventsForInbox();
    const created = Math.floor(Date.now() / 1000) - 9000;
    const pets = signed(ME.sk, { kind: 30030, tags: [['d', 'pets'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: created });
    const list = signed(ME.sk, { kind: 10030, tags: [['emoji', 'party', 'https://img.example/party.png'], ['a', `30030:${ME.pubkey}:pets`]], created_at: created });
    const relay = await connectRelay(page, [...events, pets, list]);
    await useAuthenticator(context, page);
    await importAccount(page);

    await followsNote(page).click();
    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();

    const picker = page.getByRole('dialog', { name: 'リアクション', exact: true });
    await expect(picker.getByRole('button', { name: ':party:', exact: true })).toBeVisible();
    await expect(picker.getByRole('button', { name: ':cat:', exact: true })).toBeVisible();
    await expect(picker.getByRole('button', { name: '👍', exact: true })).toHaveCount(0);
    await picker.getByRole('button', { name: ':party:', exact: true }).click();

    await expect.poll(() => published(relay, 7).length).toBe(1);
    const [reaction] = published(relay, 7);
    expect(reaction.pubkey).toBe(ME.pubkey);
    expect(reaction.content).toBe(':party:');
    expect(reaction.tags).toEqual(
      expect.arrayContaining([
        ['e', ids.bobNote],
        ['p', BOB.pubkey],
        ['k', '1'],
        ['emoji', 'party', 'https://img.example/party.png'],
      ]),
    );
    await expect(page.getByRole('button', { name: 'リアクション済み', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('新規ポスト：カスタム絵文字の一覧があると、ボタンから一覧を開き、選んだ :名前: を本文に入れて送ると、emoji タグがつく', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events } = eventsForInbox();
    const list = signed(ME.sk, { kind: 10030, tags: [['emoji', 'party', 'https://img.example/party.png']], created_at: Math.floor(Date.now() / 1000) - 9000 });
    const relay = await connectRelay(page, [...events, list]);
    await useAuthenticator(context, page);
    await importAccount(page);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await dialog.getByRole('button', { name: 'カスタム絵文字', exact: true }).click();
    await dialog.getByRole('button', { name: ':party:', exact: true }).click();
    await expect(bodyField(dialog)).toHaveValue(':party:');
    await bodyField(dialog).pressSequentially(' こんにちは');
    await expect(bodyField(dialog)).toHaveValue(':party: こんにちは');
    await sendButton(dialog).click();

    await expect.poll(() => published(relay, 1).length).toBe(1);
    const [note] = published(relay, 1);
    expect(note.pubkey).toBe(ME.pubkey);
    expect(note.content).toBe(':party: こんにちは');
    expect(note.tags).toEqual([['emoji', 'party', 'https://img.example/party.png']]);
    expect(errors).toEqual([]);
  });

  test('新規ポスト：カスタム絵文字の一覧がないと、絵文字のボタンも一覧も出ない', async ({ page, context }) => {
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await expect(bodyField(dialog)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'カスタム絵文字', exact: true })).toHaveCount(0);
  });

  test('リアクションを選ぶシート：一覧が長くても「やめる」は見出しの右に見えたまま。下までスクロールしても閉じられる', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events } = eventsForInbox();
    const names = Array.from({ length: 60 }, (_, i) => `emoji${i}`);
    const list = signed(ME.sk, { kind: 10030, tags: names.map((name) => ['emoji', name, `https://img.example/${name}.png`]), created_at: Math.floor(Date.now() / 1000) - 9000 });
    await connectRelay(page, [...events, list]);
    await useAuthenticator(context, page);
    await importAccount(page);

    await followsNote(page).click();
    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'リアクション', exact: true });
    await expect(picker.getByRole('button', { name: ':emoji59:', exact: true })).toBeAttached();
    // 開いたところで、「やめる」は見えている（下までスクロールしなくてよい）
    await expect(picker.getByRole('button', { name: 'やめる', exact: true })).toBeInViewport();
    await picker.evaluate((dialog) => {
      dialog.scrollTop = dialog.scrollHeight;
    });
    // 一番下までスクロールしても、「やめる」は見えたまま
    await expect(picker.getByRole('button', { name: 'やめる', exact: true })).toBeInViewport();
    await picker.getByRole('button', { name: 'やめる', exact: true }).click();
    await expect(picker).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('リアクションを選ぶシート：選んだカスタム絵文字は、次に開いたとき、よく使う順で上に並ぶ', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events, ids } = eventsForInbox();
    const list = signed(ME.sk, { kind: 10030, tags: [['emoji', 'party', 'https://img.example/party.png'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: Math.floor(Date.now() / 1000) - 9000 });
    const relay = await connectRelay(page, [...events, list]);
    await useAuthenticator(context, page);
    await importAccount(page);

    await followsNote(page).click();
    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'リアクション', exact: true });
    await expect(picker.getByRole('button', { name: ':party:', exact: true })).toBeVisible();
    await expect(picker.locator('.emoji-button').nth(1)).toHaveAttribute('aria-label', ':party:');
    await picker.getByRole('button', { name: ':cat:', exact: true }).click();
    await expect.poll(() => published(relay, 7).length).toBe(1);
    expect(published(relay, 7)[0].tags).toEqual(expect.arrayContaining([['e', ids.bobNote], ['emoji', 'cat', 'https://img.example/cat.png']]));

    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();
    await expect(picker.locator('.emoji-button').nth(1)).toHaveAttribute('aria-label', ':cat:');
    await expect(picker.locator('.emoji-button').nth(2)).toHaveAttribute('aria-label', ':party:');
    expect(errors).toEqual([]);
  });

  test('リアクションを選ぶシート：カスタム絵文字の一覧を読めなかったら、その旨と「読み直す」を出し、読み直すと一覧が出る', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events } = eventsForInbox();
    const created = Math.floor(Date.now() / 1000) - 9000;
    const pets = signed(ME.sk, { kind: 30030, tags: [['d', 'pets'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: created });
    const list = signed(ME.sk, { kind: 10030, tags: [['a', `30030:${ME.pubkey}:pets`]], created_at: created });
    const relay = await connectRelay(page, [...events, pets, list]);
    relay.silentKinds.add(30030);
    await useAuthenticator(context, page);
    await importAccount(page);

    await followsNote(page).click();
    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'リアクション', exact: true });
    await expect(picker.getByText('カスタムリアクションを読めませんでした。標準の絵文字を出しています。')).toBeVisible({ timeout: 20_000 });
    await expect(picker.getByRole('button', { name: '👍', exact: true })).toBeVisible();

    relay.silentKinds.delete(30030);
    await picker.getByRole('button', { name: '読み直す', exact: true }).click();
    await expect(picker.getByRole('button', { name: ':cat:', exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(picker.getByText('カスタムリアクションを読めませんでした')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('新規ポスト：カスタム絵文字の一覧は、リアクションのシートと同じ格子で、よく使う順に出る', async ({ page, context }) => {
    const errors = trackErrors(page);
    await page.route('https://img.example/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
    const { events } = eventsForInbox();
    const list = signed(ME.sk, { kind: 10030, tags: [['emoji', 'party', 'https://img.example/party.png'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: Math.floor(Date.now() / 1000) - 9000 });
    const relay = await connectRelay(page, [...events, list]);
    await useAuthenticator(context, page);
    await importAccount(page);

    await followsNote(page).click();
    await page.getByRole('button', { name: 'その他の操作', exact: true }).click();
    await page.getByRole('dialog', { name: '投稿', exact: true }).getByRole('button', { name: 'リアクションを選ぶ', exact: true }).click();
    await page.getByRole('dialog', { name: 'リアクション', exact: true }).getByRole('button', { name: ':cat:', exact: true }).click();
    await expect.poll(() => published(relay, 7).length).toBe(1);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await dialog.getByRole('button', { name: 'カスタム絵文字', exact: true }).click();
    const panel = dialog.getByRole('group', { name: 'カスタム絵文字', exact: true });
    await expect(panel).toHaveCSS('display', 'grid');
    await expect(panel.locator('.emoji-button').nth(0)).toHaveAttribute('aria-label', ':cat:');
    await expect(panel.locator('.emoji-button').nth(1)).toHaveAttribute('aria-label', ':party:');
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

    await expect.poll(() => published(relay, 1).length).toBe(1);
    const [note] = published(relay, 1);
    expect(note.pubkey).toBe(ME.pubkey);
    expect(note.content).toBe('ありがとう');
    expect(note.tags).toEqual(expect.arrayContaining([['e', ids.bobNote, '', 'root'], ['p', BOB.pubkey]]));
    await expect(page.getByRole('dialog', { name: '返信', exact: true })).toHaveCount(0);
  });

  test('返信：キーボードが出ても、入力欄は見えている場所の中にある（返信先の行があり、画面が短くても）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    // 短い画面（SE 型の高さ）で、キーボードが出た状態。返信を開くと、入力欄にフォーカスが来る
    const area = { offsetTop: 0, height: 340 };
    await showVisibleArea(page, area);
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const reply = page.getByRole('dialog', { name: '返信', exact: true });
    await expect(reply.getByText('返信先：ボブ')).toBeVisible();
    await expect.poll(() => reply.evaluate((el) => el.getAnimations().length)).toBe(0); // 開くアニメーションが終わってから測る
    await expectTypingAreaShown(page, bodyField(reply), area);

    // 長く打っても、打っている行は見えている場所の中に残る
    await bodyField(reply).fill(Array.from({ length: 8 }, (_, index) => `行 ${index + 1}`).join('\n'));
    await expectTypingAreaShown(page, bodyField(reply), area, { atEnd: true });
  });

  test('新規ポスト：キーボードが出ても、入力欄は見えている場所の中にあり、打っている行も残る（issue #22）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    const area = { offsetTop: 0, height: 340 };
    await showVisibleArea(page, area);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0); // 開くアニメーションが終わってから測る
    await expectTypingAreaShown(page, bodyField(compose), area);

    // 長く打っても、打っている行は見えている場所の中に残る
    await bodyField(compose).fill(Array.from({ length: 8 }, (_, index) => `行 ${index + 1}`).join('\n'));
    await expectTypingAreaShown(page, bodyField(compose), area, { atEnd: true });
  });

  test('幅が変わったあと（回転など）も、本文の欄は中身の全部の高さを持つ（下の行が欄の中で隠れない）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
    const field = bodyField(compose);
    const long = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ'.repeat(2);
    await field.fill([long, long, long].join('\n'));

    // 幅を狭めて、見えている場所が変わったことを知らせる（実機では visualViewport の resize が来る）
    await page.setViewportSize({ width: 320, height: 812 });
    await page.evaluate(() => window.__fakeViewport.dispatchEvent(new Event('resize')));
    expect(await field.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  });

  test('キーボードが出て見えている場所が短いあいだは、項目のあいだと下の余白を詰めて、入力欄を広くする（issue #22）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    // ホームバーのある端末では、下の余白（safe-area）が 34px ある。キーボードが出ているあいだは、それを空けない
    await page.evaluate(() => document.documentElement.style.setProperty('--safe-bottom', '34px'));
    const area = { offsetTop: 0, height: 340 };
    await showVisibleArea(page, area);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
    await bodyField(compose).fill(Array.from({ length: 8 }, (_, index) => `行 ${index + 1}`).join('\n'));

    expect(await compose.locator('.compose__dock').evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom))).toBe(8);
    // 詰めたぶん、打っている行の上に 6 行ぶん見える（詰めないときは 4 行に届かない）
    const shown = await bodyField(compose).evaluate(
      (el, { top, bottom }) => {
        const pane = el.closest('.compose__page').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
        return { px: Math.min(box.bottom, pane.bottom, bottom) - Math.max(box.top, pane.top, top), line };
      },
      { top: area.offsetTop, bottom: area.offsetTop + area.height },
    );
    expect(shown.px).toBeGreaterThanOrEqual(shown.line * 6 - 1);
    await expectTypingAreaShown(page, bodyField(compose), area, { atEnd: true });
  });

  test('シートで指を動かしても、スクロールは後ろの一覧へ渡らない（overscroll を止める）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
    // 後ろの一覧が動くかは、iPhone の Safari でしか確かめられないので、スクロールの渡し先を止める値で確かめる
    const chain = await page.evaluate(() => ({
      sheet: getComputedStyle(document.querySelector('dialog.sheet.compose')).overscrollBehaviorY,
      page: getComputedStyle(document.querySelector('.compose__page')).overscrollBehaviorY,
    }));
    expect(chain).toEqual({ sheet: 'contain', page: 'contain' });
  });

  test('見出し・×↑の行・写真の行で指を動かしても、動きは後ろの一覧へ渡らない（指の動きは、シートが持つ）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    // キーボードが出ている高さで開く。本文ははみ出すので、本文の上の指の動きは、本文が受け取る
    await showVisibleArea(page, { offsetTop: 0, height: 340 });
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
    const prevented = await page.evaluate(() => {
      const dialog = document.querySelector('dialog.sheet.compose');
      // 指の動き（touchmove）を一つ作って、その場所で送る。取り消されたら、true を返す
      const move = (target) => {
        const touch = new Touch({ identifier: 1, target, clientX: 100, clientY: 100 });
        const event = new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      return {
        header: move(dialog.querySelector('.nav')),
        dock: move(dialog.querySelector('.compose__dock')),
        backdrop: move(dialog),
        body: move(dialog.querySelector('.compose__body')),
      };
    });
    expect(prevented).toEqual({ header: true, dock: true, backdrop: true, body: false });
  });

  test('新規ポストは、初めての投稿も公開の確認なしで送られる。二つ目も同じ', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('はじめての投稿');
    await sendButton(composeDialog(page)).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('二つ目の投稿');
    await sendButton(composeDialog(page)).click();
    await expect.poll(() => published(relay, 1).length).toBe(2);
    expect(published(relay, 1).map((event) => event.content)).toEqual(['はじめての投稿', '二つ目の投稿']);
    await expect(page.getByRole('dialog', { name: '投稿の前に' })).toHaveCount(0);
  });

  test('人の画面からブロックすると、ブロックの一覧（kind 10000）が、自分だけに見える形で送られ、ブロックの箱に出る', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    await followsNote(page).click();
    await page.locator('.from__link').click();
    await expect(page.getByRole('heading', { name: 'ボブ', exact: true, level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'その他', exact: true }).click();
    await page.getByRole('dialog', { name: 'ボブ', exact: true }).getByRole('button', { name: 'ブロックする', exact: true }).click();

    await expect.poll(() => published(relay, 10000).length).toBe(1);
    const [mutes] = published(relay, 10000);
    expect(mutes.pubkey).toBe(ME.pubkey);
    expect(JSON.stringify(mutes)).not.toContain(BOB.pubkey);
    expect(mutes.content).not.toBe('');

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
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    await bodyField(composeDialog(page)).fill('最初の投稿');
    await sendButton(composeDialog(page)).click();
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

  test('返信：キーボードが出ると、「返信」の見出しと「返信先」の行は切れて残らず、打つ欄は 3 行ぶん見える', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    for (const height of [340, 360, 430]) {
      const area = { offsetTop: 0, height };
      await showVisibleArea(page, area);
      await page.getByRole('button', { name: '返信', exact: true }).click();
      const reply = page.getByRole('dialog', { name: '返信', exact: true });
      await expect.poll(() => reply.evaluate((el) => el.getAnimations().length)).toBe(0);
      await expectTypingAreaShown(page, bodyField(reply), area);
      await expectHeadersNotCut(bodyField(reply));

      await bodyField(reply).fill(Array.from({ length: 8 }, (_, index) => `行 ${index + 1}`).join('\n'));
      await expectTypingAreaShown(page, bodyField(reply), area, { atEnd: true });
      await expectHeadersNotCut(bodyField(reply));

      await bodyField(reply).fill('');
      await reply.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(reply).toHaveCount(0);
    }
  });

  test('新規ポスト：キーボードが出ると、見出しは切れて残らない（見えるか、全部隠れる）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    for (const height of [300, 430]) {
      const area = { offsetTop: 0, height };
      await showVisibleArea(page, area);
      await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
      const compose = composeDialog(page);
      await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
      await expectHeadersNotCut(bodyField(compose));

      await bodyField(compose).fill(Array.from({ length: 8 }, (_, index) => `行 ${index + 1}`).join('\n'));
      await expectTypingAreaShown(page, bodyField(compose), area, { atEnd: true });
      await expectHeadersNotCut(bodyField(compose));

      await bodyField(compose).fill('');
      await compose.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(compose).toHaveCount(0);
    }
  });

  test('キーボードが出ているあいだ、シートの上端は見えている場所の近く（余白 8px）にあり、ステータスバー（safe-top）の下に置く', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await showVisibleArea(page, { offsetTop: 0, height: 340 });
    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const compose = composeDialog(page);
    await expect.poll(() => compose.evaluate((el) => el.getAnimations().length)).toBe(0);
    const top = () => compose.evaluate((el) => el.getBoundingClientRect().top);
    expect(await top()).toBeCloseTo(8, 0);
    // ホーム画面のアプリ（ノッチのある端末）では、上の 47px がステータスバー。シートは、その下に置く
    await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '47px'));
    expect(await top()).toBeCloseTo(47, 0);
  });

  test('返信：キーボードが出ていても、開いたときは「返信」の見出しと「返信先」の行が全部見える（340px と 360px）', async ({ page, context }) => {
    await useFakeKeyboard(page);
    await enterInbox(page, context);
    await followsNote(page).click();
    await expect(page.locator('.reader__body')).toBeVisible();
    for (const height of [340, 360]) {
      const area = { offsetTop: 0, height };
      await showVisibleArea(page, area);
      await page.getByRole('button', { name: '返信', exact: true }).click();
      const reply = page.getByRole('dialog', { name: '返信', exact: true });
      await expect.poll(() => reply.evaluate((el) => el.getAnimations().length)).toBe(0);
      await expect(bodyField(reply)).toBeFocused();
      const items = await headerShown(bodyField(reply));
      expect(items.map(({ shown, height }) => shown - height)).toEqual(items.map(() => 0));
      await expectTypingAreaShown(page, bodyField(reply), area);

      await bodyField(reply).fill('');
      await reply.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(reply).toHaveCount(0);
    }
  });
});
