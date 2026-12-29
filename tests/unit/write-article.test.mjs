// 記事（kind:30023）を書く：下書きの形、住所（naddr）、送る・送れないときの流れ、送信済みの行、記事のページでの見え方。
// リレーは偽のもの（下の Relay）だけ。外へは送らない。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, signed } from './helpers.mjs';
import { naddr } from './naddr.mjs';

globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
// NIP-07 の拡張機能で入っていることにする（署名は、テスト用の鍵）
globalThis.localStorage = { getItem: () => JSON.stringify({ type: 'nip07', pubkey: ALICE.pubkey }), setItem() {}, removeItem() {} };
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
let refuseSigning = false;
const extension = {
  getPublicKey: async () => ALICE.pubkey,
  signEvent: async (template) => {
    if (refuseSigning) throw new Error('refused');
    return signed(ALICE, template);
  },
};
globalThis.window.nostr = extension;
globalThis.nostr = extension;

const sent = []; // 届いた EVENT
let accept = true;
globalThis.WebSocket = class Relay {
  constructor(url) {
    this.url = url;
    setTimeout(() => this.onopen?.(), 0);
  }
  send(text) {
    const [type, event] = JSON.parse(text);
    if (type !== 'EVENT') return;
    sent.push({ url: this.url, event });
    this.onmessage?.({ data: JSON.stringify(['OK', event.id, accept, accept ? '' : 'blocked: test']) });
  }
  close() {}
};

const { KIND, buildArticleTemplate } = await import('../../app/write.js');
const { decodeEntity, naddrFrom, npubFromHex } = await import('../../app/bech32.js');
const { ownArticleLink } = await import('../../app/article.js');
const { absorb, getState, resetAccount, update } = await import('../../app/store.js');
const { boxRows, filterRows, inboxRows } = await import('../../app/model.js');
const { patchOf, syncAccount } = await import('../../app/sync.js');
const { keepDraft, newArticle, sendArticle } = await import('../../app/actions.js');
const { articlePage } = await import('../../server/lib/article-page.js');

const NOW = 1_800_000_000;
const D = 'a1b2c3d4e5f60718';

beforeEach(() => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, relays: { read: [], write: ['wss://mine.example'] } });
  sent.length = 0;
  accept = true;
  refuseSigning = false;
});

test('下書きの形：題・住所・写真・公開した時刻のタグ。本文は Markdown のまま。題か本文がなければ作らない', () => {
  const text = '## 見出し\n\n  - 一つめ\n\n@ボブ さんへ';
  const template = buildArticleTemplate({ title: ' 秋の\n畑 ', text, image: 'https://img.example/a.jpg', identifier: D, mentions: [{ name: 'ボブ', pubkey: BOB.pubkey }], now: NOW });
  assert.equal(template.kind, 30023);
  assert.equal(template.kind, KIND.article);
  assert.equal(template.content, `## 見出し\n\n  - 一つめ\n\nnostr:${npubFromHex(BOB.pubkey)} さんへ`);
  assert.deepEqual(template.tags, [['d', D], ['title', '秋の 畑'], ['image', 'https://img.example/a.jpg'], ['published_at', String(NOW)], ['p', BOB.pubkey]]);

  const plain = buildArticleTemplate({ title: '題', text: '本文', identifier: D, now: NOW });
  assert.deepEqual(plain.tags, [['d', D], ['title', '題'], ['published_at', String(NOW)]]);
  assert.equal(buildArticleTemplate({ title: ' ', text: '本文', identifier: D, now: NOW }), null);
  assert.equal(buildArticleTemplate({ title: '題', text: ' \n', identifier: D, now: NOW }), null);
  assert.equal(buildArticleTemplate({ title: '題', text: '本文', identifier: '', now: NOW }), null);
});

test('住所（naddr）：ほかの実装と同じ形で、読み戻せる。長すぎる d は断る', () => {
  const relays = ['wss://mine.example/'];
  for (const identifier of [D, '', '秋の畑']) {
    const code = naddrFrom({ identifier, author: ALICE.pubkey, kind: 30023, relays });
    assert.equal(code, naddr(identifier, { author: ALICE.pubkey, relays }));
    const entity = decodeEntity(code);
    assert.deepEqual([entity.identifier, entity.author, entity.kind, entity.relays], [identifier, ALICE.pubkey, 30023, relays]);
  }
  assert.throws(() => naddrFrom({ identifier: 'あ'.repeat(86), author: ALICE.pubkey, kind: 30023 }));
  const long = signed(ALICE, { kind: 30023, tags: [['d', 'x'.repeat(300)]], content: '本文' });
  assert.equal(ownArticleLink(long, relays, false, 'https://post.example'), null);
});

test('住所は、書きはじめるたびに変わる（前の記事を置き換えない）', () => {
  const ids = Array.from({ length: 20 }, () => newArticle().d);
  assert.equal(new Set(ids).size, 20);
  assert.ok(ids.every((id) => /^[0-9a-f]{16}$/.test(id)));
});

const draftOf = (more = {}) => ({ draftId: null, text: '## はじめに\n\n本文です', replyTo: null, quote: null, mentions: [], photoUrl: null, article: { title: '秋の畑', d: D }, ...more });

