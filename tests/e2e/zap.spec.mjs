// ZAP（flow.zap、issue #23・#27）：投稿の ₿ から、金額を入れて送る。送るたびに Face ID で確かめる。
// 払い方は、ウォレット（NWC）がつながっていれば、アプリの中で払う。つながっていなければ、請求書をコピーして、ほかのウォレットで払う。
// 依頼（kind 9734）は公開のリレーに出さない。署名して、受け取る人の窓口（LNURL-pay）に渡すだけ。払いの依頼は、ウォレットのリレーにだけ届く。
import { expect, test } from '@playwright/test';
import { publicKeyOf } from '../../app/local-sign.js';
import { BOB, ME, eventsForInbox, importAccount, seed } from '../support/app-helpers.mjs';
import { nwcWallet } from '../support/nwc-wallet.mjs';
import { trackErrors, useAuthenticator } from '../support/passkey-helpers.mjs';
import { statefulRelay, stubRelays } from '../support/relay-mock.mjs';
import { signed, verifyEvent } from '../support/signing.mjs';

const NWC_HOST = 'nwc.example.test';
const LN_HOST = 'ln.example.test';
const LN_ADDRESS = `bob@${LN_HOST}`;
const SERVICE_PUB = publicKeyOf('0'.repeat(62) + '63'); // 窓口が Zap の記録に署名する鍵（nostrPubkey）
const WALLET_SECRET = '0'.repeat(62) + '51';
const WALLET_PUB = publicKeyOf(WALLET_SECRET);
const CLIENT_SECRET = 'cd'.repeat(32); // NWC の接続情報の秘密（この端末だけに残る）
const NWC_URI = `nostr+walletconnect://${WALLET_PUB}?relay=${encodeURIComponent(`wss://${NWC_HOST}/`)}&secret=${CLIENT_SECRET}`;
const INVOICE = 'lnbc100n1pjzapzap0000000000000000000000000000000000000000000000000';
const PREIMAGE = 'ab'.repeat(32);
const RANGE_TEXT = 'この人が受け取れるのは 1〜100,000,000 sats です。';
const REFUSED_TEXT = 'ウォレットが支払いを断りました。残高とウォレットの設定を確かめてください。';
// 請求書は長いので、前と後ろだけを画面に出す（sheet の shortInvoice と同じ）
const shortInvoice = (invoice) => `${invoice.slice(0, 28)}…${invoice.slice(-10)}`;

// 受信のテストの投稿。ボブの名前と、ライトニングアドレス（ZAP の受け取り先）を載せる。キャロルには載せない
function eventsWithLightning() {
  const { events } = eventsForInbox();
  const profile = signed(BOB.sk, {
    kind: 0,
    content: JSON.stringify({ name: 'ボブ', lud16: LN_ADDRESS }),
    created_at: Math.floor(Date.now() / 1000) - 300,
  });
  return events.filter((event) => !(event.kind === 0 && event.pubkey === BOB.pubkey)).concat(profile);
}

// 窓口（LNURL-pay）の代わり。依頼（nostr）と金額を記録し、請求書を返す
async function routeLightning(page, requests) {
  await page.route(`https://${LN_HOST}/**`, (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': '*' };
    if (url.pathname === '/.well-known/lnurlp/bob') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers,
        body: JSON.stringify({
          tag: 'payRequest',
          callback: `https://${LN_HOST}/lnurlp/cb`,
          minSendable: 1000,
          maxSendable: 100000000000,
          metadata: JSON.stringify([['text/plain', 'bob']]),
          commentAllowed: 0,
          allowsNostr: true,
          nostrPubkey: SERVICE_PUB,
        }),
      });
    }
    if (url.pathname === '/lnurlp/cb') {
      requests.push(Object.fromEntries(url.searchParams));
      return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ pr: INVOICE }) });
    }
    return route.fulfill({ status: 404, headers, body: '{}' });
  });
}

// 受信に入る。リレーは、ボブの投稿を置いたものを使う。ウォレットがあれば、そのリレーにもつなぐ。Face ID の回数を数える
async function enter(page, context, { wallet = null } = {}) {
  const errors = trackErrors(page);
  const relay = statefulRelay();
  seed(relay, eventsWithLightning());
  const relays = { 'directory.yabu.me': relay.handler, 'yabu.me': relay.handler };
  if (wallet) relays[NWC_HOST] = wallet.handler;
  await stubRelays(page, relays);
  const cdp = await useAuthenticator(context, page);
  let faceIds = 0;
  cdp.on('WebAuthn.credentialAsserted', () => {
    faceIds += 1;
  });
  await importAccount(page);
  return { errors, relay, faceIds: () => faceIds };
}

const followsNote = (page) => page.getByRole('link', { name: /フォローの投稿です/ });
const zapButton = (page) => page.getByRole('button', { name: 'ZAP', exact: true });
const zapSheet = (page) => page.getByRole('dialog', { name: 'ZAP', exact: true });
const amountField = (sheet) => sheet.getByLabel('金額（sats）', { exact: true });
const sendButton = (sheet) => sheet.getByRole('button', { name: '送る', exact: true });
const storedWallet = (page, pubkey) => page.evaluate((key) => localStorage.getItem(key), `post.nwc.${pubkey}`);
// 画面の切り替え（左右のスライド）が終わってから撮る。撮るための待ちで、判定には使わない
const settleScreen = (page) => page.waitForTimeout(600);

