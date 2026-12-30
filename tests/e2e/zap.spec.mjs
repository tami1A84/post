// ZAP（flow.zap、issue #23・#27）：投稿の「…」のメニューの ₿ から、金額を入れて送る。送るたびに Face ID で確かめる。
// 払い方は、ウォレット（NWC）がつながっていれば、アプリの中で払う。つながっていなければ、請求書をコピーして、ほかのウォレットで払う。
// ウォレットの接続は、鍵とセキュリティの「ウォレット」で行う（ZAP のシートには出さない）。
// 払いが済んだ ZAP は、読む画面のリアクションの行に「₿100」と出す（読み上げは「自分が送った ZAP ₿100」。この端末の記録）。
// 依頼（kind 9734）は公開のリレーに出さない。署名して、受け取る人の窓口（LNURL-pay）に渡すだけ。払いの依頼は、ウォレットのリレーにだけ届く。
import { expect, test } from '@playwright/test';
import { publicKeyOf } from '../../app/local-sign.js';
import { BOB, CAROL, ME, eventsForInbox, importAccount, seed } from '../support/app-helpers.mjs';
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
// 窓口は、頼まれた金額（msat）ちょうどの請求書を返す
const invoiceFor = (msat) => `lnbc${Number(msat) / 100}n1pjzapzap0000000000000000000000000000000000000000000000000`;
const INVOICE = invoiceFor(100_000);
const PREIMAGE = 'ab'.repeat(32);
const OUT_OF_RANGE_TEXT = '受け取れる金額の外です。';
const REFUSED_TEXT = 'ウォレットが支払いを断りました。残高とウォレットの設定を確かめてください。';
// 請求書は長いので、前と後ろだけを画面に出す（sheet の shortInvoice と同じ）
const shortInvoice = (invoice) => `${invoice.slice(0, 28)}…${invoice.slice(-10)}`;

// 受信のテストの投稿。ボブの名前と、ライトニングアドレス（ZAP の受け取り先）を載せる。キャロルには載せない。
// フォローの人の投稿には、ほかの人の 🎉 を一つ付ける（送った ZAP は、その絵文字の隣に並ぶ）
function eventsWithLightning({ cheered = true } = {}) {
  const { events } = eventsForInbox();
  const profile = signed(BOB.sk, {
    kind: 0,
    content: JSON.stringify({ name: 'ボブ', lud16: LN_ADDRESS }),
    created_at: Math.floor(Date.now() / 1000) - 300,
  });
  const note = events.find((event) => event.kind === 1 && event.pubkey === BOB.pubkey && event.content === 'フォローの投稿です');
  const cheer = signed(CAROL.sk, {
    kind: 7,
    content: '🎉',
    tags: [['e', note.id], ['p', BOB.pubkey], ['k', '1']],
    created_at: Math.floor(Date.now() / 1000) - 120,
  });
  return events.filter((event) => !(event.kind === 0 && event.pubkey === BOB.pubkey)).concat(profile, ...(cheered ? [cheer] : []));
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
      return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify({ pr: invoiceFor(url.searchParams.get('amount')) }) });
    }
    return route.fulfill({ status: 404, headers, body: '{}' });
  });
}

