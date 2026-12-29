import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxRows, customEmojiOf, customEmojisOf, emojiSegmentsOf, filterRows, inboxRows, insertShortcode, keepPlace, keysToRead, nameOf, pictureOf, placedBoxes, rankCustomEmojis, reactionKeyOf, reactionSummary, reactionsTo, repliesOf, showPhotos, symbolOf, unnamedIn, unreadCount } from '../../app/model.js';
import { ALICE, BOB, CAROL, keyFrom, signed } from './helpers.mjs';
import { neventFromHex, npubFromHex } from '../../app/bech32.js';

const DAVE = keyFrom('4'.repeat(64));

// 写真：「連絡先の写真を表示」をオフにすると、フォローしている人も、ほかの人も、写真の欄（頭文字の丸を含む）を出さない
test('写真：オフのとき、フォローしている人も、ほかの人も、写真の欄を出さない', () => {
  const state = { local: { view: { avatars: false } }, follows: new Set([BOB.pubkey]) };
  assert.equal(showPhotos(state), false);
});

test('写真：オンのとき（設定がないときも）、写真の欄を出す', () => {
  const follows = new Set([BOB.pubkey]);
  assert.equal(showPhotos({ local: { view: { avatars: true } }, follows }), true);
  assert.equal(showPhotos({ local: {}, follows }), true);
});

// 画面の状態（store の形）を、必要な分だけ作る
function stateWith({ follows = [], notes = [], reactions = [], mutes = [], vip = [], read = [], baseline = 0, drafts = [], pending = [], profiles = [], bookmarks = [] } = {}) {
  return {
    me: { pubkey: ALICE.pubkey },
    follows: new Set(follows.map((key) => key.pubkey)),
    mutesEvent: mutes.length ? { tags: mutes.map((key) => ['p', key.pubkey]) } : null,
    bookmarksEvent: bookmarks.length ? { tags: bookmarks.map((id) => ['e', id]) } : null,
    notes: new Map(notes.map((event) => [event.id, event])),
    articles: new Map(),
    reactions: new Map(reactions.map((event) => [event.id, event])),
    profiles: new Map(profiles.map((event) => [event.pubkey, event])),
    pending: new Map(pending.map((id) => [id, true])),
    local: { read: new Set(read), baseline, vip, drafts, filter: 'all' },
    ui: { unreadOnly: false, search: '', reactionPending: new Map() },
  };
}

const TIME = 1_700_000_000;

test('受信：フォローしている人の投稿、あなた宛ての投稿（誰からでも）、ご自身の投稿。知らない人とブロックした人は出さない', () => {
  const followed = signed(BOB, { content: 'フォローの投稿', created_at: TIME });
  const stranger = signed(CAROL, { content: '知らない人の投稿', created_at: TIME + 1 });
  const mention = signed(CAROL, { content: '@あなた', tags: [['p', ALICE.pubkey]], created_at: TIME + 2 });
  const own = signed(ALICE, { content: '自分の投稿', created_at: TIME + 3 });
  const muted = signed(DAVE, { content: 'ブロック', created_at: TIME + 4 });
  const state = stateWith({
    follows: [BOB, DAVE],
    notes: [followed, stranger, mention, own, muted],
    mutes: [DAVE],
  });
  const rows = inboxRows(state);
  assert.deepEqual(rows.map((row) => row.key), [own.id, mention.id, followed.id]);
  assert.equal(rows.find((row) => row.key === mention.id).label, 'mention');
  assert.equal(rows.find((row) => row.key === own.id).mine, true);
  assert.equal(rows.find((row) => row.key === own.id).unread, false);
});

