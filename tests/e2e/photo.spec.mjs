// 写真：選ぶ → 一行で「写真を送る」→ 描き直して（位置情報を消して）share.yabu.me へ → URL を本文の末尾に入れて公開。
// share.yabu.me は、page.route で代える（送られた認証と写真は、ここで確かめる）。
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ME, enterInbox } from '../support/app-helpers.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';
import { verifyEvent } from '../support/signing.mjs';

const UPLOAD_URL = 'https://share.yabu.me/api/v2/media';
const PROCESSING = 'https://share.yabu.me/media/9d2c1e';
const FINAL = 'https://share.yabu.me/f/9d2c1e.jpg';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Content-Type', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const NOTE = '写真は公開され、一覧にも出ます。位置情報などは消してから送ります。';

const published = (relay, kind) => relay.published.filter((event) => event.kind === kind);
const composeDialog = (page) => page.getByRole('dialog', { name: '新規ポスト', exact: true });
const sendButton = (dialog) => dialog.getByRole('button', { name: '送信', exact: true });
const bodyField = (dialog) => dialog.getByRole('textbox', { name: '本文', exact: true });
const confirmFirstPost = (page) => page.getByRole('dialog', { name: '投稿の前に' }).getByRole('button', { name: '投稿する', exact: true });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// 受け付けの応答（202 で、処理が済む場所を返す）と、処理中・済んだ応答
const accepted = () => ({ status: 202, body: { status: 'processing', message: '受け付けました', processing_url: PROCESSING, payment_request: null, nip94_event: null } });
const processing = () => ({ status: 202, body: { status: 'processing', percentage: 50 } });
const done = () => ({ status: 200, body: { status: 'success', nip94_event: { tags: [['url', FINAL], ['m', 'image/jpeg']] } } });

// share.yabu.me の代わり。送られた要求を記録し、応答は関数で決める（処理の場所への要求は pollReplies）
async function serveShare(page, { uploadReply, pollReplies }) {
  const share = { uploads: [], polls: 0 };
  await page.route('https://share.yabu.me/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.url() === UPLOAD_URL && request.method() === 'POST') {
      share.uploads.push(request);
      const { status, body } = uploadReply();
      return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    }
    if (request.url() === PROCESSING) {
      share.polls += 1;
      const { status, body } = await pollReplies(share.polls);
      return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    }
    return route.fulfill({ status: 404, headers: CORS });
  });
  return share;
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

// multipart の file の部分（ヘッダーと、中身のバイト列）
function filePart(body, contentType) {
  const boundary = contentType.split('boundary=')[1];
  const start = body.indexOf(`--${boundary}\r\n`);
  const headerEnd = body.indexOf('\r\n\r\n', start);
  const end = body.indexOf(`\r\n--${boundary}`, headerEnd + 4);
  return { headers: body.subarray(start, headerEnd).toString('utf8'), bytes: body.subarray(headerEnd + 4, end) };
}

// 写真のボタンを押し、開いた選択の画面に、写真を渡す
async function attachPhoto(page, dialog, file) {
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: '写真を添える', exact: true }).click();
  await (await chooser).setFiles(file);
}

