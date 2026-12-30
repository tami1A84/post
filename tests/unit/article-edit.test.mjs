// 公開した記事を直す：触っていないものを変えない、新しい版を黙って消さない、送れなくても失わない。
// リレーは偽のもの（下の Relay）だけ。外へは送らない。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, CAROL, signed } from './helpers.mjs';

globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.localStorage = { getItem: () => JSON.stringify({ type: 'nip07', pubkey: ALICE.pubkey }), setItem() {}, removeItem() {} };
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
const extension = { getPublicKey: async () => ALICE.pubkey, signEvent: async (template) => signed(ALICE, template) };
globalThis.window.nostr = extension;
globalThis.nostr = extension;

const relay = { events: [], sent: [], accept: true, up: true, sockets: new Set() };
// 止まったリレー：つながっているものは切れ、新しくはつながらない（読みの接続は、続けて使うので残っている）
const goDown = () => {
  relay.up = false;
  for (const socket of relay.sockets) socket.onclose?.();
};
globalThis.WebSocket = class Relay {
  constructor() {
    relay.sockets.add(this);
    setTimeout(() => (relay.up ? this.onopen?.() : this.onclose?.()), 0);
  }
  send(text) {
    const [type, second, ...filters] = JSON.parse(text);
    const reply = (...message) => this.onmessage?.({ data: JSON.stringify(message) });
    if (type === 'REQ') {
      for (const event of relay.events) if (filters.some((filter) => filter.kinds.includes(event.kind) && filter.authors.includes(event.pubkey))) reply('EVENT', second, event);
      reply('EOSE', second);
    } else if (type === 'EVENT') {
      relay.sent.push(second);
      if (relay.accept) relay.events = [...relay.events.filter((event) => event.kind !== second.kind), second];
      reply('OK', second.id, relay.accept, relay.accept ? '' : 'blocked: test');
    }
  }
  close() {}
};

const { buildArticleEdit, editableArticle, articleImageOf } = await import('../../app/write.js');
const { nprofileFromHex, npubFromHex } = await import('../../app/bech32.js');
const { addressOf, isNewer } = await import('../../app/events.js');
const { getState, resetAccount, update } = await import('../../app/store.js');
const { closeCompose, keepDraft, openCompose } = await import('../../app/actions.js');
const { TEXT, editArticle, saveArticle } = await import('../../app/article-flow.js');
const { ownArticleLink } = await import('../../app/article.js');

const D = 'harvest-2026';
const AT = 1_798_000_000;
const bob = `nostr:${npubFromHex(BOB.pubkey)}`;
const carol = `nostr:${npubFromHex(CAROL.pubkey)}`;
const names = new Map([[BOB.pubkey, 'ボブ'], [CAROL.pubkey, 'キャロル']]);
const nameFor = (pubkey) => names.get(pubkey);
const TAGS = [
  ['d', D],
  ['title', '秋の畑'],
  ['summary', 'ほかのアプリで書いた要約'],
  ['image', 'https://img.example/a.jpg', '1200x800'],
  ['published_at', String(AT - 5000)],
  ['t', '畑'],
  ['a', `30023:${BOB.pubkey}:other`, 'wss://r.example'],
  ['e', '1'.repeat(64)],
  ['p', BOB.pubkey, 'wss://bob.example'],
  ['p', '9'.repeat(64)],
  ['client', 'ほかのアプリ'],
];
const article = (more = {}) => signed(ALICE, { kind: 30023, tags: TAGS, content: `## 収穫\n\n${bob} と掘った。\n`, created_at: AT, ...more });
const edited = (latest, change = {}) => {
  const image = articleImageOf(latest);
  const open = editableArticle(latest.content, nameFor);
  return buildArticleEdit({ latest, title: '秋の畑', photoUrl: image, image, now: AT + 100, ...open, ...change });
};

