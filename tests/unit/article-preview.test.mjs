// 書いている記事のプレビュー：記事のページと同じ中身で、危ないものは動かず、リンクは押せず、どこにも送らない。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, signed } from './helpers.mjs';
import { naddr } from './naddr.mjs';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
let opened = 0;
globalThis.WebSocket = class {
  constructor() {
    opened += 1;
  }
  close() {}
};

const { getState, resetAccount, update } = await import('../../app/store.js');
const { openCompose } = await import('../../app/actions.js');
const { keepWork, previewOf } = await import('../../app/article-flow.js');
const { buildArticleEdit, buildArticleTemplate } = await import('../../app/write.js');
const { npubFromHex } = await import('../../app/bech32.js');
const { previewDocument } = await import('../../app/screens/article-preview.js');
const { articlePage } = await import('../../server/lib/article-page.js');

const D = 'harvest';
const AT = 1_798_000_000;
const draft = (more = {}) => ({ draftId: null, text: '## 収穫\n\n@ボブ と[畑](https://example.com/a)で', mentions: [{ name: 'ボブ', pubkey: BOB.pubkey }], photoUrl: 'https://img.example/a.jpg', ...more, article: { title: '秋の畑', d: D, ...more.article } });
const bodyOf = (html) => /<article>[\s\S]*<\/article>/.exec(html)[0];
const show = (event, more = {}) => previewDocument(event, { author: 'アリス', names: new Map([[BOB.pubkey, 'ボブ']]), ...more });

beforeEach(() => {
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, relays: { read: [], write: ['wss://mine.example'] } });
  opened = 0;
});

test('公開したあとの記事のページと、リンクが押せないことのほかは同じ中身', async () => {
  const event = previewOf(draft());
  const stored = [signed(ALICE, event), signed(ALICE, { kind: 0, content: '{"name":"アリス"}' }), signed(BOB, { kind: 0, content: '{"name":"ボブ"}' })];
  const query = async (urls, filters) => ({ events: stored.filter((item) => filters.some(({ kinds, authors }) => kinds.includes(item.kind) && authors.includes(item.pubkey))) });
  const page = await articlePage(naddr(D, { author: ALICE.pubkey, relays: ['wss://hint.example'] }), { query, relayLists: async () => new Map() });
  const published = bodyOf(await page.text());
  assert.match(published, /<a href="https:\/\/example\.com\/a"/);
  assert.match(published, /@ボブ/);
  assert.equal(bodyOf(show(event)), published.replace(/<a href="[^"]*" rel="[^"]*">/g, '<a>'));
});

test('書かれたタグやスクリプトは文字のまま。枠の CSP はスクリプトを止める', () => {
  const event = previewOf(draft({ text: '<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) </article><iframe src="https://a.example">', mentions: [], article: { title: '</h1><script>1</script>' } }));
  const html = show(event, { author: '<b>アリス</b>', css: '.story{}' });
  assert.equal(/<script|<iframe|<b>|onerror=[^&]*>(?!.*&gt;)|<a href|<img src="x/.test(html), false, html);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https:; base-uri 'none'; form-action 'none'"/);
});

test('中身は、公開・保存するときと同じ作り方。リレーにはつながない', () => {
  const { article, text, mentions, photoUrl } = draft();
  const fresh = previewOf(draft());
  assert.deepEqual(fresh, buildArticleTemplate({ title: article.title, text, image: photoUrl, identifier: D, mentions, now: fresh.created_at }));

  const latest = signed(ALICE, { kind: 30023, created_at: AT, tags: [['d', D], ['title', '前'], ['published_at', String(AT - 86_400 * 9)], ['t', '畑']], content: '前の本文' });
  getState().articles.set(`30023:${ALICE.pubkey}:${D}`, latest);
  const edit = { id: latest.id, created_at: AT, image: null };
  const fixed = previewOf(draft({ article: { edit } }));
  assert.deepEqual(fixed, buildArticleEdit({ latest, title: article.title, text, photoUrl, image: null, mentions, now: fixed.created_at }));
  // 最初に公開した日のまま。本文を消している途中でも同じ
  assert.match(show(fixed), /2026\/12\/14/);
  assert.match(show(previewOf(draft({ text: '', article: { edit } }))), /2026\/12\/14/);
  assert.equal(opened, 0);
});

test('タイトルや本文がまだなくても、あるものだけで出す', () => {
  assert.match(show(previewOf(draft({ text: '', photoUrl: null, article: { title: '秋の畑' } }))), /<h1>秋の畑<\/h1>/);
  const untitled = show(previewOf(draft({ article: { title: ' ' } })));
  assert.match(untitled, /<h1>（タイトルのない記事）<\/h1>/);
  assert.match(untitled, /<h2>収穫<\/h2>/);
});

test('プレビューを出すとき、書いたものを同じ下書きに残す。送ってはいない', () => {
  openCompose({ article: { title: '', d: D } });
  const id = keepWork(draft());
  assert.equal(getState().ui.compose.draftId, id);
  assert.equal(keepWork(draft({ draftId: id, text: '続き' })), id);
  assert.deepEqual(getState().local.drafts.map((item) => [item.id, item.text, item.article.title]), [[id, '続き', '秋の畑']]);
  assert.equal(opened, 0);
});