// 受信に入る。リレーは、ボブの投稿を置いたものを使う。ウォレットがあれば、そのリレーにもつなぐ。Face ID の回数を数える
async function enter(page, context, { wallet = null, cheered = true } = {}) {
  const errors = trackErrors(page);
  const relay = statefulRelay();
  seed(relay, eventsWithLightning({ cheered }));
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
const noteMenu = (page) => page.getByRole('dialog', { name: '投稿', exact: true });
const openNoteMenu = (page) => page.getByRole('button', { name: 'その他の操作', exact: true }).click();
const zapButton = (page) => noteMenu(page).getByRole('button', { name: 'ZAP', exact: true });
const zapSheet = (page) => page.getByRole('dialog', { name: 'ZAP', exact: true });
const amountField = (sheet) => sheet.getByLabel('金額（₿）', { exact: true });
const sendButton = (sheet) => sheet.getByRole('button', { name: '送る', exact: true });
const keysWalletRow = (page) => page.getByRole('button', { name: 'ウォレット' });
const walletSheet = (page) => page.getByRole('dialog', { name: 'ウォレット', exact: true });
const walletField = (sheet) => sheet.getByLabel('ウォレットの接続情報', { exact: true });
const reactionLine = (page) => page.locator('.reactions');
const storedWallet = (page, pubkey) => page.evaluate((key) => localStorage.getItem(key), `post.nwc.${pubkey}`);
// 画面の切り替え（左右のスライド）が終わってから撮る。撮るための待ちで、判定には使わない
const settleScreen = (page) => page.waitForTimeout(600);

// 鍵とセキュリティを開き、「ウォレット」のシートを開く（つなぐ・外すは、そのシートで行う）
async function openWalletSheet(page) {
  await page.goto('/#/keys');
  await keysWalletRow(page).click();
  return walletSheet(page);
}

// 受信から、フォローの人の投稿を開く（鍵とセキュリティから戻ったあと）
async function openFollowsNote(page) {
  await page.goto('/#/mailboxes');
  await page.getByRole('link', { name: '受信', exact: true }).click();
  await followsNote(page).click();
}

test('ウォレットは、鍵とセキュリティでつなぎ、外す。ZAP のシートには出さない', async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE });
  await routeLightning(page, []);
  const { errors } = await enter(page, context, { wallet });

  // まだつないでいない。接続文字列の欄と、「接続する」がある
  const sheet = await openWalletSheet(page);
  await expect(walletField(sheet)).toBeVisible();
  await expect(sheet.getByRole('button', { name: '接続する', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('01-wallet-sheet-empty.png') });

  // つなぐ：保存の前に、ウォレットへ接続の確認（get_info）を送る。つながると、ホストの名前だけ出す
  await walletField(sheet).fill(NWC_URI);
  await sheet.getByRole('button', { name: '接続する', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('ウォレットとつながりました。');
  // つながると、シートにはホストの名前を出さない（鍵とセキュリティの行に出す）。外すボタンが出る
  await expect(sheet.getByText('つながっています')).toHaveCount(0);
  await expect(sheet.getByText(NWC_HOST)).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'この端末から接続を外す', exact: true })).toBeVisible();
  expect(wallet.methods).toEqual(['get_info']);
  expect(await storedWallet(page, ME.pubkey)).toBe(NWC_URI);
  await page.screenshot({ path: testInfo.outputPath('02-wallet-connected.png') });

  // 閉じると、鍵とセキュリティの行に、ホストの名前が出る
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(keysWalletRow(page)).toContainText(NWC_HOST);
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('03-keys-wallet-row.png') });

  // 外す：この端末の接続が消え、シートは接続の欄に戻る。行は「つないでいません」になる
  const again = await openWalletSheet(page);
  await again.getByRole('button', { name: 'この端末から接続を外す', exact: true }).click();
  await expect(again.getByRole('status')).toHaveText('ウォレットの接続を外しました');
  await expect(walletField(again)).toBeVisible();
  expect(await storedWallet(page, ME.pubkey)).toBeNull();
  await again.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(keysWalletRow(page)).toContainText('つないでいません');
  expect(errors).toEqual([]);
});

