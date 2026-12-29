// 開いたときに端末の保存の読み込みが遅れても、読めなくても、保存した下書きや予約を空で上書きしない（actions.js の startSession・saveNow）
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB } from './helpers.mjs';

globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
// つながらないリレー
globalThis.WebSocket = class {
  constructor() {
    setTimeout(() => this.onclose?.(), 0);
  }
  close() {}
};

// 読むのを待たせたり、失敗させたりできる、IndexedDB の代わり
const records = new Map();
const disk = { gate: null, error: null, reads: 0, writes: 0 };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function transaction() {
  const tx = {};
  const settle = (request, run) => {
    run().then(
      (result) => {
        request.result = result;
        tx.oncomplete?.();
      },
      (error) => {
        tx.error = error;
        tx.onerror?.();
      },
    );
    return request;
  };
  tx.objectStore = () => ({
    get: (key) =>
      settle({}, async () => {
        disk.reads += 1;
        const { gate, error } = disk;
        await (gate ?? wait(0));
        if (error) throw error;
        return records.get(key);
      }),
    put: (value, key) =>
      settle({}, async () => {
        disk.writes += 1;
        records.set(key, value);
      }),
    delete: (key) => settle({}, async () => void records.delete(key)),
  });
  return tx;
}
globalThis.indexedDB = {
  open() {
    const request = { result: { transaction, createObjectStore() {} } };
    setTimeout(() => request.onsuccess(), 0);
    return request;
  },
};

const { defaultLocal, fromRecord, getState, resetAccount, toRecord, update } = await import('../../app/store.js');
const { readCache, writeCache } = await import('../../app/cache.js');
const { discardDraft, keepDraft, leaveAccount, markRead, saveNow, setView, startSession, toggleVip } = await import('../../app/actions.js');

const draft = (id) => ({ id, text: `本文${id}`, replyTo: null, quote: null, mentions: [], photoUrl: null, updated: 10 });
const draftTexts = () => getState().local.drafts.map((item) => item.text);
const stored = async () => fromRecord(await readCache(ALICE.pubkey), ALICE.pubkey).local;
const storedTexts = async () => (await stored()).drafts.map((item) => item.text);

// 読むのを止めておき、返したものを呼ぶと読み終わる
function hold() {
  let release;
  disk.gate = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    disk.gate = null;
    release();
  };
}

beforeEach(async () => {
  await leaveAccount();
  Object.assign(disk, { gate: null, error: null });
  // 前に使ったときの保存：下書き、既読、VIP、箱の並び、表示オプション、ZAP
  update({ me: { pubkey: ALICE.pubkey } });
  const boxes = defaultLocal().boxes.map((box) => ({ ...box, visible: box.id !== 'mutes' })).reverse();
  update({ local: { ...defaultLocal(), drafts: [draft('a')], read: new Set(['old']), baseline: 100, vip: [BOB.pubkey], boxes, zaps: { ['1'.repeat(64)]: 21 }, emojiUse: { party: 2 } } });
  assert.equal(await writeCache(ALICE.pubkey, toRecord(getState())), true);
  resetAccount();
});

test('読み込みが遅れているあいだに保存しても、保存してあった下書きは消えない', async () => {
  const release = hold();
  await startSession(ALICE.pubkey); // 待つのをやめて、先に画面を出す
  const saving = saveNow(); // 隠れたときなど
  await wait(20);
  release();
  await saving;
  await wait(20);
  assert.deepEqual(await storedTexts(), ['本文a']);
  assert.deepEqual(draftTexts(), ['本文a']);
});

