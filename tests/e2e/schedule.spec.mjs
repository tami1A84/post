// 予約投稿：日時を選ぶ → 署名して窓口に預ける → 予約の一覧 → 取り消して編集。時刻を過ぎたあとの確かめ方。
// 窓口（/api/schedule）は、ここで代わりを置く（本物は server/ と workflows/）。
import { expect, test } from '@playwright/test';
import { ME, enterInbox } from '../support/app-helpers.mjs';
import { storeEvent } from '../support/relay-mock.mjs';
import { verifyEvent } from '../support/signing.mjs';
import { trackErrors } from '../support/passkey-helpers.mjs';

const dialogOf = (page, name) => page.getByRole('dialog', { name, exact: true });
const composeOf = (page) => dialogOf(page, '新規ポスト');

// 窓口の代わり。mode を変えると、断る・つながらない、を作れる
async function fakeDesk(page) {
  const desk = { mode: 'ok', held: new Map(), calls: [] };
  await page.route('**/api/schedule**', async (route) => {
    const method = route.request().method();
    desk.calls.push(method);
    if (desk.mode === 'down') return route.abort();
    const answer = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (method === 'POST') {
      if (desk.mode === 'refuse') return answer(400, { ok: false, reason: 'bad-time' });
      const body = route.request().postDataJSON();
      desk.held.set(body.ticket, body);
      // 預かったのに、返事が届かない
      return desk.mode === 'lost' ? route.abort() : answer(200, { ok: true });
    }
    const ticket = new URL(route.request().url()).pathname.split('/').pop();
    if (!desk.held.has(ticket)) return answer(404, { ok: false, reason: 'gone' });
    if (desk.mode === 'locked') return answer(409, { ok: false, reason: 'locked' });
    if (method === 'DELETE') desk.held.delete(ticket);
    return answer(200, { ok: true });
  });
  return desk;
}

async function write(page, text) {
  await page.getByRole('button', { name: '新規ポスト', exact: true }).click();
  await composeOf(page).getByRole('textbox', { name: '本文' }).fill(text);
  await composeOf(page).getByRole('button', { name: '日時を決めて送る' }).click();
}
const reserveButton = (page) => composeOf(page).getByRole('button', { name: '予約', exact: true });
const timeField = (page) => composeOf(page).getByLabel('送る日時', { exact: true });
const openBox = (page) => page.evaluate(() => { location.hash = '#/box/scheduled'; });