test('受信：ブックマークした投稿は、新しくても、誰の投稿でも、どの種類でも出さない。外すと戻る。ほかの箱には出る', () => {
  const plain = signed(BOB, { content: 'フォローの投稿', created_at: TIME });
  const followed = signed(BOB, { content: '保存したフォローの投稿', created_at: TIME + 10 });
  const mention = signed(CAROL, { content: '保存した@あなた', tags: [['p', ALICE.pubkey]], created_at: TIME + 20 });
  const own = signed(ALICE, { content: '保存した自分の投稿', created_at: TIME + 30 });
  const heart = signed(BOB, { kind: 7, content: '+', tags: [['e', own.id], ['p', ALICE.pubkey]], created_at: TIME + 40 });
  const base = { follows: [BOB], vip: [BOB.pubkey], notes: [plain, followed, mention, own], reactions: [heart] };
  const saved = stateWith({ ...base, bookmarks: [followed.id, mention.id, own.id] });
  const keys = (state, filter) => filterRows(state, inboxRows(state), { filter }).map((row) => row.key);
  assert.deepEqual(keys(saved, 'all'), [`r:${own.id}`, plain.id], 'リアクションの行は残る');
  assert.deepEqual(keys(saved, 'follow'), [plain.id]);
  assert.deepEqual(keys(saved, 'addressed'), []);
  assert.equal(unreadCount(saved), 1, '未読の数も、一覧と同じ（リアクションの1件だけ）');
  assert.deepEqual(boxRows(saved, 'bookmarks').map((row) => row.id), [own.id, mention.id, followed.id]);
  assert.deepEqual(boxRows(saved, 'vip').map((row) => row.id), [followed.id, plain.id]);
  assert.deepEqual(boxRows(saved, 'sent').map((row) => row.id), [own.id]);
  assert.deepEqual(boxRows(saved, `person:${BOB.pubkey}`).map((row) => row.id), [followed.id, plain.id]);

  const removed = stateWith({ ...base, bookmarks: [mention.id, own.id] });
  assert.deepEqual(keys(removed, 'follow'), [followed.id, plain.id]);
  assert.equal(unreadCount(stateWith(base)), 2);
});

test('読んでいる投稿が並びから抜けても、前後の投稿は変わらない', () => {
  assert.deepEqual(keepPlace(['a', 'b', 'c'], ['a', 'c'], 'b'), ['a', 'b', 'c']);
  assert.deepEqual(keepPlace(['a', 'b', 'c'], ['b', 'c'], 'a'), ['a', 'b', 'c']);
  assert.deepEqual(keepPlace(['a', 'b', 'c'], ['new', 'a', 'b'], 'c'), ['new', 'a', 'b', 'c'], '新しい投稿が届いたとき');
  assert.deepEqual(keepPlace(['a', 'b'], ['a', 'b'], 'b'), ['a', 'b']);
  assert.deepEqual(keepPlace(['a', 'b'], ['a', 'b'], 'x'), ['a', 'b'], 'この並びになかった投稿は、足さない');
});

test('ご自身の投稿は「すべてのイベント」に出る。フォローとあなた宛てには出ない', () => {
  const followed = signed(BOB, { content: 'フォローの投稿', created_at: TIME });
  const own = signed(ALICE, { content: '自分の投稿', created_at: TIME + 1 });
  const state = stateWith({ follows: [BOB], notes: [followed, own] });
  const rows = inboxRows(state);
  assert.deepEqual(filterRows(state, rows).map((row) => row.key), [own.id, followed.id]);
  assert.deepEqual(filterRows(state, rows, { filter: 'follow' }).map((row) => row.key), [followed.id]);
  assert.deepEqual(filterRows(state, rows, { filter: 'addressed' }).map((row) => row.key), []);
});

test('返信は「reply」、メンションは「mention」の印', () => {
  const parent = signed(ALICE, { content: '元', created_at: TIME });
  const reply = signed(CAROL, { content: '返信', tags: [['e', parent.id, '', 'reply'], ['p', ALICE.pubkey]], created_at: TIME + 1 });
  const state = stateWith({ notes: [parent, reply] });
  const row = inboxRows(state).find((candidate) => candidate.key === reply.id);
  assert.equal(row.label, 'reply');
});

test('未読：初回の同期より新しく、既読の記録にないもの。既読にすると消える', () => {
  const old = signed(BOB, { content: '古い', created_at: TIME - 100 });
  const fresh = signed(BOB, { content: '新しい', created_at: TIME + 100 });
  const base = stateWith({ follows: [BOB], notes: [old, fresh], baseline: TIME });
  const byKey = (state) => Object.fromEntries(inboxRows(state).map((row) => [row.key, row.unread]));
  assert.deepEqual(byKey(base), { [fresh.id]: true, [old.id]: false });
  assert.deepEqual(byKey(stateWith({ follows: [BOB], notes: [old, fresh], baseline: TIME, read: [fresh.id] })), {
    [fresh.id]: false,
    [old.id]: false,
  });
});

