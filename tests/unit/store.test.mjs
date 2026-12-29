import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BOXES, absorb, fromRecord, getState, mergeSaved, resetAccount, sanitizeEmojiUse, sanitizeLocal, sanitizeZaps, toRecord, update } from '../../app/store.js';
import { ALICE, BOB, signed } from './helpers.mjs';

const TIME = 1_700_000_000;

test('端末の記録：知らない箱や重なった箱は捨て、足りない箱は表示ありで足す（受信は常に表示）', () => {
  const local = sanitizeLocal({
    boxes: [
      { id: 'sent', visible: false },
      { id: 'sent', visible: true },
      { id: 'nope', visible: true },
      { id: 'inbox', visible: false },
    ],
    read: ['x', 1, 'y'],
    filter: 'reactions',
    lastBox: 'drafts',
  });
  assert.deepEqual(local.boxes.map((box) => box.id).sort(), [...DEFAULT_BOXES].sort());
  assert.equal(local.boxes.find((box) => box.id === 'sent').visible, false);
  assert.equal(local.boxes.find((box) => box.id === 'inbox').visible, true);
  assert.deepEqual([...local.read], ['x', 'y']);
  assert.equal(local.filter, 'reactions');
  assert.equal(local.lastBox, 'drafts');
});

test('端末の記録：下書きは、id と本文がある形のものだけ。壊れた値は既定に戻す', () => {
  const local = sanitizeLocal({ drafts: [{ id: 'a', text: 'ok' }, { id: 1 }, null], vip: ['nope', BOB.pubkey], filter: 'zzz' });
  assert.equal(local.drafts.length, 1);
  assert.deepEqual(local.vip, [BOB.pubkey]);
  assert.equal(local.filter, 'all');
  assert.deepEqual(sanitizeLocal(null).drafts, []);
});

test('記録の往復：保存して読み直すと、投稿・プロフィール・既読が残る', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const note = signed(BOB, { content: '保存する', created_at: TIME });
  absorb({ own: {}, notes: [note], reactions: [], profiles: [], relayLists: [] });
  update({ local: { ...getState().local, read: new Set([note.id]), baseline: TIME } });
  const record = JSON.parse(JSON.stringify(toRecord(getState())));
  const restored = fromRecord(record, ALICE.pubkey);
  assert.equal(restored.notes.get(note.id).content, '保存する');
  assert.equal(restored.local.baseline, TIME);
  assert.ok(restored.local.read.has(note.id));
});

test('カスタム絵文字の一覧（kind:10030）とセット（kind:30030）は、記録に入って読み直せる。ほかの人の一覧は使わない', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const list = signed(ALICE, { kind: 10030, tags: [['a', `30030:${ALICE.pubkey}:cats`]], created_at: TIME });
  const cats = signed(ALICE, { kind: 30030, tags: [['d', 'cats'], ['emoji', 'cat', 'https://img.example/cat.png']], created_at: TIME });
  const theirs = signed(BOB, { kind: 10030, tags: [], created_at: TIME });
  absorb({ own: { emoji: list }, notes: [], reactions: [], profiles: [], relayLists: [], emojiSets: [cats] });
  absorb({ own: { emoji: theirs }, notes: [], reactions: [], profiles: [], relayLists: [], emojiSets: [] });
  assert.equal(getState().emojiEvent.id, list.id, '人の一覧では置き換えない');
  const record = JSON.parse(JSON.stringify(toRecord(getState())));
  const restored = fromRecord(record, ALICE.pubkey);
  assert.equal(restored.emojiEvent.id, list.id);
  assert.deepEqual([...restored.emojiSets.keys()], [`30030:${ALICE.pubkey}:cats`]);
});

test('記録の往復では、送信中の投稿（pending）は入れない', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const placeholder = { id: 'pending:tmp', pubkey: ALICE.pubkey, created_at: TIME, kind: 1, tags: [], content: '送信中', sig: '' };
  getState().notes.set(placeholder.id, placeholder);
  getState().pending.set(placeholder.id, true);
  const record = toRecord(getState());
  assert.equal(record.notes.some((event) => event.id === placeholder.id), false);
  getState().notes.delete(placeholder.id);
  getState().pending.delete(placeholder.id);
});