test('ZAP：ウォレットをつないで、アプリの中で払う。依頼は署名して相手の読み先へ、払いはウォレットへ。払ったものは ₿ の数で出す', async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE });
  const requests = [];
  await routeLightning(page, requests);
  const { errors, relay, faceIds } = await enter(page, context, { wallet });

  // ウォレットは、鍵とセキュリティでつなぐ（この画面の接続は、ZAP の前に済ませておく）
  const walletDialog = await openWalletSheet(page);
  await walletField(walletDialog).fill(NWC_URI);
  await walletDialog.getByRole('button', { name: '接続する', exact: true }).click();
  await expect(walletDialog.getByRole('status')).toHaveText('ウォレットとつながりました。');
  await walletDialog.getByRole('button', { name: 'やめる', exact: true }).click();

  // ライトニングアドレスのある人の投稿では、₿ が押せる。もとからある 🎉 の隣に、送った分は出していない
  await openFollowsNote(page);
  await expect(reactionLine(page)).toContainText('🎉 1');
  await expect(reactionLine(page)).not.toHaveAccessibleName(/自分が送った/);
  // ZAP は下のツールバーにはなく、「…」のメニューの「リアクションを選ぶ」のすぐ下にある
  await expect(page.locator('.toolbar').getByRole('button', { name: /^ZAP/ })).toHaveCount(0);
  await openNoteMenu(page);
  await expect(noteMenu(page).locator('.sheet__item').nth(0)).toHaveText('リアクションを選ぶ');
  await expect(noteMenu(page).locator('.sheet__item').nth(1)).toHaveText('ZAP');
  await expect(zapButton(page)).toBeEnabled();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('04-reader-zap-enabled.png') });

  // シートは金額が空で開く。ウォレットの欄や、範囲の説明は出さない。「送る」は、金額を入れるまで押せない
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await expect(amountField(sheet)).toHaveValue('');
  await expect(sheet.getByText('受け取れるのは')).toHaveCount(0);
  await expect(walletField(sheet)).toHaveCount(0);
  await expect(sheet.getByText('ウォレット')).toHaveCount(0);
  await expect(sendButton(sheet)).toBeDisabled();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('05-zap-sheet-empty.png') });

  // 金額を入れる。範囲の中なら「送る」が押せる（読み込みが済んでから）
  await amountField(sheet).fill('100');
  await expect(sendButton(sheet)).toBeEnabled();

  // 送る：Face ID を1回求め、依頼に署名して窓口へ。請求書は、つながっているウォレットで払う
  const before = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('ZAP を送りました。');
  expect(faceIds() - before).toBe(1);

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

  // 閉じると、もとからある 🎉 の隣に、払い終えた分が ₿ の数で出る（sats や「送った」は見えない。読み上げの名前にだけ入る）
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(reactionLine(page)).toContainText('🎉 1');
  await expect(reactionLine(page)).toContainText('100');
  await expect(reactionLine(page)).not.toContainText('sats');
  await expect(reactionLine(page)).not.toContainText('送った');
  await expect(reactionLine(page)).toHaveAccessibleName(/自分が送った ZAP ₿100/);
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('06-reader-zap-recorded.png') });

  // 端末に残しているので、開き直しても出る（保存は 400ms 後にまとめて書く）。読み直すと受信に戻るので、もう一度開く
  await page.waitForTimeout(1000);
  await page.reload();
  await openFollowsNote(page);
  await expect(reactionLine(page)).toContainText('🎉 1');
  await expect(reactionLine(page)).toContainText('100');
  await expect(reactionLine(page)).not.toContainText('sats');
  await expect(reactionLine(page)).not.toContainText('送った');
  await expect(reactionLine(page)).toHaveAccessibleName(/自分が送った ZAP ₿100/);
  expect(errors).toEqual([]);
});

test('ZAP：リアクションがなくても、払い終えた分は ₿ の数で出す。読み上げは「自分が送った ZAP」', async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE });
  await routeLightning(page, []);
  const { errors } = await enter(page, context, { wallet, cheered: false });
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await openFollowsNote(page);
  await openNoteMenu(page);
  await expect(zapButton(page)).toBeEnabled();
  await expect(reactionLine(page)).toHaveCount(0);
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await amountField(sheet).fill('21');
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('ZAP を送りました。');
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();

  // リアクションがなくても、払った分の行は出す。見えるのは ₿ の数だけで、読み上げの名前には「自分が送った」と入る
  await expect(reactionLine(page)).toContainText('21');
  await expect(reactionLine(page)).not.toContainText('sats');
  await expect(page.getByRole('img', { name: '自分が送った ZAP ₿21', exact: true })).toBeVisible();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('07-reader-zap-only.png') });
  expect(errors).toEqual([]);
});

