// 「ポスト」の e2e で共通の手順：秘密鍵の取り込み（既知の鍵でアカウントに入る）、テスト用の鍵と投稿の作成。
import { expect } from '@playwright/test';
import { keyFromSeed, signed } from './signing.mjs';
import { statefulRelay, storeEvent, stubRelays } from './relay-mock.mjs';
import { useAuthenticator } from './passkey-helpers.mjs';

// テストで使う人たち（決まった鍵。秘密鍵は 0x07、0x08、0x09 を並べたもの）
export const ME = keyFromSeed(0x07);
export const BOB = keyFromSeed(0x08);
export const CAROL = keyFromSeed(0x09);
export const ME_SECRET_HEX = '07'.repeat(32);

const now = () => Math.floor(Date.now() / 1000);

// 「既存のキーではじめる」→「秘密鍵を取り込む」→ バックアップを保存 → 完了。受信に入る
export async function importAccount(page, secretHex = ME_SECRET_HEX) {
  await page.goto('/');
  await page.getByRole('button', { name: '既存のキーではじめる', exact: true }).click();
  await page.getByRole('button', { name: '秘密鍵を取り込む', exact: true }).click();
  await page.getByRole('textbox', { name: '秘密鍵', exact: true }).fill(secretHex);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'バックアップを保存' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'バックアップを保存', exact: true }).click();
  await download;
  await page.getByRole('button', { name: '完了', exact: true }).click();
  await expect(page.getByRole('heading', { name: '受信', exact: true })).toBeVisible();
}

// リレーに置く、テスト用の投稿（署名つき）。作った時刻は、今から指定した秒数前
export function eventsForInbox({ agoSeconds = {} } = {}) {
  const at = (key, fallback) => now() - (agoSeconds[key] ?? fallback);
  const profile = (who, name) => signed(who.sk, { kind: 0, content: JSON.stringify({ name }), created_at: at(`profile-${name}`, 9000) });
  const meFollows = signed(ME.sk, { kind: 3, tags: [['p', BOB.pubkey]], created_at: at('follow', 9000) });
  const myNote = signed(ME.sk, { content: 'わたしの投稿です', created_at: at('my', 7200) });
  const bobNote = signed(BOB.sk, { content: 'フォローの投稿です', created_at: at('bob', 3600) });
  const carolMention = signed(CAROL.sk, { content: 'あなたへのメンションです', tags: [['p', ME.pubkey]], created_at: at('carol', 1800) });
  const bobHeart = signed(BOB.sk, { kind: 7, content: '+', tags: [['e', myNote.id], ['p', ME.pubkey], ['k', '1']], created_at: at('heart', 600) });
  return {
    events: [meFollows, myNote, bobNote, carolMention, bobHeart, profile(BOB, 'ボブ'), profile(CAROL, 'キャロル'), profile(ME, 'わたし')],
    ids: { myNote: myNote.id, bobNote: bobNote.id, carolMention: carolMention.id },
  };
}

// テストの relay に、投稿を置く（保存されているものに追加する）
export function seed(relay, events) {
  for (const event of events) storeEvent(relay, event);
}

// 読みと書きの先（indexer と、書き込みの yabu.me）を、一つのテストの relay に置き換える。events は最初から置くもの。
// 決めていない先へは、つながない（stubRelays）。ページを開く前に呼ぶ
export async function connectRelay(page, events = []) {
  const relay = statefulRelay();
  seed(relay, events);
  await stubRelays(page, { 'directory.yabu.me': relay.handler, 'yabu.me': relay.handler });
  return relay;
}

// 受信に、テストの投稿が並んだ状態で入る（パスキーを使える状態にして、秘密鍵を取り込む）。extra は、ほかに置く投稿
export async function enterInbox(page, context, { extra = [] } = {}) {
  const { events, ids } = eventsForInbox();
  const relay = await connectRelay(page, [...events, ...extra]);
  await useAuthenticator(context, page);
  await importAccount(page);
  return { relay, ids };
}