test.describe('予約投稿', () => {
  test('日時を選んで予約すると、その時刻で署名した投稿だけが窓口に渡り、リレーには出ない。予約の一覧から取り消して編集できる', async ({ page, context }) => {
    const errors = trackErrors(page);
    const desk = await fakeDesk(page);
    const { relay } = await enterInbox(page, context);
    await write(page, '明日の朝の投稿');
    await expect(composeOf(page).getByRole('button', { name: '送信', exact: true })).toHaveCount(0);
    const at = await page.evaluate(() => {
      const day = new Date();
      day.setDate(day.getDate() + 1);
      day.setHours(9, 0, 0, 0);
      return day.getTime() / 1000;
    });
    const value = await page.evaluate((time) => { const d = new Date(time * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T09:00`; }, at);
    await timeField(page).fill(value);
    await reserveButton(page).click();
    await expect(composeOf(page)).toHaveCount(0);
    await expect(page.locator('#notice-line')).toHaveText('明日 09:00に予約しました');

    const [held] = desk.held.values();
    expect(Object.keys(held).sort()).toEqual(['event', 'relays', 'ticket']);
    expect(held.event).toMatchObject({ pubkey: ME.pubkey, kind: 1, created_at: at, content: '明日の朝の投稿' });
    expect(verifyEvent(held.event)).toBe(true);
    expect(held.relays).toContain('wss://yabu.me/');
    expect(relay.published.filter((event) => event.kind === 1)).toHaveLength(0);

    await page.evaluate(() => { location.hash = '#/mailboxes'; });
    await expect(page.getByRole('link', { name: /予約/ })).toContainText('1');
    await openBox(page);
    // 読み直しても残る
    await page.reload();
    await expect(page.getByRole('heading', { name: '受信', exact: true })).toBeVisible();
    await openBox(page);
    await page.getByRole('button', { name: /明日 09:00.*明日の朝の投稿/ }).click();
    await dialogOf(page, '予約した投稿').getByRole('button', { name: '予約を取り消して編集' }).click();
    await expect(composeOf(page).getByRole('textbox', { name: '本文' })).toHaveValue('明日の朝の投稿');
    expect(desk.held.size).toBe(0);
    await expect(composeOf(page).getByRole('button', { name: '送信', exact: true })).toBeEnabled();
    expect(errors.filter((text) => !/api\/schedule/.test(text))).toEqual([]);
  });

  test('日時の欄をやめると、すぐ送る。範囲の外の日時では予約しない', async ({ page, context }) => {
    const desk = await fakeDesk(page);
    const { relay } = await enterInbox(page, context);
    await write(page, 'やっぱり今');
    await timeField(page).fill('2020-01-01T09:00');
    await reserveButton(page).click();
    await expect(composeOf(page).getByRole('status').filter({ hasText: '2分後から30日後までの日時' })).toBeVisible();
    await timeField(page).fill('');
    await expect(reserveButton(page)).toBeDisabled();
    expect(desk.calls).toEqual([]);
    await composeOf(page).getByRole('button', { name: 'やめる' }).click();
    await composeOf(page).getByRole('button', { name: '送信', exact: true }).click();
    await expect.poll(() => relay.published.filter((event) => event.kind === 1).length).toBe(1);
  });

  test('窓口に断られたら、書いたものを残して伝える。予約の一覧には残らない', async ({ page, context }) => {
    const desk = await fakeDesk(page);
    await enterInbox(page, context);
    desk.mode = 'refuse';
    await write(page, '断られる');
    await reserveButton(page).click();
    await expect(composeOf(page).getByRole('status').filter({ hasText: '予約できませんでした' })).toBeVisible();
    await expect(composeOf(page).getByRole('textbox', { name: '本文' })).toHaveValue('断られる');
    await expect(reserveButton(page)).toBeEnabled();
  });

  test('返事が届かなかった予約は、預け直さずに残し、つながったら確かめる', async ({ page, context }) => {
    const desk = await fakeDesk(page);
    await enterInbox(page, context);
    desk.mode = 'lost';
    await write(page, '返事が来ない');
    await reserveButton(page).click();
    await expect(page.locator('#notice-line')).toContainText('確かめられませんでした');
    expect(desk.held.size).toBe(1);
    desk.mode = 'down';
    await openBox(page);
    await page.getByRole('button', { name: /返事が来ない/ }).click();
    const sheet = dialogOf(page, '予約した投稿');
    await expect(sheet).toContainText('まだ確かめられていません');
    // 取り消せたか分からないあいだは、下書きに戻さない（二つにならないように）
    await sheet.getByRole('button', { name: '予約を取り消して編集' }).click();
    await expect(sheet).toContainText('取り消せませんでした');
    await sheet.getByRole('button', { name: '閉じる' }).click();
    desk.mode = 'ok';
    const posts = desk.calls.filter((method) => method === 'POST').length;
    await page.reload();
    await expect(page.getByRole('heading', { name: '受信', exact: true })).toBeVisible();
    await openBox(page);
    await page.getByRole('button', { name: /返事が来ない/ }).click();
    await expect(sheet).not.toContainText('まだ確かめられていません');
    expect(desk.calls.filter((method) => method === 'POST').length).toBe(posts);
  });

  test('預かられていなかった予約は、下書きに戻る', async ({ page, context }) => {
    const desk = await fakeDesk(page);
    await enterInbox(page, context);
    desk.mode = 'down';
    await write(page, '届いていない');
    await reserveButton(page).click();
    await expect(page.locator('#notice-line')).toContainText('確かめられませんでした');
    desk.mode = 'ok';
    await page.reload();
    await page.evaluate(() => { location.hash = '#/box/drafts'; });
    await expect(page.getByRole('button', { name: /届いていない/ })).toBeVisible();
  });

  test('時刻を過ぎて、リレーに出ていれば送信済みに移る。出ていなければ、同じ投稿を今すぐ送れる', async ({ page, context }) => {
    await page.clock.install();
    const desk = await fakeDesk(page);
    const { relay } = await enterInbox(page, context);
    for (const text of ['時刻に出た', '出なかった']) {
      await write(page, text);
      await reserveButton(page).click();
      await expect(composeOf(page)).toHaveCount(0);
    }
    const held = [...desk.held.values()].map((item) => item.event);
    storeEvent(relay, held.find((event) => event.content === '時刻に出た'));
    await openBox(page);
    await page.clock.fastForward('02:00:00');
    await expect(page.getByRole('button', { name: /時刻に出た/ })).toHaveCount(0);
    // 出ていないほうは、やり直しが終わる時間（30分）を過ぎるまでは「送信中」。次に確かめたときに、送れなかったとする
    await page.clock.fastForward('00:02:00');
    const late = page.getByRole('button', { name: /出なかった/ }).filter({ hasText: '送れませんでした' });
    await expect(late).toBeVisible();
    await late.click();
    await dialogOf(page, '予約した投稿').getByRole('button', { name: '今すぐ送る' }).click();
    await expect(late).toHaveCount(0);
    expect(relay.published.filter((event) => event.kind === 1).map((event) => event.id)).toEqual([held.find((event) => event.content === '出なかった').id]);
    await page.evaluate(() => { location.hash = '#/box/sent'; });
    await expect(page.getByRole('link', { name: /時刻に出た/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /出なかった/ })).toBeVisible();
  });

  test('予約があるときにログアウトすると、取り消せなくなることを先に伝える', async ({ page, context }) => {
    await fakeDesk(page);
    await enterInbox(page, context);
    await write(page, '残る予約');
    await reserveButton(page).click();
    await expect(composeOf(page)).toHaveCount(0);
    await page.evaluate(() => { location.hash = '#/keys'; });
    await page.getByRole('button', { name: 'この端末からログアウト' }).click();
    await expect(dialogOf(page, 'ログアウトしますか')).toContainText('予約した投稿はそのまま送られ、取り消せなくなります');
  });
});