test('遅れて読めた保存は、そのあいだに書いた下書きや既読と合わせて、画面にも保存にも残る', async () => {
  const release = hold();
  await startSession(ALICE.pubkey);
  keepDraft({ text: '待っているあいだに書いた' }, '');
  discardDraft(keepDraft({ text: '書いて、すぐ消した' }, ''));
  markRead(['new']);
  toggleVip(ALICE.pubkey);
  setView('avatars', false);
  update({ local: { ...getState().local, baseline: 999, zaps: { ['1'.repeat(64)]: 4 }, emojiUse: { party: 1 } } });
  assert.deepEqual(draftTexts(), ['待っているあいだに書いた']); // 読むのを待たずに使える
  release();
  await wait(600);
  for (const local of [getState().local, await stored()]) {
    assert.deepEqual(local.drafts.map((item) => item.text), ['待っているあいだに書いた', '本文a']);
    assert.deepEqual([...local.read].sort(), ['new', 'old']);
    assert.equal(local.baseline, 100);
    assert.deepEqual(local.vip, [BOB.pubkey, ALICE.pubkey]);
    assert.deepEqual(local.boxes.map((box) => box.id), defaultLocal().boxes.map((box) => box.id).reverse());
    assert.equal(local.boxes.find((box) => box.id === 'mutes').visible, false);
    assert.deepEqual(local.view, { categories: true, avatars: false });
    assert.deepEqual(local.zaps, { ['1'.repeat(64)]: 25 });
    assert.deepEqual(local.emojiUse, { party: 3 });
  }
});

test('読むのに失敗したら、読めるまで上書きしない。読めたら、そのあいだの下書きと合わせる', async () => {
  disk.error = Object.assign(new Error('Connection to Indexed Database server lost'), { name: 'UnknownError' });
  const { writes } = disk;
  await startSession(ALICE.pubkey);
  keepDraft({ text: '読めないあいだに書いた' }, '');
  await saveNow();
  await wait(600);
  assert.equal(disk.writes, writes);
  assert.deepEqual(draftTexts(), ['読めないあいだに書いた']);
  disk.error = null;
  await saveNow();
  assert.deepEqual(draftTexts(), ['読めないあいだに書いた', '本文a']);
  assert.deepEqual(await storedTexts(), ['読めないあいだに書いた', '本文a']);
});

test('一度だけ失敗したときは、何もしなくても読み直して画面に出す', async () => {
  disk.error = Object.assign(new Error('low memory'), { name: 'UnknownError' });
  await startSession(ALICE.pubkey);
  disk.error = null;
  assert.deepEqual(draftTexts(), []);
  await wait(500);
  assert.deepEqual(draftTexts(), ['本文a']);
});

test('中身が失われて二度と読めない記録は、新しく保存する', async () => {
  disk.error = Object.assign(new Error('missing file'), { name: 'NotReadableError' });
  await startSession(ALICE.pubkey);
  keepDraft({ text: '新しい下書き' }, '');
  await saveNow();
  disk.error = null;
  assert.deepEqual(await storedTexts(), ['新しい下書き']);
});

test('読んでいるあいだに、ログアウトしたり、別の鍵に替えたりしても、前の鍵の記録は出ず、消した記録は戻らない', async () => {
  const release = hold();
  await startSession(ALICE.pubkey);
  const saving = saveNow();
  await leaveAccount();
  disk.gate = null;
  await startSession(BOB.pubkey);
  keepDraft({ text: 'BOB の下書き' }, '');
  release();
  await saving;
  await wait(500);
  assert.deepEqual(draftTexts(), ['BOB の下書き']);
  assert.equal(records.has(ALICE.pubkey), false);
  assert.deepEqual(fromRecord(await readCache(BOB.pubkey), BOB.pubkey).local.drafts.map((item) => item.text), ['BOB の下書き']);

  // 同じ鍵で入り直したときも、消す前に読みはじめたものは使わない
  const again = hold();
  void startSession(ALICE.pubkey);
  await leaveAccount();
  disk.gate = null;
  await startSession(ALICE.pubkey);
  again();
  await wait(20);
  assert.deepEqual(draftTexts(), []);
});

test('間に合ったときは、待たせずに、保存したものをそのまま出す', async () => {
  const started = Date.now();
  await startSession(ALICE.pubkey);
  assert.ok(Date.now() - started < 300);
  const record = JSON.stringify(toRecord(getState()));
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, ...fromRecord(await readCache(ALICE.pubkey), ALICE.pubkey) });
  assert.equal(record, JSON.stringify(toRecord(getState())));
});