test('リアクション：あなたの投稿への、他の人のリアクションを、投稿ごとに一行にまとめる（人ごとに最新の一つ）', () => {
  const mine = signed(ALICE, { content: '私の投稿', created_at: TIME });
  const heartBob = signed(BOB, { kind: 7, content: '+', tags: [['e', mine.id], ['p', ALICE.pubkey]], created_at: TIME + 1 });
  const heartBobAgain = signed(BOB, { kind: 7, content: '🎉', tags: [['e', mine.id], ['p', ALICE.pubkey]], created_at: TIME + 2 });
  const heartCarol = signed(CAROL, { kind: 7, content: '+', tags: [['e', mine.id], ['p', ALICE.pubkey]], created_at: TIME + 3 });
  const state = stateWith({ notes: [mine], reactions: [heartBob, heartBobAgain, heartCarol] });
  const rows = inboxRows(state).filter((row) => row.type === 'reaction');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].targetId, mine.id);
  assert.equal(rows[0].items.length, 2);
  assert.equal(rows[0].items[0].pubkey, CAROL.pubkey);
  assert.equal(rows[0].items.find((item) => item.pubkey === BOB.pubkey).content, '🎉');
});

test('絞り込み（あなた宛て・リアクション）と、検索（名前と本文）', () => {
  const named = signed(BOB, { content: 'さくらの話', created_at: TIME });
  const mention = signed(CAROL, { content: '@あなた', tags: [['p', ALICE.pubkey]], created_at: TIME + 1 });
  const state = stateWith({ follows: [BOB], notes: [named, mention], profiles: [] });
  const rows = inboxRows(state);
  assert.equal(filterRows(state, rows, { filter: 'addressed' }).length, 1);
  assert.equal(filterRows(state, rows, { filter: 'reactions' }).length, 0);
  assert.equal(filterRows(state, rows, { search: 'さくら' }).length, 1);
  assert.equal(filterRows(state, rows, { search: '見つからない' }).length, 0);
});

test('件数：あなた宛ての未読だけを数える（フォローの未読は数えない）', () => {
  const followed = signed(BOB, { content: 'フォロー', created_at: TIME + 1 });
  const mention = signed(CAROL, { content: '@あなた', tags: [['p', ALICE.pubkey]], created_at: TIME + 2 });
  const state = stateWith({ follows: [BOB], notes: [followed, mention], baseline: TIME });
  assert.equal(unreadCount(state), 1);
});

test('リアクションの集計と、自分のリアクション（取り消しに使う）', () => {
  const target = signed(ALICE, { content: '対象', created_at: TIME });
  const mine = signed(ALICE, { kind: 7, content: '+', tags: [['e', target.id]], created_at: TIME + 1 });
  const other = signed(BOB, { kind: 7, content: '🎉', tags: [['e', target.id]], created_at: TIME + 2 });
  const state = stateWith({ notes: [target], reactions: [mine, other] });
  const summary = reactionSummary(state, target.id);
  assert.equal(summary.total, 2);
  assert.deepEqual(new Map(summary.counts), new Map([['♡', 1], ['🎉', 1]]));
  assert.equal(summary.mine.id, mine.id);
  assert.equal(symbolOf('+'), '♡');
  assert.equal(reactionsTo(state, target.id).length, 2);
});

test('カスタム絵文字の一覧：大きなセット（200 を超える）でも、一覧の後ろの絵文字まで出す', () => {
  const pubkey = ALICE.pubkey;
  const big = signed(ALICE, {
    kind: 30030,
    tags: [['d', 'big'], ...Array.from({ length: 250 }, (_, i) => ['emoji', `e${i}`, `https://img.example/e${i}.png`])],
    created_at: TIME,
  });
  const mine = signed(ALICE, { kind: 30030, tags: [['d', 'mine'], ['emoji', 'uo', 'https://img.example/uo.png']], created_at: TIME });
  const list = signed(ALICE, { kind: 10030, tags: [['a', `30030:${pubkey}:big`], ['a', `30030:${pubkey}:mine`]], created_at: TIME });
  const state = { emojiEvent: list, emojiSets: new Map([[`30030:${pubkey}:big`, big], [`30030:${pubkey}:mine`, mine]]) };
  const emojis = customEmojisOf(state);
  assert.equal(emojis.length, 251);
  assert.deepEqual(emojis.at(-1), { shortcode: 'uo', url: 'https://img.example/uo.png' }, '後ろのセットの絵文字も出る');
});