test('何も直さなければ、本文もタグもまったく同じ。人の参照は「@名前」で直せる', () => {
  const contents = [
    `${bob} と ${carol}、もう一度 ${bob}さん`,
    `nostr:${nprofileFromHex(BOB.pubkey, { relays: ['wss://bob.example'] })} と [リンク](${carol})`,
    `@ボブ と書いてある本文に ${bob}`, // はじめから「@ボブ」という文字がある
    `署名なしの @${npubFromHex(BOB.pubkey)} は文字のまま`,
    `改行が\r\n違う\r\n${bob}\r\n`,
    '```\nコード  \n```\n\n  末尾の空白  \n\n',
  ];
  for (const content of contents) {
    const latest = article({ content });
    const template = edited(latest);
    assert.equal(template.content, content);
    assert.deepEqual(template.tags, latest.tags);
  }
  assert.equal(editableArticle(contents[0], nameFor).text, '@ボブ と @キャロル、もう一度 @ボブさん');
  assert.ok(editableArticle(contents[2], nameFor).text.endsWith(bob)); // 取り違えるときは、文字のまま残す
  // 同じ名前の二人・片方がもう片方の頭になる名前でも、取り違えない
  for (const second of ['ボブ', 'ボブ2']) {
    const same = editableArticle(`${bob} と ${carol}`, (pubkey) => (pubkey === BOB.pubkey ? 'ボブ' : second));
    assert.equal(edited(article({ content: `${bob} と ${carol}` }), same).content, `${bob} と ${carol}`);
  }
});

test('直したところだけが変わる。知らないタグと最初に公開した時刻は残り、時刻は必ず前の版より後', () => {
  const latest = article();
  const template = edited(latest, { title: '冬の畑', text: '## 収穫\n\n@ボブ と掘った。雪が降った。\n', now: AT - 9999 });
  assert.equal(template.content, `## 収穫\n\n${bob} と掘った。雪が降った。\n`);
  assert.deepEqual(template.tags, TAGS.map((tag) => (tag[0] === 'title' ? ['title', '冬の畑'] : tag)));
  assert.equal(template.created_at, AT + 1);
  assert.ok(isNewer(signed(ALICE, template), latest));

  const old = article({ tags: [['d', D], ['title', '題']] });
  assert.deepEqual(edited(old, { title: '題', text: '新しい本文' }).tags.at(-1), ['published_at', String(AT)]);
  assert.equal(edited(latest, { title: ' ' }), null);
  assert.equal(edited(latest, { text: ' \n' }), null);
});

test('人：消した人の p は外し、足した人の p を足す。本文に出ていない人の p は残す', () => {
  const template = edited(article(), { text: '@キャロル と掘った', mentions: [{ name: 'キャロル', pubkey: CAROL.pubkey }] });
  assert.deepEqual(template.tags.filter((tag) => tag[0] === 'p'), [['p', '9'.repeat(64)], ['p', CAROL.pubkey]]);
});

test('見出しの写真：替える・外す・触らない。欄に出せない写真は、直しても消えない', () => {
  const image = (template) => template.tags.filter((tag) => tag[0] === 'image');
  assert.deepEqual(image(edited(article(), { photoUrl: 'https://img.example/b.jpg' })), [['image', 'https://img.example/b.jpg']]);
  assert.deepEqual(image(edited(article(), { photoUrl: null })), []);
  const http = article({ tags: [['d', D], ['title', '題'], ['image', 'http://old.example/a.jpg']] });
  assert.equal(articleImageOf(http), null);
  assert.deepEqual(image(edited(http, { text: '直した' })), [['image', 'http://old.example/a.jpg']]);
});

// ---- 流れ：開く → 直す → 保存 ----

const address = `30023:${ALICE.pubkey}:${D}`;
const compose = () => getState().ui.compose;
// 開いている欄から、直したものを渡す（compose.js の currentDraft と同じ形）
const draftFrom = (change = {}) => ({ draftId: compose().draftId, text: compose().text, mentions: compose().mentions, photoUrl: compose().photoUrl, article: compose().article, ...change });
async function open() {
  update({ ui: { ...getState().ui, sheet: { kind: 'article', address, token: 'x' } } });
  await editArticle(address);
}

beforeEach(() => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, relays: { read: [], write: ['wss://mine.example'] } });
  Object.assign(relay, { events: [article(), signed(BOB, { kind: 0, content: '{"name":"ボブ"}' })], sent: [], accept: true, up: true });
  getState().articles.set(address, relay.events[0]);
});

test('開くと、いまの版を読んで、題・本文・写真が入る', async () => {
  const fresh = article({ created_at: AT + 50, content: `直してあった ${bob}` });
  relay.events[0] = fresh;
  await open();
  assert.equal(compose().text, '直してあった @ボブ');
  assert.equal(compose().photoUrl, 'https://img.example/a.jpg');
  assert.deepEqual(compose().article, { title: '秋の畑', d: D, edit: { id: fresh.id, created_at: AT + 50, image: 'https://img.example/a.jpg' } });
  assert.equal(relay.sent.length, 0);
});