test('ZAP：ウォレットをつないで、アプリの中で払う。依頼は署名して相手の読み先へ、払いはウォレットへ', async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE });
  const requests = [];
  await routeLightning(page, requests);
  const { errors, relay, faceIds } = await enter(page, context, { wallet });

  // ライトニングアドレスのある人の投稿では、₿ が押せる
  await followsNote(page).click();
  await expect(zapButton(page)).toBeEnabled();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('01-reader-zap-enabled.png') });

  // シートは金額が空で開く。受け取れる範囲を読んでから出し、金額を入れるまで「送る」は押せない
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await expect(amountField(sheet)).toHaveValue('');
  await expect(sheet.getByText(RANGE_TEXT)).toBeVisible();
  await expect(sendButton(sheet)).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('02-zap-sheet-empty.png') });

  // ウォレットをつなぐ。保存の前に、ウォレットへ接続の確認（get_info）を送る。つながると、ホストの名前だけ出す
  await sheet.getByLabel('ウォレットの接続情報', { exact: true }).fill(NWC_URI);
  await sheet.getByRole('button', { name: '接続する', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('ウォレットとつながりました。');
  await expect(sheet.getByText(`ウォレット：つながっています（${NWC_HOST}）`)).toBeVisible();
  expect(wallet.methods).toEqual(['get_info']);
  expect(await storedWallet(page, ME.pubkey)).toBe(NWC_URI);

  // 金額を入れる。範囲の中なら「送る」が押せる
  await amountField(sheet).fill('100');
  await expect(sendButton(sheet)).toBeEnabled();

  // 送る：Face ID を1回求め、依頼に署名して窓口へ。請求書は、つながっているウォレットで払う
  const before = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('ZAP を送りました。');
  expect(faceIds() - before).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('03-zap-sent.png') });

  // 依頼（kind 9734）は、署名が正しく、相手・金額・読み先が入っていて、内容は空。窓口には、その依頼と金額が届いた
  expect(requests).toHaveLength(1);
  expect(requests[0].amount).toBe('100000');
  const request = JSON.parse(requests[0].nostr);
  expect(verifyEvent(request)).toBe(true);
  expect(request).toMatchObject({ kind: 9734, pubkey: ME.pubkey, content: '' });
  expect(request.tags).toEqual([
    ['p', BOB.pubkey],
    ['amount', '100000'],
    ['relays', 'wss://yabu.me/'],
  ]);

  // 払いの依頼は、ウォレットのリレーにだけ届く（接続の確認と、払い）。請求書は、ウォレットが開けたもの（NIP-04 で暗号化）
  expect(wallet.methods).toEqual(['get_info', 'pay_invoice']);
  expect(wallet.paid).toEqual([INVOICE]);
  for (const sent of wallet.requests) {
    expect(sent.kind).toBe(23194);
    expect(sent.tags).toContainEqual(['p', WALLET_PUB]);
    expect(sent.content).toContain('?iv=');
  }
  // 依頼（9734）も、払いの依頼（23194）も、公開のリレーには出ない。接続情報は、画面にも、リレーに送ったものにも入らない
  expect(relay.published.filter((event) => event.kind === 9734 || event.kind === 23194)).toEqual([]);
  expect(await page.content()).not.toContain(CLIENT_SECRET);
  for (const event of relay.published) expect(JSON.stringify(event)).not.toContain(CLIENT_SECRET);

  // 鍵とセキュリティで、つながっているウォレットを見る（ホストの名前だけ）。外すと、この端末の接続が消える
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await page.goto('/#/keys');
  const walletCell = page.locator('div.cell', { hasText: 'ZAP のウォレット' });
  await expect(walletCell).toContainText(NWC_HOST);
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('04-keys-wallet-connected.png') });
  await page.getByRole('button', { name: 'ウォレットの接続を外す', exact: true }).click();
  await expect(walletCell).toContainText('つないでいません');
  expect(await storedWallet(page, ME.pubkey)).toBeNull();
  expect(errors).toEqual([]);
});