test('カスタム絵文字の一覧：ご自身の kind:10030 の emoji タグ（先）と、その a タグが指すセットの emoji タグ。名前は先のもの（- を含む名前も読む）、https の画像だけ', () => {
  const pubkey = ALICE.pubkey;
  const list = signed(ALICE, {
    kind: 10030,
    tags: [
      ['emoji', 'party', 'https://img.example/party.png'],
      ['emoji', 'bad name', 'https://img.example/bad.png'],
      ['emoji', 'blob-cat', 'https://img.example/blob-cat.png'],
      ['emoji', 'plain', 'http://img.example/plain.png'],
      ['a', `30030:${pubkey}:cats`],
      ['a', `30030:${pubkey}:missing`],
    ],
    created_at: TIME,
  });
  const cats = signed(ALICE, {
    kind: 30030,
    tags: [
      ['d', 'cats'],
      ['emoji', 'party', 'https://img.example/other.png'],
      ['emoji', 'cat', 'https://img.example/cat.png'],
    ],
    created_at: TIME,
  });
  const state = { emojiEvent: list, emojiSets: new Map([[`30030:${pubkey}:cats`, cats]]) };
  assert.deepEqual(customEmojisOf(state), [
    { shortcode: 'party', url: 'https://img.example/party.png' },
    { shortcode: 'blob-cat', url: 'https://img.example/blob-cat.png' },
    { shortcode: 'cat', url: 'https://img.example/cat.png' },
  ]);
  assert.deepEqual(customEmojisOf({ emojiEvent: null, emojiSets: new Map() }), []);
});

test('カスタム絵文字の反応：:名前: は切らずに出し、画像の有無にかかわらず同じ鍵にまとめる', () => {
  assert.equal(symbolOf(':party_parrot:'), ':party_parrot:');
  assert.equal(symbolOf('abcdef'), 'abcd', '名前ではない内容は、従来どおり先頭の4文字');
  const withImage = signed(BOB, { kind: 7, content: ':party:', tags: [['emoji', 'party', 'https://img.example/party.png']] });
  const withoutImage = signed(CAROL, { kind: 7, content: ':party:' });
  assert.equal(reactionKeyOf(withImage), ':party:');
  assert.equal(reactionKeyOf(withoutImage), ':party:');
});

test('返信は古い順。ブロックした人の返信は出さない', () => {
  const parent = signed(ALICE, { content: '親', created_at: TIME });
  const first = signed(BOB, { content: '一つ目', tags: [['e', parent.id, '', 'reply']], created_at: TIME + 1 });
  const second = signed(CAROL, { content: '二つ目', tags: [['e', parent.id, '', 'reply']], created_at: TIME + 2 });
  const state = stateWith({ notes: [parent, first, second], mutes: [CAROL] });
  assert.deepEqual(repliesOf(state, parent.id).map((row) => row.id), [first.id]);
});

test('箱の中身：下書き・ブロック・人の投稿', () => {
  const note = signed(BOB, { content: 'この人の投稿', created_at: TIME });
  const state = stateWith({
    notes: [note],
    mutes: [CAROL],
    drafts: [{ id: 'd1', text: '途中', updated: TIME }],
  });
  assert.equal(boxRows(state, 'drafts')[0].type, 'draft');
  assert.equal(boxRows(state, 'mutes')[0].pubkey, CAROL.pubkey);
  assert.deepEqual(boxRows(state, `person:${BOB.pubkey}`).map((row) => row.id), [note.id]);
});

test('既読にする鍵：投稿の id と、リアクションの読んだ鍵', () => {
  const mine = signed(ALICE, { content: '私', created_at: TIME });
  const heart = signed(BOB, { kind: 7, content: '+', tags: [['e', mine.id], ['p', ALICE.pubkey]], created_at: TIME + 1 });
  const state = stateWith({ notes: [mine], reactions: [heart] });
  const keys = keysToRead(inboxRows(state));
  assert.deepEqual(keys, [`r:${mine.id}:${heart.id}`]);
});

test('投稿へのリンクは、nevent の形（作者と種類つき）', () => {
  const note = signed(BOB, { content: 'x', created_at: TIME });
  assert.match(neventFromHex(note.id, { author: note.pubkey, kind: 1 }), /^nevent1/);
});