test('ZAP：ウォレットがないときは、請求書を見せてコピーできる。送るたびに Face ID を求める。払っていなければ、₿ の数は出さない', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const requests = [];
  await routeLightning(page, requests);
  const { errors, faceIds } = await enter(page, context);
  await followsNote(page).click();
  await openNoteMenu(page);
  await zapButton(page).click();
  const sheet = zapSheet(page);
  // つながっているウォレットはないので、ZAP のシートにはウォレットの欄を出さない（接続は鍵とセキュリティで行う）
  await expect(walletField(sheet)).toHaveCount(0);

  await amountField(sheet).fill('100');
  await expect(sendButton(sheet)).toBeEnabled();
  const before = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('請求書をコピーして、ウォレットで払ってください。');
  await expect(sheet.getByText(shortInvoice(INVOICE))).toBeVisible();
  expect(faceIds() - before).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('09-invoice.png') });

  await sheet.getByRole('button', { name: '請求書をコピー', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('コピーしました');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INVOICE);
  expect(requests).toHaveLength(1);
  expect(requests[0].amount).toBe('100000');

  // 請求書を出したあとは「送る」が押せない（二重に請求しないため）。閉じて開き直すと、金額は空に戻り、もう一度 Face ID を求める
  await expect(sendButton(sheet)).toBeDisabled();
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await openNoteMenu(page);
  await zapButton(page).click();
  await expect(amountField(sheet)).toHaveValue('');
  await amountField(sheet).fill('21');
  await expect(sendButton(sheet)).toBeEnabled();
  const again = faceIds();
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText('請求書をコピーして、ウォレットで払ってください。');
  expect(faceIds() - again).toBe(1);
  expect(requests.map((query) => query.amount)).toEqual(['100000', '21000']);

  // 払っていないものは、₿ の数も出さない（この端末には残さない）
  await sheet.getByRole('button', { name: 'やめる', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(reactionLine(page)).toContainText('🎉 1');
  await expect(reactionLine(page)).not.toHaveAccessibleName(/自分が送った/);
  expect(errors).toEqual([]);
});

test('ZAP：ライトニングアドレスのない人の投稿では、₿ は押せず、送る画面も開かない', async ({ page, context }, testInfo) => {
  const { errors } = await enter(page, context);
  await page.getByRole('link', { name: /あなたへのメンションです/ }).click();
  await openNoteMenu(page);
  await expect(noteMenu(page).getByRole('button', { name: 'ZAP（受け取れません）', exact: true })).toBeDisabled();
  await settleScreen(page);
  await page.screenshot({ path: testInfo.outputPath('10-reader-zap-disabled.png') });
  await expect(zapSheet(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('ZAP：ウォレットが断ったときは、理由を伝え、同じ金額でもう一度送れる', async ({ page, context }, testInfo) => {
  const wallet = nwcWallet({ walletSecret: WALLET_SECRET, preimage: PREIMAGE, error: 'INSUFFICIENT_BALANCE' });
  const requests = [];
  await routeLightning(page, requests);
  const { errors, faceIds } = await enter(page, context, { wallet });
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await followsNote(page).click();
  await openNoteMenu(page);
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await amountField(sheet).fill('100');
  await sendButton(sheet).click();
  await expect(sheet.getByRole('status')).toHaveText(REFUSED_TEXT);
  // 払えていないので、「送る」は押せる（払いの依頼は、ウォレットに届いている）
  await expect(sendButton(sheet)).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('11-wallet-refused.png') });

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
  await openNoteMenu(page);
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
  await openNoteMenu(page);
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

test('ZAP：金額の欄は数字だけを受け、範囲の外では一文だけ出して送れない。範囲の説明は、普段は出さない', async ({ page, context }) => {
  await routeLightning(page, []);
  const { errors } = await enter(page, context);
  await followsNote(page).click();
  await openNoteMenu(page);
  await zapButton(page).click();
  const sheet = zapSheet(page);
  await expect(sheet.getByText('受け取れるのは')).toHaveCount(0);
  await expect(sheet.getByText(OUT_OF_RANGE_TEXT)).toBeHidden();

  await amountField(sheet).fill('1a2b');
  await expect(amountField(sheet)).toHaveValue('12');
  await amountField(sheet).fill('５０');
  await expect(amountField(sheet)).toHaveValue('50');
  await expect(sendButton(sheet)).toBeEnabled();
  await expect(sheet.getByText(OUT_OF_RANGE_TEXT)).toBeHidden();

  // 受け取れる上限（₿100,000,000）より大きいと、一文を出し、「送る」は押せない
  await amountField(sheet).fill('999999999');
  await expect(sheet.getByText(OUT_OF_RANGE_TEXT)).toBeVisible();
  await expect(sendButton(sheet)).toBeDisabled();
  await amountField(sheet).fill('100');
  await expect(sheet.getByText(OUT_OF_RANGE_TEXT)).toBeHidden();
  await expect(sendButton(sheet)).toBeEnabled();
  expect(errors).toEqual([]);
});

test('ZAP：ログアウトすると、この端末のウォレットの接続も消える', async ({ page, context }) => {
  const { errors } = await enter(page, context);
  await page.evaluate(([key, uri]) => localStorage.setItem(key, uri), [`post.nwc.${ME.pubkey}`, NWC_URI]);
  await page.goto('/#/keys');
  await page.getByRole('button', { name: 'サインアウト', exact: true }).click();
  await page.getByRole('dialog', { name: 'サインアウトしますか', exact: true }).getByRole('button', { name: 'サインアウト', exact: true }).click();
  await expect(page).toHaveURL(/#\/welcome$/);
  expect(await storedWallet(page, ME.pubkey)).toBeNull();
  expect(errors).toEqual([]);
});