test.describe('写真', () => {
  test('写真は、位置情報を消して描き直され、署名して share.yabu.me に送られ、URL が本文の末尾に入って公開される', async ({ page, context }) => {
    const errors = trackErrors(page);
    const { relay } = await enterInbox(page, context);
    const photo = await photoWithLocation(page);
    expect(photo.includes('TESTGPSMARKER')).toBe(true); // 差し込んだ位置情報は、送る前には確かに入っている
    const share = await serveShare(page, { uploadReply: accepted, pollReplies: (n) => (n < 2 ? processing() : done()) });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('今日の写真');
    await attachPhoto(page, dialog, { name: 'IMG_0001.JPG', mimeType: 'image/jpeg', buffer: photo });
    await expect(dialog.getByText(NOTE)).toBeVisible();
    await expect(sendButton(dialog)).toBeDisabled(); // 写真がまだ送られていないあいだは、送れない

    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(bodyField(dialog)).toHaveValue(`今日の写真\n${FINAL}`, { timeout: 15_000 });
    await expect(dialog.getByRole('img', { name: '選んだ写真' })).toBeHidden();
    await expect(sendButton(dialog)).toBeEnabled();

    // 認証：NIP-98（送り先・POST・写真のハッシュ）。署名は本物
    expect(share.uploads).toHaveLength(1);
    const request = share.uploads[0];
    const auth = request.headers().authorization;
    expect(auth).toMatch(/^Nostr /);
    const event = JSON.parse(Buffer.from(auth.slice('Nostr '.length), 'base64').toString('utf8'));
    expect(event).toEqual(expect.objectContaining({ kind: 27235, pubkey: ME.pubkey, content: '' }));
    expect(event.tags).toEqual([
      ['u', UPLOAD_URL],
      ['method', 'POST'],
      ['payload', expect.any(String)],
    ]);
    expect(verifyEvent(event)).toBe(true);

    // 写真：描き直されている（位置情報なし、JPEG、元の名前は送らない）。ハッシュは認証の payload と合う
    const { headers, bytes } = filePart(request.postDataBuffer(), request.headers()['content-type']);
    expect(headers).toContain('name="file"');
    expect(headers).toContain('filename="photo.jpg"');
    expect(headers).not.toContain('IMG_0001');
    expect(bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(bytes.includes('Exif')).toBe(false);
    expect(bytes.includes('TESTGPSMARKER')).toBe(false);
    expect(event.tags.find((tag) => tag[0] === 'payload')[1]).toBe(sha256(bytes));
    expect(share.polls).toBe(2); // 処理が済むまで待ってから、URL を使った

    // 公開：本文と写真の URL が、一つの投稿になる（初めての投稿の確認を通す）
    await sendButton(dialog).click();
    await confirmFirstPost(page).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(`今日の写真\n${FINAL}`);
    expect(errors).toEqual([]);
  });

  test('写真を送れなかったときは、理由を一行に出し、本文には URL を入れず、送信も押せない。取り消すと、送れる', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    const share = await serveShare(page, { uploadReply: () => ({ status: 402, body: { message: 'payment required' } }), pollReplies: () => done() });
    const photo = await photoWithLocation(page);

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('そのまま');
    await attachPhoto(page, dialog, { name: 'IMG_0002.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();

    await expect(dialog.getByText('このサーバーでは、写真を送るのに支払いが必要です。写真は添えられません。')).toBeVisible();
    await expect(bodyField(dialog)).toHaveValue('そのまま');
    await expect(sendButton(dialog)).toBeDisabled();
    expect(share.uploads).toHaveLength(1);

    await dialog.getByRole('button', { name: '取り消す', exact: true }).click();
    await expect(dialog.getByRole('img', { name: '選んだ写真' })).toBeHidden();
    await expect(sendButton(dialog)).toBeEnabled();
    expect(published(relay, 1)).toEqual([]);
  });

  test('写真でないファイルは、読めないと伝え、送らない', async ({ page, context }) => {
    await enterInbox(page, context);
    const share = await serveShare(page, { uploadReply: accepted, pollReplies: () => done() });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await attachPhoto(page, dialog, { name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from('ただのメモ') });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();

    await expect(dialog.getByText('この写真は読めませんでした。ほかの写真を選んでください。')).toBeVisible();
    expect(share.uploads).toHaveLength(0);
  });

  test('写真を送っているあいだは閉じられず、送り終わると URL が本文に入る', async ({ page, context }) => {
    const { relay } = await enterInbox(page, context);
    const photo = await photoWithLocation(page);
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await serveShare(page, {
      uploadReply: accepted,
      pollReplies: async () => {
        await gate; // 処理が済むまで、待たせる
        return done();
      },
    });

    await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
    const dialog = composeDialog(page);
    await bodyField(dialog).fill('送る途中');
    await attachPhoto(page, dialog, { name: 'IMG_0003.JPG', mimeType: 'image/jpeg', buffer: photo });
    await dialog.getByRole('button', { name: '写真を送る', exact: true }).click();
    await expect(dialog.getByText('写真を送っています。終わるまで、このまま待ってください。')).toBeVisible();

    // 閉じるを押しても、シートは出ず、閉じられない（写真の URL が本文に入らないまま残らないように）
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(page.getByText('書きかけの投稿があります。')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    release();
    await expect(bodyField(dialog)).toHaveValue(`送る途中\n${FINAL}`, { timeout: 15_000 });
    await sendButton(dialog).click();
    await confirmFirstPost(page).click();
    await expect.poll(() => published(relay, 1).length).toBe(1);
    expect(published(relay, 1)[0].content).toBe(`送る途中\n${FINAL}`);
  });
});