test('箱の並べ替えは組の中だけで動き、受信は動かさず、上に置かない', () => {
  const boxes = [
    { id: 'inbox', visible: true },
    { id: 'vip', visible: true },
    { id: 'sent', visible: true },
    { id: 'drafts', visible: true },
    { id: 'bookmarks', visible: true },
    { id: 'mutes', visible: true },
  ];
  const ids = (list) => list.map((box) => box.id);
  assert.deepEqual(ids(placedBoxes(boxes, 'drafts', 0)), ['inbox', 'vip', 'drafts', 'sent', 'bookmarks', 'mutes']);
  assert.deepEqual(ids(placedBoxes(boxes, 'mutes', 0)), ['inbox', 'vip', 'mutes', 'sent', 'drafts', 'bookmarks']);
  assert.deepEqual(ids(placedBoxes(boxes, 'sent', 99)), ['inbox', 'vip', 'drafts', 'bookmarks', 'mutes', 'sent']);
  assert.equal(placedBoxes(boxes, 'vip', 0), boxes);
  assert.equal(placedBoxes(boxes, 'inbox', 2), boxes);
});

test('ご自身の名前は、同期で読んだ自分の kind:0（state.profile）から出す', () => {
  const state = { ...stateWith(), profile: signed(ALICE, { kind: 0, content: JSON.stringify({ name: 'あいこ' }) }) };
  assert.equal(nameOf(state, ALICE.pubkey), 'あいこ');
  assert.equal(nameOf({ ...state, profile: null }, ALICE.pubkey, { fallback: 'ユーザー名' }), 'ユーザー名');
  assert.equal(nameOf(state, BOB.pubkey, { fallback: 'ユーザー名' }), 'ユーザー名');
});

test('フォロー：フォローしている人の投稿だけ。返信は入れない。すべてのイベントには全部入る', () => {
  const followed = signed(BOB, { content: 'フォローの投稿', created_at: TIME });
  const stranger = signed(CAROL, { content: 'あなた宛て', tags: [['p', ALICE.pubkey]], created_at: TIME + 1 });
  const followedReply = signed(BOB, { content: 'フォローの人の返信', tags: [['e', stranger.id, '', 'root'], ['p', CAROL.pubkey]], created_at: TIME + 2 });
  const followedToMe = signed(BOB, { content: 'フォローの人からあなたへの返信', tags: [['e', stranger.id, '', 'reply'], ['p', ALICE.pubkey]], created_at: TIME + 3 });
  const state = stateWith({ follows: [BOB], notes: [followed, stranger, followedReply, followedToMe] });
  const rows = inboxRows(state);
  assert.deepEqual(filterRows(state, rows, { filter: 'follow' }).map((row) => row.id), [followed.id]);
  assert.deepEqual(filterRows(state, rows, { filter: 'addressed' }).map((row) => row.id).sort(), [stranger.id, followedToMe.id].sort());
  assert.equal(filterRows(state, rows, { filter: 'all' }).length, 4);
});

test('フィルターの条件：投稿の行だけを絞る。宛先（返信かメンション）・画像・VIP・今日。選んだものは、すべてに合う（宛先の中は、どれか）', () => {
  const now = Math.floor(Date.now() / 1000);
  const mine = signed(ALICE, { content: '自分の投稿', created_at: now - 9000 });
  const reply = signed(BOB, { content: '返信です', tags: [['e', mine.id, '', 'reply'], ['p', ALICE.pubkey]], created_at: now });
  const mention = signed(DAVE, { content: '@あなた', tags: [['p', ALICE.pubkey]], created_at: now });
  const vipMention = signed(CAROL, { content: 'VIPからの@あなた', tags: [['p', ALICE.pubkey]], created_at: now });
  const photo = signed(BOB, { content: '今日の写真 https://img.example/a.png', created_at: now });
  const old = signed(BOB, { content: '昨日の投稿', created_at: now - 3 * 86400 });
  const state = stateWith({
    follows: [BOB],
    notes: [mine, reply, mention, vipMention, photo, old],
    vip: [CAROL.pubkey],
  });
  const rows = inboxRows(state);
  const ids = (narrow) => filterRows(state, rows, { narrow }).map((row) => row.id).sort();
  const of = (...events) => events.map((event) => event.id).sort();
  assert.equal(ids({}).length, rows.length);
  assert.deepEqual(ids({ reply: true }), of(reply));
  assert.deepEqual(ids({ mention: true }), of(mention, vipMention));
  assert.deepEqual(ids({ reply: true, mention: true }), of(reply, mention, vipMention));
  assert.deepEqual(ids({ image: true }), of(photo));
  assert.deepEqual(ids({ vip: true }), of(vipMention));
  assert.deepEqual(ids({ mention: true, vip: true }), of(vipMention));
  assert.ok(!ids({ today: true }).includes(old.id));
  assert.deepEqual(ids({ today: true, image: true }), of(photo));
});