test('同期の結果：新しい方の情報を残し、古いものでは置き換えない', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const older = signed(ALICE, { kind: 0, content: JSON.stringify({ name: '古い' }), created_at: TIME });
  const newer = signed(ALICE, { kind: 0, content: JSON.stringify({ name: '新しい' }), created_at: TIME + 10 });
  absorb({ own: { profile: newer }, notes: [], reactions: [], profiles: [], relayLists: [] });
  absorb({ own: { profile: older }, notes: [], reactions: [], profiles: [], relayLists: [] });
  assert.equal(getState().profile.id, newer.id);
});

test('ご自身のフォロー一覧は、kind:3 の p タグから作る', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const follow = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey], ['p', 'nothex']], created_at: TIME });
  absorb({ own: { follow }, notes: [], reactions: [], profiles: [], relayLists: [] });
  assert.deepEqual([...getState().follows], [BOB.pubkey]);
});

test('カスタム絵文字の選んだ回数：名前の形と正の整数だけを残し、多いものから上限まで。記録の往復で残る', () => {
  assert.deepStrictEqual(sanitizeEmojiUse({ party: 3, 'bad name': 9, dog: 0, fish: 1.5, ok_1: 7 }), { ok_1: 7, party: 3 });
  assert.deepStrictEqual(sanitizeEmojiUse(['party']), {});
  assert.deepStrictEqual(sanitizeEmojiUse(null), {});
  const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, i + 1]));
  const kept = sanitizeEmojiUse(many);
  assert.equal(Object.keys(kept).length, 200);
  assert.equal(kept.k249, 250);
  assert.equal(kept.k0, undefined, '回数の少ないものから捨てる');

  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, local: { ...getState().local, emojiUse: { party: 2 } } });
  const record = JSON.parse(JSON.stringify(toRecord(getState())));
  assert.deepStrictEqual(fromRecord(record, ALICE.pubkey).local.emojiUse, { party: 2 });
  assert.deepStrictEqual(sanitizeLocal({}).emojiUse, {});
});

test('送った ZAP の記録：投稿の id（64桁の16進）と正の整数だけを残し、保存と読み直しで残る', () => {
  const NOTE = 'a'.repeat(64);
  const OTHER = 'b'.repeat(64);
  assert.deepStrictEqual(sanitizeZaps({ [NOTE]: 21, [OTHER]: 0, 'not-an-id': 5, [`${NOTE}0`]: 1, [OTHER.slice(1)]: 2 }), { [NOTE]: 21 });
  assert.deepStrictEqual(sanitizeZaps({ [NOTE]: 1.5 }), {});
  assert.deepStrictEqual(sanitizeZaps(['x']), {});
  assert.deepStrictEqual(sanitizeLocal({}).zaps, {});

  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, local: { ...getState().local, zaps: { [NOTE]: 100 } } });
  const record = JSON.parse(JSON.stringify(toRecord(getState())));
  assert.deepStrictEqual(fromRecord(record, ALICE.pubkey).local.zaps, { [NOTE]: 100 });
});

test('送った ZAP の記録は、上限を超えたら、古く送ったものから消す', () => {
  const idOf = (n) => n.toString(16).padStart(64, '0');
  const many = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [idOf(index + 1), 1]));
  const kept = sanitizeZaps(many);
  assert.equal(Object.keys(kept).length, 2000);
  assert.equal(kept[idOf(1)], undefined, '一番古く送ったものを捨てる');
  assert.equal(kept[idOf(2001)], 1, '後から送ったものを残す');
});

