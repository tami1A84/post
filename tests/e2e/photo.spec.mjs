// 写真：選ぶ → 「写真を送る」→ 描き直して（位置情報を消して）、ご自身の Blossom サーバーへ → 送れたら、欄に画像を出す。
// 送信で、写真の URL を本文の末尾に一行で付けて公開する（欄には URL の文字を出さない）。
// 送り先は、ご自身の kind:10063（BUD-03）。Blossom は、page.route で代える（送られた認証と写真は、ここで確かめる）。
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ME, enterInbox } from '../support/app-helpers.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';
import { signed, verifyEvent } from '../support/signing.mjs';

const SERVER = 'https://blossom.example.test';
const UPLOAD_URL = `${SERVER}/upload`;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Content-Type', 'access-control-allow-methods': 'GET, PUT, OPTIONS' };
const WARNING = '一覧にも出ます'; // 写真の注意の文。出さない（オーナーの指示、2026-12-20）

// ご自身の送り先の一覧（BUD-03）。テストのリレーに置く
const serverList = () => signed(ME.sk, { kind: 10063, tags: [['server', SERVER]] });
const DEFAULT_SERVER = 'https://blossoml3001.site'; // 一覧がないときの規定のサーバー
const FINAL = `${SERVER}/9d2c1e.jpg`; // 受け付けた写真の場所（固定。返事の sha256 は、送られた写真のもの）

const published = (relay, kind) => relay.published.filter((event) => event.kind === kind);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const authEventOf = (header) => JSON.parse(Buffer.from(header.slice('Nostr '.length), 'base64').toString('utf8'));
const composeDialog = (page) => page.getByRole('dialog', { name: '新規ポスト', exact: true });
const sendButton = (dialog) => dialog.getByRole('button', { name: '送信', exact: true });
const bodyField = (dialog) => dialog.getByRole('textbox', { name: '本文', exact: true });
const photoOf = (dialog) => dialog.getByRole('img', { name: '選んだ写真', exact: true });