test('フィルターの条件は投稿の行だけを絞る。条件を選ぶと、リアクションの行は出ない。未読だけは、リアクションの行も絞る', () => {
  const mine = signed(ALICE, { content: '私の投稿', created_at: TIME });
  const heart = signed(BOB, { kind: 7, content: '+', tags: [['e', mine.id], ['p', ALICE.pubkey]], created_at: TIME + 1 });
  const state = stateWith({ notes: [mine], reactions: [heart] });
  const rows = inboxRows(state);
  // すべてのイベントには、自分の投稿とリアクションの二つが並ぶ
  assert.equal(filterRows(state, rows, {}).length, 2);
  assert.equal(filterRows(state, rows, { narrow: { today: true } }).length, 0);
  assert.equal(filterRows(state, rows, { unreadOnly: true }).length, 1);
});

test('絵文字を入れる：選んだ場所（選択の始まりと終わり）に :名前: を入れ、カーソルは入れたものの後ろへ', () => {
  assert.deepEqual(insertShortcode('こんにちは', 5, 5, 'party'), { text: 'こんにちは:party:', caret: 5 + ':party:'.length });
  assert.deepEqual(insertShortcode('ab cd', 2, 3, 'x'), { text: 'ab:x:cd', caret: 2 + ':x:'.length }, '選んだ字は、絵文字に替わる');
  assert.deepEqual(insertShortcode('', null, null, 'party'), { text: ':party:', caret: ':party:'.length }, 'フォーカスが無いときは、後ろへ入れる');
});

test('本文のカスタム絵文字：emoji タグに同じ名前と https の画像があるものだけ、画像の区間にする', () => {
  const tags = [['emoji', 'blobcat', 'https://emoji.example/blobcat.png'], ['emoji', 'plain', 'http://emoji.example/plain.png']];
  assert.deepEqual(emojiSegmentsOf('こんにちは :blobcat: です', tags), [
    { type: 'text', value: 'こんにちは ' },
    { type: 'emoji', shortcode: 'blobcat', url: 'https://emoji.example/blobcat.png' },
    { type: 'text', value: ' です' },
  ]);
  assert.deepEqual(emojiSegmentsOf(':blobcat::blobcat:', tags).map((segment) => segment.type), ['emoji', 'emoji']);
  assert.deepEqual(emojiSegmentsOf(':plain: :missing:', tags), [{ type: 'text', value: ':plain: :missing:' }]);
  assert.deepEqual(emojiSegmentsOf('文字だけ', []), [{ type: 'text', value: '文字だけ' }]);
  assert.deepEqual(emojiSegmentsOf('', tags), [{ type: 'text', value: '' }]);
});

test('カスタム絵文字：:名前: と、同じ名前の emoji タグ（https の画像）がそろうものだけ、画像で出す', () => {
  const custom = signed(BOB, { kind: 7, content: ':blobcat:', tags: [['emoji', 'blobcat', 'https://emoji.example/blobcat.png']] });
  assert.deepEqual(customEmojiOf(custom), { shortcode: 'blobcat', url: 'https://emoji.example/blobcat.png' });
  const insecure = signed(BOB, { kind: 7, content: ':blobcat:', tags: [['emoji', 'blobcat', 'http://emoji.example/blobcat.png']] });
  assert.equal(customEmojiOf(insecure), null);
  const missing = signed(BOB, { kind: 7, content: ':blobcat:', tags: [] });
  assert.equal(customEmojiOf(missing), null);
  assert.equal(customEmojiOf(signed(BOB, { kind: 7, content: '+' })), null);
});