test('上限を超えても、ご自身の投稿とブックマークは残し、ほかの人の古い投稿から減らす', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const mine = Array.from({ length: 30 }, (_, index) => signed(ALICE, { content: `mine ${index}`, created_at: TIME + index }));
  const savedOld = signed(BOB, { content: 'saved', created_at: TIME - 100_000 });
  const bookmarks = signed(ALICE, { kind: 10003, tags: [['e', savedOld.id]], created_at: TIME - 50 });
  const others = Array.from({ length: 450 }, (_, index) => signed(BOB, { content: `bob ${index}`, created_at: TIME + 1000 + index }));
  absorb({ own: { bookmarks }, notes: [...mine, savedOld], reactions: [], profiles: [], relayLists: [] });
  absorb({ own: {}, notes: others, reactions: [], profiles: [], relayLists: [] });

  const state = getState();
  assert.equal(state.notes.size, 400 + 31, 'ほかの人の投稿は400件まで。ご自身の投稿とブックマークは数に入れない');
  for (const event of mine) assert.ok(state.notes.has(event.id), 'ご自身の投稿は消えない');
  assert.ok(state.notes.has(savedOld.id), 'ブックマークは消えない');
  assert.ok(!state.notes.has(others[0].id), 'ほかの人の一番古い投稿から消す');
  assert.ok(state.notes.has(others[449].id), '新しい投稿は残る');
});

test('ブックマークが多くても、フォローしている人の新しい投稿は押し出さない', () => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey } });
  const saved = Array.from({ length: 420 }, (_, index) => signed(BOB, { content: `saved ${index}`, created_at: TIME - 100_000 + index }));
  const bookmarks = signed(ALICE, { kind: 10003, tags: saved.map((event) => ['e', event.id]), created_at: TIME - 50 });
  absorb({ own: { bookmarks }, notes: saved, reactions: [], profiles: [], relayLists: [] });
  const fresh = Array.from({ length: 50 }, (_, index) => signed(BOB, { content: `fresh ${index}`, created_at: TIME + 1000 + index }));
  absorb({ own: {}, notes: fresh, reactions: [], profiles: [], relayLists: [] });

  const state = getState();
  for (const event of fresh) assert.ok(state.notes.has(event.id), '新しい投稿は残る');
  assert.equal(state.notes.size, 420 + 50);
});

test('遅れて読めた保存を合わせる：新しい方のイベントを残し、読む前に消したものと未読に戻したものは戻さず、予約はどちらも残す', () => {
  const follow = (key, created_at) => signed(ALICE, { kind: 3, tags: [['p', key.pubkey]], created_at });
  const relays = signed(ALICE, { kind: 10002, tags: [['r', 'wss://saved.example']], created_at: TIME });
  const name = (text, created_at) => signed(BOB, { kind: 0, content: JSON.stringify({ name: text }), created_at });
  const [kept, deleted, arrived] = ['保存', '消した', '届いた'].map((content) => signed(ALICE, { content, created_at: TIME }));
  const open = () => {
    resetAccount();
    update({ me: { pubkey: ALICE.pubkey } });
  };
  open();
  absorb({ own: { follow: follow(BOB, TIME), relay: relays, read: ['wss://saved.example'], write: ['wss://saved.example'] }, notes: [kept, deleted], reactions: [], profiles: [name('古い', TIME)], relayLists: [] });
  update({ local: { ...getState().local, read: new Set(['a', 'b']), scheduled: [{ ticket: 'saved' }] } });
  const record = toRecord(getState());
  const saved = { ...fromRecord(record, ALICE.pubkey), local: { ...fromRecord(record, ALICE.pubkey).local, scheduled: record.local.scheduled } };

  open();
  absorb({ own: { follow: follow(ALICE, TIME + 1) }, notes: [arrived], reactions: [], profiles: [name('新しい', TIME + 1)], relayLists: [] });
  update({ local: { ...getState().local, scheduled: [{ ticket: 'now' }] }, sync: { status: 'loading', at: 0 } });
  mergeSaved(saved, { gone: new Set([deleted.id]), unread: new Set(['b']) });
  const s = getState();
  assert.deepEqual([...s.notes.keys()].sort(), [kept.id, arrived.id].sort());
  assert.deepEqual([...s.follows], [ALICE.pubkey]);
  assert.deepEqual(s.relays, saved.relays);
  assert.equal(JSON.parse(s.profiles.get(BOB.pubkey).content).name, '新しい');
  assert.deepEqual([...s.local.read], ['a']);
  assert.deepEqual(s.local.scheduled.map((item) => item.ticket), ['saved', 'now']);
  assert.equal(s.sync.status, 'loading');
});