// Blossom サーバーの代わり。送られた要求を記録し、PUT /upload の応答は uploadReply で決める（省くと受け付ける）。
// 受け付けた写真の場所（/<sha256>.jpg）は、image の中身を返す（欄の画像が、本当に読めることを確かめるため）
async function serveBlossom(page, { uploadReply, image, server = SERVER }) {
  const blossom = { uploads: [] };
  const location = `${server}/9d2c1e.jpg`;
  await page.route(`${server}/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.url() === `${server}/upload` && request.method() === 'PUT') {
      blossom.uploads.push(request);
      const bytes = request.postDataBuffer();
      const hash = sha256(bytes);
      const reply = uploadReply ? await uploadReply(hash) : { status: 200, body: { url: location, sha256: hash, size: bytes.length, type: 'image/jpeg', uploaded: 1_800_000_000 } };
      return route.fulfill({ status: reply.status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(reply.body) });
    }
    if (request.method() === 'GET' && request.url() === location && image) {
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: image });
    }
    return route.fulfill({ status: 404, headers: CORS });
  });
  return blossom;
}

// 写真（JPEG）を、ブラウザの canvas で作り、位置情報の入った Exif（APP1）を差し込む
async function photoWithLocation(page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 80;
    const context = canvas.getContext('2d');
    context.fillStyle = '#c33';
    context.fillRect(0, 0, 120, 80);
    return canvas.toDataURL('image/jpeg', 0.9);
  });
  const jpeg = Buffer.from(dataUrl.split(',')[1], 'base64');
  const exif = Buffer.from('Exif\0\0TESTGPSMARKER 35.6812,139.7671', 'latin1');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(exif.length + 2);
  // SOI（FF D8）のあとに APP1 を入れる
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, exif, jpeg.subarray(2)]);
}

// 写真のボタンを押し、開いた選択の画面に、写真を渡す
async function attachPhoto(page, dialog, file) {
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: '写真か動画を添える', exact: true }).click();
  await (await chooser).setFiles(file);
}

// 見えている場所（visualViewport）を変える。キーボードが出ると縮み、入力の欄を見せるために下へずれることもある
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

// シートは、見えている場所に合わせる。下端は見えている場所の下（キーボードの上）に来る。
// 上端は、キーボードが出ているあいだは見えている場所の上端の近く（8px。compose--short で上げる。ステータスバーの下に置く）
async function expectSheetInArea(dialog, { offsetTop, height }) {
  const bottom = async () => {
    const box = await dialog.boundingBox();
    return box.y + box.height;
  };
  await expect.poll(bottom).toBeCloseTo(offsetTop + height, 0);
  const box = await dialog.boundingBox();
  expect(box.y).toBeCloseTo(offsetTop + 8, 0);
  const close = await dialog.getByRole('button', { name: '閉じる', exact: true }).boundingBox();
  const addPhoto = await dialog.getByRole('button', { name: '写真か動画を添える', exact: true }).boundingBox();
  expect(close.y).toBeGreaterThanOrEqual(offsetTop); // × は見えている場所の中にある
  expect(addPhoto.y + addPhoto.height).toBeLessThanOrEqual(offsetTop + height); // 写真のボタンは、キーボードの上にある
}

test.describe('写真', () => {
  test('写真は、位置情報を消して描き直され、ご自身のサーバー一覧の先頭へ、署名して送られる。送れたら欄に画像が出て、送信で本文の末尾に URL が付いて公開される', async ({ page, context }) => {
    const errors = trackErrors(page);
    const { relay } = await enterInbox(page, context, { extra: [serverList()] });
    const photo = await photoWithLocation(page);
    expect(photo.includes('TESTGPSMARKER')).toBe(true); // 差し込んだ位置情報は、送る前には確かに入っている
    const blossom = await serveBlossom(page, { image: photo });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('今日の写真');
    await attachPhoto(page, dialog, { name: 'IMG_0001.JPG', mimeType: 'image/jpeg', buffer: photo });
    await expect(dialog.getByText(WARNING)).toHaveCount(0); // 写真を選んでも、注意の文は出ない
    await expect(sendButton(dialog)).toBeDisabled(); // 写真がまだ送られていないあいだは、送れない

    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(dialog.getByText('送っています…')).toBeVisible();
    // 送り終わると、欄に画像が出る。本文には、URL の文字は入らない
    await expect(photoOf(dialog)).toHaveAttribute('src', FINAL, { timeout: 15_000 });
    await expect.poll(() => photoOf(dialog).evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(bodyField(dialog)).toHaveValue('今日の写真');
    await expect(dialog.getByRole('button', { name: '写真を送る', exact: true })).toBeHidden();
    await expect(dialog.getByText(WARNING)).toHaveCount(0);
    await expect(sendButton(dialog)).toBeEnabled();
    // 送り終わった写真の欄は、下までスクロールしなくても見える（取り消すは、写真か動画を添えるボタンの上にある）
    const cancel = await dialog.getByRole('button', { name: '取り消す', exact: true }).boundingBox();
    const addPhotoButton = await dialog.getByRole('button', { name: '写真か動画を添える', exact: true }).boundingBox();
    expect(cancel.y + cancel.height).toBeLessThanOrEqual(addPhotoButton.y);

    // 認証：NIP-98（送り先・POST・写真のハッシュ）。署名は本物
    // 認証：BUD-02（kind 24242。t は upload、x は写真のハッシュ、expiration あり）。署名は本物
    expect(blossom.uploads).toHaveLength(1);
    const request = blossom.uploads[0];
    expect(request.method()).toBe('PUT');
    const auth = request.headers().authorization;
    expect(auth).toMatch(/^Nostr /);
    const event = authEventOf(auth);
    expect(event).toEqual(expect.objectContaining({ kind: 24242, pubkey: ME.pubkey, content: expect.any(String) }));
    expect(event.tags.find((tag) => tag[0] === 't')).toEqual(['t', 'upload']);
    expect(event.tags.find((tag) => tag[0] === 'expiration')).toBeDefined();
    expect(verifyEvent(event)).toBe(true);

    // 写真：描き直されている（位置情報なし、JPEG）。本体のハッシュは認証の x と合う
    const bytes = request.postDataBuffer();
    expect(request.headers()['content-type']).toBe('image/jpeg');
    expect(bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(bytes.includes('Exif')).toBe(false);
    expect(bytes.includes('TESTGPSMARKER')).toBe(false);
    expect(event.tags.find((tag) => tag[0] === 'x')[1]).toBe(sha256(bytes));

    // 公開：本文の末尾に写真の URL が一行で付く
    await sendButton(dialog).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(`今日の写真\n${FINAL}`);
    expect(errors).toEqual([]);
  });

  test('送り先の一覧（kind:10063）がなければ、規定のサーバーに送り、送れたら欄に画像が出る', async ({ page, context }) => {
    await enterInbox(page, context); // 一覧は置かない
    const photo = await photoWithLocation(page);
    const blossom = await serveBlossom(page, { image: photo, server: DEFAULT_SERVER });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('規定のサーバー');
    await attachPhoto(page, dialog, { name: 'IMG_0006.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();

    await expect(photoOf(dialog)).toHaveAttribute('src', `${DEFAULT_SERVER}/9d2c1e.jpg`, { timeout: 15_000 });
    expect(blossom.uploads).toHaveLength(1);
    expect(blossom.uploads[0].url()).toBe(`${DEFAULT_SERVER}/upload`);
  });

  test('写真を送れなかったときは、理由を欄に出し、本文はそのまま。送信は押せず、取り消すと送れる', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context, { extra: [serverList()] });
    const photo = await photoWithLocation(page);
    const blossom = await serveBlossom(page, { uploadReply: () => ({ status: 402, body: { message: 'payment required' } }), image: photo });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('そのまま');
    await attachPhoto(page, dialog, { name: 'IMG_0002.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();

    await expect(dialog.getByText('このサーバーでは、写真を送るのに支払いが必要です。写真は添えられません。')).toBeVisible();
    await expect(bodyField(dialog)).toHaveValue('そのまま');
    await expect(sendButton(dialog)).toBeDisabled();
    expect(blossom.uploads).toHaveLength(1);

    await dialog.getByRole('button', { name: '取り消す', exact: true }).click();
    await expect(photoOf(dialog)).toBeHidden();
    await expect(sendButton(dialog)).toBeEnabled();
    expect(published(relay, 1)).toEqual([]);
  });

  test('写真でないファイルは、読めないと伝え、送らない', async ({ page, context }) => {
    await enterInbox(page, context, { extra: [serverList()] });
    const blossom = await serveBlossom(page, {});

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await attachPhoto(page, dialog, { name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from('ただのメモ') });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();

    await expect(dialog.getByText('この写真は読めませんでした。ほかの写真を選んでください。')).toBeVisible();
    expect(blossom.uploads).toHaveLength(0);
  });

  test('写真を送っているあいだは閉じられず、送り終わると欄に画像が出て、送信で本文の末尾に URL が付く', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context, { extra: [serverList()] });
    const photo = await photoWithLocation(page);
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await serveBlossom(page, {
      uploadReply: async (hash) => {
        await gate; // 受け付けられるまで、待たせる
        return { status: 200, body: { url: FINAL, sha256: hash, type: 'image/jpeg', uploaded: 1_800_000_000 } };
      },
      image: photo,
    });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('送る途中');
    await attachPhoto(page, dialog, { name: 'IMG_0003.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(dialog.getByText('送っています…')).toBeVisible();

    // 閉じるを押しても、シートは出ず、閉じられない（写真が、本文にも下書きにも入らないまま残らないように）
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(page.getByText('書きかけの投稿があります。')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    release();
    await expect(photoOf(dialog)).toHaveAttribute('src', FINAL, { timeout: 15_000 });
    await expect(bodyField(dialog)).toHaveValue('送る途中');
    await sendButton(dialog).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(`送る途中\n${FINAL}`);
  });

  test('本文がなくても、写真だけで送れる', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context, { extra: [serverList()] });
    const photo = await photoWithLocation(page);
    await serveBlossom(page, { image: photo });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await expect(sendButton(dialog)).toBeDisabled(); // 本文も写真もないときは、送れない
    await attachPhoto(page, dialog, { name: 'IMG_0005.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(photoOf(dialog)).toHaveAttribute('src', FINAL, { timeout: 15_000 });
    await expect(sendButton(dialog)).toBeEnabled();

    await sendButton(dialog).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(FINAL);
  });

  test('写真を添えた下書きは、続きを開くと写真が欄に出て、送ると本文の末尾に URL が付く', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context, { extra: [serverList()] });
    const photo = await photoWithLocation(page);
    await serveBlossom(page, { image: photo });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('下書きの写真');
    await attachPhoto(page, dialog, { name: 'IMG_0004.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(photoOf(dialog)).toHaveAttribute('src', FINAL, { timeout: 15_000 });

    // 閉じて、下書きに保存する。写真は、送り終わった URL のまま下書きに残る
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '下書きを保存', exact: true }).click();
    await expect(page.getByText('下書きに保存しました')).toBeVisible();
    await expect(dialog).toBeHidden();

    await page.goto('/#/box/drafts');
    const draft = page.locator('button.row--draft', { hasText: '下書きの写真' });
    await expect(draft).toBeVisible();
    await draft.click();
    const reopened = composeDialog(page);
    await expect(photoOf(reopened)).toHaveAttribute('src', FINAL);
    await expect(bodyField(reopened)).toHaveValue('下書きの写真');

    await sendButton(reopened).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(`下書きの写真\n${FINAL}`);
  });

  test('キーボードが出ても、シートは見えている場所に合わせ、見出しと × は見えたまま、下端がキーボードの上に来る', async ({ page, context }) => {
    // キーボードが出たときの見え方（visualViewport）を、ここで作る。見えている場所は、テストから変えられる
    await page.addInitScript(() => {
      const viewport = new EventTarget();
      viewport.offsetTop = 0;
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
      window.__fakeViewport = viewport;
    });
    await enterInbox(page, context);
    const screenHeight = await page.evaluate(() => window.innerHeight);
    await showVisibleArea(page, { offsetTop: 0, height: screenHeight }); // キーボードがないときの見えている場所は、画面と同じ

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations().length)).toBe(0); // 開くアニメーションが終わってから測る
    const before = await dialog.boundingBox();
    expect(Math.abs(before.y + before.height - screenHeight)).toBeLessThan(1); // キーボードがないとき、下端は画面の下

    // 見えている場所が、キーボードの分だけ縮む
    const keyboard = 300;
    await showVisibleArea(page, { offsetTop: 0, height: screenHeight - keyboard });
    await expectSheetInArea(dialog, { offsetTop: 0, height: screenHeight - keyboard });

    // 見えている場所が下へずれる（入力の欄を見せるため、iPhone が動かすことがある）。シートの上端も、いっしょに下がる
    await showVisibleArea(page, { offsetTop: 40, height: screenHeight - keyboard });
    await expectSheetInArea(dialog, { offsetTop: 40, height: screenHeight - keyboard });
  });
});