test('リレーから消えている記事は、開かない', async () => {
  relay.events = [];
  await open();
  assert.equal(compose(), null);
  assert.equal(getState().ui.sheet.message, TEXT.gone);
});

test('保存：同じ住所で置き換わり、下書きは残らず、短い投稿は出さない', async () => {
  await open();
  await saveArticle(draftFrom({ text: `${compose().text}\n追記` }));
  assert.ok(relay.sent.length > 0 && relay.sent.every((event) => event.kind === 30023 && addressOf(event) === address));
  assert.equal(relay.sent[0].content, `## 収穫\n\n${bob} と掘った。\n\n追記`);
  assert.equal(compose(), null);
  assert.deepEqual(getState().local.drafts, []);
  assert.equal(getState().articles.get(address).id, relay.sent[0].id);
  assert.match(ownArticleLink(relay.sent[0], [], false, 'https://post.example').href, new RegExp(`\\?v=${relay.sent[0].created_at}$`));
});

test('開いたあとに新しい版が出ていたら、送らずに確かめる。やめれば、どちらも残る。選べば置き換える', async () => {
  await open();
  const newer = article({ created_at: AT + 500, tags: [...TAGS, ['t', '後から']], content: 'ほかで直した' });
  relay.events[0] = newer;
  await saveArticle(draftFrom({ text: 'ここで直した' }));
  assert.equal(relay.sent.length, 0);
  assert.equal(getState().ui.sheet.title, 'ほかの場所で直されています');
  assert.equal(compose().busy, false);
  assert.equal(getState().local.drafts[0].text, 'ここで直した');

  // もう一度押しても、黙っては置き換えない
  const { run } = getState().ui.sheet;
  await saveArticle(draftFrom({ text: 'ここで直した' }));
  assert.equal(relay.sent.length, 0);

  await run();
  assert.equal(relay.sent[0].content, 'ここで直した');
  assert.ok(relay.sent[0].tags.some((tag) => tag[0] === 't' && tag[1] === '後から'));
  assert.ok(relay.sent[0].created_at > newer.created_at);
  assert.deepEqual(getState().local.drafts, []);
});

test('送れない・読めない・消えているとき：書いたものは欄にも下書きにも残り、公開した記事は前のまま', async () => {
  for (const [break_, sentKinds, words] of [
    [() => (relay.accept = false), 1, /受け付けませんでした/],
    [goDown, 0, /最新を読めなかった/],
    [() => (relay.events = []), 0, /今の記事が見つからなかった/],
  ]) {
    Object.assign(relay, { events: [article()], sent: [], accept: true, up: true });
    await open();
    const before = getState().articles.get(address);
    break_();
    await saveArticle(draftFrom({ text: '途中まで直した' }));
    assert.equal(relay.sent.length > 0, sentKinds > 0);
    assert.match(getState().ui.notice, words);
    assert.equal(compose().busy, false);
    const [draft, ...rest] = getState().local.drafts;
    assert.equal(rest.length, 0);
    assert.deepEqual([draft.text, draft.article.edit.id, draft.id], ['途中まで直した', before.id, compose().draftId]);
    assert.equal(getState().articles.get(address), before);
    closeCompose();
    update({ local: { ...getState().local, drafts: [] } });
  }
});

test('直しかけの下書きがあれば、新しく開かずに、その続きを書く。どの記事のどの版かも残る', async () => {
  await open();
  const { article: opened } = compose();
  const id = keepDraft(draftFrom({ text: '直しかけ' }), '');
  closeCompose();
  await open();
  assert.deepEqual([compose().draftId, compose().text, compose().article], [id, '直しかけ', opened]);
  assert.equal(getState().local.drafts.length, 1);
  openCompose();
  assert.equal(compose().article, null); // ふつうの新規ポストには混ざらない
});

test('変わったところがなければ、送らない', async () => {
  await open();
  await saveArticle(draftFrom());
  assert.equal(relay.sent.length, 0);
  assert.match(getState().ui.notice, /変わるところがありません/);
});

test('何も直さずに保存を押しても、送らず、下書きも残さない', async () => {
  await open();
  await saveArticle(draftFrom({}));
  assert.equal(relay.sent.length, 0);
  assert.deepEqual(getState().local.drafts, []);
  assert.equal(compose().draftId, null);
});