test('ZAP：ウォレットがないときは、請求書を見せてコピーできる。送るたびに Face ID を求める', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const requests = [];
  await routeLightning(page, requests);
  const { errors, faceIds } = await enter(page, context);
  await followsNote(page).click();
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await expect(sheet.getByText(RANGE_TEXT)).toBeVisible();
  // つながっているウォレットはないので、接続の欄が出ている
  await expect(sheet.getByLabel('ウォレットの接続情報', { exact: true })).toBeVisible();

  await amountField(sheet).fill('100');
  const before = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('請求書をコピーして、ウォレットで払ってください。');
  await expect(sheet.getByText(shortInvoice(INVOICE))).toBeVisible();
  expect(faceIds() - before).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('05-invoice.png') });

  await sheet.getByRole('button', { name: '請求書をコピー', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('コピーしました');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INVOICE);
  expect(requests).toHaveLength(1);
  expect(requests[0].amount).toBe('100000');

  // 請求書を出したあとは「送る」が押せない（二重に請求しないため）。閉じて開き直すと、金額は空に戻り、もう一度 Face ID を求める
  await expect(sendButton(sheet)).toBeDisabled();
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await zapButton(page).click();
  await expect(amountField(sheet)).toHaveValue('');
  await amountField(sheet).fill('21');
  const again = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('請求書をコピーして、ウォレットで払ってください。');
  expect(faceIds() - again).toBe(1);
  expect(requests.map((query) => query.amount)).toEqual(['100000', '21000']);
  expect(errors).toEqual([]);
});

test('ZAP：ライトニングアドレスのない人の投稿では、₿ は押せず、送る画面も開かない', async ({ page, context }, testInfo) => {
  const { errors } = await enter(page, context);
  await page.getByRole('link', { name: /あなたへのメンションです/ }).click();
  await expect(page.getByRole('button', { name: 'ZAP（受け取れません）', exact: true })).toBeDisabled();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('06-reader-zap-disabled.png') });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('ZAP：ウォレットが断ったときは、理由を伝え、同じ金額でもう一度送れる', async ({ page, context }, testInfo) => {
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE, error: 'INSUFFICIENT_BALANCE' });
  const requests = [];
  await routeLightning(page, requests);
  const { errors, faceIds } = await enter(page, context, { wallet });
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await followsNote(page).click();
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await amountField(sheet).fill('100');
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText(REFUSED_TEXT);
  // 払えていないので、「送る」は押せる（払いの依頼は、ウォレットに届いている）
  await expect(sendButton(sheet)).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('07-wallet-refused.png') });

  const again = faceIds();
  await sendButton(sheet).click();
  await expect.poll(() => wallet.paid.length).toBe(2);
  expect(faceIds() - again).toBe(1);
  expect(wallet.paid).toEqual([INVOICE, INVOICE]);
  expect(requests).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('ZAP：送っている間は、閉じられない。払いの結果は、このシートで見届けられる', async ({ page, context }) => {
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE, delayMs: 1500 });
  await routeLightning(page, []);
  const { errors } = await enter(page, context, { wallet });
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await followsNote(page).click();
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await amountField(sheet).fill('100');
  await sendButton(sheet).click();
  await expect(sheet.getByText('送っています…')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'やめる', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(sheet.getByRole('status')).toHaveText('ZAP を送りました。', { timeout: 15_000 });
  expect(wallet.paid).toEqual([INVOICE]);
  expect(errors).toEqual([]);
});

test('ZAP：NIP-44 だけのウォレットでも払える。依頼は NIP-44 で届き、NIP-04 では届かない', async ({ page, context }) => {
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE, schemes: ['nip44_v2'], info: true });
  await routeLightning(page, []);
  const { errors } = await enter(page, context, { wallet });
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await followsNote(page).click();
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await amountField(sheet).fill('100');
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('ZAP を送りました。');
  // 払いの依頼は NIP-44（encryption タグつき）。このウォレットが読めない NIP-04 の依頼は、届いていない
  expect(wallet.requests).toHaveLength(1);
  expect(wallet.requests[0].tags).toContainEqual(['encryption', 'nip44_v2']);
  expect(wallet.schemesUsed).toEqual(['nip44_v2']);
  expect(wallet.paid).toEqual([INVOICE]);
  expect(errors).toEqual([]);
});

test('ZAP：金額の欄は数字だけを受け、範囲の外では送れない', async ({ page, context }) => {
  await routeLightning(page, []);
  const { errors } = await enter(page, context);
  await followsNote(page).click();
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await expect(sheet.getByText(RANGE_TEXT)).toBeVisible();

  await amountField(sheet).fill('1a2b');
  await expect(amountField(sheet)).toHaveValue('12');
  await amountField(sheet).fill('５０');
  await expect(amountField(sheet)).toHaveValue('50');
  await expect(sendButton(sheet)).toBeEnabled();

  // 受け取れる上限（100,000,000 sats）より大きいと、範囲の文を出し、「送る」は押せない
  await amountField(sheet).fill('999999999');
  await expect(sheet.getByText('範囲の中の金額を入れてください。')).toBeVisible();
  await expect(sendButton(sheet)).toBeDisabled();
  expect(errors).toEqual([]);
});

test('ZAP：ログアウトすると、この端末のウォレットの接続も消える', async ({ page, context }) => {
  const { errors } = await enter(page, context);
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await page.goto('/#/keys');
  await page.getByRole('button', { name: 'この端末からログアウト', exact: true }).click();
  await page.getByRole('dialog', { name: 'ログアウトしますか', exact: true }).getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page).toHaveURL(/#\/welcome$/);
  expect(await storedWallet(page, ME.pubkey)).toBeNull();
  expect(errors).toEqual([]);
});