test('リアクションの集計：カスタム絵文字は「:名前:」でまとめ、画像の元（url）を持つ', () => {
  const target = signed(ALICE, { content: '対象', created_at: TIME });
  const heart = signed(BOB, { kind: 7, content: '+', tags: [['e', target.id]], created_at: TIME + 1 });
  const custom = signed(CAROL, { kind: 7, content: ':blobcat:', tags: [['e', target.id], ['emoji', 'blobcat', 'https://emoji.example/blobcat.png']], created_at: TIME + 2 });
  const state = stateWith({ notes: [target], reactions: [heart, custom] });
  const summary = reactionSummary(state, target.id);
  assert.deepEqual(new Map(summary.counts), new Map([['♡', 1], [':blobcat:', 1]]));
  assert.equal(summary.glyphs.get(':blobcat:').url, 'https://emoji.example/blobcat.png');
  assert.equal(summary.glyphs.get('♡'), null);
});

test('カスタム絵文字の並び（よく使う順）：選んだ回数の多い順に先に。同じ回数と、使っていないものは一覧の順のまま。入力は並べ替えない', () => {
  const emojis = ['a', 'b', 'c', 'd'].map((shortcode) => ({ shortcode, url: `https://emoji.example/${shortcode}.png` }));
  assert.deepEqual(rankCustomEmojis(emojis, {}).map((emoji) => emoji.shortcode), ['a', 'b', 'c', 'd']);
  assert.deepEqual(rankCustomEmojis(emojis, { c: 2, d: 1, a: 0 }).map((emoji) => emoji.shortcode), ['c', 'd', 'a', 'b']);
  assert.equal(emojis[0].shortcode, 'a', '一覧そのものは変えない');
});

// 写真：読み込んでよいのは、自分と、フォローしている人だけ（foundation.family。知らない人は頭文字の円）
test('写真：知らない人の写真は読み込まない。自分とフォローしている人の写真だけ返す', () => {
  const profileFor = (key) => signed(key, { kind: 0, content: JSON.stringify({ picture: `https://img.example/${key.pubkey.slice(0, 4)}.jpg` }) });
  const state = {
    ...stateWith({ follows: [BOB], profiles: [profileFor(BOB), profileFor(CAROL)] }),
    profile: profileFor(ALICE),
  };
  assert.equal(pictureOf(state, ALICE.pubkey), `https://img.example/${ALICE.pubkey.slice(0, 4)}.jpg`);
  assert.equal(pictureOf(state, BOB.pubkey), `https://img.example/${BOB.pubkey.slice(0, 4)}.jpg`);
  assert.equal(pictureOf(state, CAROL.pubkey), '');
});

test('暗号化した部分の人も、公開の部分の人と同じように隠し、ブロックの箱に出す', () => {
  const hidden = signed(CAROL, { content: 'かくれる', tags: [['p', ALICE.pubkey]], created_at: TIME + 2 });
  const state = { ...stateWith({ follows: [CAROL], notes: [hidden], mutes: [BOB] }), hiddenBlocks: [CAROL.pubkey] };
  assert.deepEqual(boxRows(state, 'inbox'), []);
  assert.deepEqual(boxRows(state, 'mutes').map((row) => row.pubkey).sort(), [BOB.pubkey, CAROL.pubkey].sort());
});

test('名前を読む人：本文が指す人と返信先のうち、まだ名前のない人だけ。自分は入れず、新しい投稿から、一度ずつ', () => {
  const EVE = keyFrom('5'.repeat(64));
  const older = signed(BOB, { content: `nostr:${npubFromHex(CAROL.pubkey)} nostr:${npubFromHex(ALICE.pubkey)}`, created_at: TIME });
  const reply = signed(BOB, { content: `やあ nostr:${npubFromHex(CAROL.pubkey)}`, tags: [['e', 'a'.repeat(64), '', 'root'], ['p', DAVE.pubkey]], created_at: TIME + 1 });
  const plain = signed(BOB, { content: 'タグだけ', tags: [['p', EVE.pubkey]], created_at: TIME + 2 });
  assert.deepEqual(unnamedIn(stateWith(), [older, reply, plain]), [DAVE.pubkey, CAROL.pubkey]);
  const carol = signed(CAROL, { kind: 0, content: JSON.stringify({ name: 'キャロル' }), created_at: TIME });
  assert.deepEqual(unnamedIn(stateWith({ profiles: [carol] }), [older, reply, plain]), [DAVE.pubkey]);
});