test('送る：書き込み用リレーと yabu.me に一度ずつ。送信中も送ったあとも送信済みに出て、下書きは消える', async () => {
  const id = keepDraft(draftOf(), '');
  const sending = sendArticle(draftOf({ draftId: id }));
  const [waiting] = boxRows(getState(), 'sent');
  assert.deepEqual([waiting.type, waiting.pending, waiting.title], ['article', true, '秋の畑']);
  await sending;
  assert.deepEqual(sent.map(({ url }) => url).sort(), ['wss://mine.example/', 'wss://yabu.me/']);
  assert.ok(sent.every(({ event }) => event.kind === 30023)); // 短い投稿は、一緒に送らない
  const rows = boxRows(getState(), 'sent');
  assert.deepEqual(rows.map((row) => [row.type, row.pending, row.title]), [['article', false, '秋の畑']]);
  assert.deepEqual(getState().local.drafts, []);
  assert.equal(getState().ui.notice, '記事を公開しました。「送信済み」から開けます。');
  assert.deepEqual(inboxRows(getState()), []);
});

test('送れないとき：記事のまま下書きに戻し、送り直しても同じ住所を使う', async () => {
  accept = false;
  await sendArticle(draftOf({ photoUrl: 'https://img.example/a.jpg' }));
  assert.deepEqual(boxRows(getState(), 'sent'), []);
  const [draft] = getState().local.drafts;
  assert.deepEqual([draft.article, draft.text, draft.photoUrl], [{ title: '秋の畑', d: D }, '## はじめに\n\n本文です', 'https://img.example/a.jpg']);
  assert.match(getState().ui.notice, /どのリレーも受け付けませんでした.*下書きに残してあります。$/);

  accept = true;
  await sendArticle({ ...draft, draftId: draft.id });
  assert.deepEqual([...new Set(sent.map(({ event }) => event.tags[0][1]))], [D]);
  assert.deepEqual(getState().local.drafts, []);
  assert.equal(boxRows(getState(), 'sent').length, 1);
});

test('署名を断ったときは、何も送らず、下書きに戻す', async () => {
  refuseSigning = true;
  await sendArticle(draftOf());
  assert.equal(sent.length, 0);
  assert.equal(getState().local.drafts.length, 1);
});

test('題か本文がなければ、送らずに伝える', async () => {
  await sendArticle(draftOf({ article: { title: '', d: D } }));
  assert.equal(sent.length, 0);
  assert.equal(getState().ui.notice, 'タイトルと本文を入れてから送ってください');
});

test('同期：ご自身の記事だけを読み、住所ごとに新しい版を残す。送信済みでタイトルと本文から探せる', async () => {
  const article = (key, title, created_at, extra = []) => signed(key, { kind: 30023, tags: [['d', D], ['title', title], ...extra], content: '畑の話', created_at });
  const old = article(ALICE, '前の題', NOW);
  const fresh = article(ALICE, '新しい題', NOW + 100, [['published_at', String(NOW)]]);
  const asked = [];
  const query = async (urls, filters) => {
    asked.push(...filters);
    return { events: filters.some((filter) => filter.kinds?.includes(30023)) ? [fresh, old, article(BOB, 'ほかの人', NOW)] : [], reached: 1 };
  };
  const patch = await syncAccount(ALICE.pubkey, { query, relays: async () => ({ event: null, read: ['wss://r.example'], write: [] }), relayLists: async () => new Map() });
  assert.ok(asked.filter((filter) => filter.kinds?.includes(30023)).every((filter) => filter.authors[0] === ALICE.pubkey && filter.limit === 20));
  absorb(patch);
  absorb(patchOf(ALICE.pubkey, [old])); // 古い版が後から届いても、戻らない
  const rows = boxRows(getState(), 'sent');
  assert.deepEqual(rows.map((row) => [row.title, row.at]), [['新しい題', NOW]]);
  assert.equal(filterRows(getState(), rows, { search: '新しい' }).length, 1);
  assert.equal(filterRows(getState(), rows, { search: '畑の話' }).length, 1);
  assert.equal(filterRows(getState(), rows, { search: 'ない言葉' }).length, 0);
});

test('送った記事は、送信済みの行のリンクから、記事のページで題・写真・本文・人の名前まで読める', async () => {
  const template = buildArticleTemplate({ title: '秋の畑', text: '## 収穫\n\n@ボブ と**大根**を抜いた', image: 'https://img.example/a.jpg', identifier: D, mentions: [{ name: 'ボブ', pubkey: BOB.pubkey }], now: NOW });
  const event = signed(ALICE, template);
  const { href } = ownArticleLink(event, ['wss://mine.example/'], false, 'https://post.example');
  assert.ok(href.startsWith('https://post.example/a/naddr1'));
  const bob = signed(BOB, { kind: 0, content: JSON.stringify({ name: 'ボブ' }) });
  const response = await articlePage(href.split('/a/')[1], {
    query: async (urls, [filter]) => ({ events: filter.kinds.includes(30023) && filter['#d'][0] === D ? [event] : [bob] }),
    relayLists: async () => new Map(),
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>秋の畑<\/h1>/);
  assert.match(html, /class="story__cover" src="https:\/\/img\.example\/a\.jpg"/);
  assert.match(html, /<h2>収穫<\/h2>\n<p><span class="story__ref">@ボブ<\/span> と<strong>大根<\/strong>を抜いた<\/p>/);
});
