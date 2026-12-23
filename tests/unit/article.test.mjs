import test from 'node:test';
import assert from 'node:assert/strict';
import { articleLink, articleOf, articleUrls, fetchArticle } from '../../app/article.js';
import { decodeEntity, npubFromHex } from '../../app/bech32.js';
import { articlesOf, previewOf, rowSummaryOf, segmentsOf } from '../../app/content.js';
import { parseRoute } from '../../app/router.js';

const AUTHOR = 'ab'.repeat(32);

// NIP-19 の naddr を、テスト側で組み立てる（アプリは読むだけで、作らない）
function naddr(identifier, { author = AUTHOR, kind = 30023, relays = [] } = {}) {
  const tlv = (type, bytes) => [type, bytes.length, ...bytes];
  const bytes = [
    ...tlv(0, [...new TextEncoder().encode(identifier)]),
    ...relays.flatMap((relay) => tlv(1, [...new TextEncoder().encode(relay)])),
    ...tlv(2, [...Buffer.from(author, 'hex')]),
    ...tlv(3, [(kind >>> 24) & 255, (kind >>> 16) & 255, (kind >>> 8) & 255, kind & 255]),
  ];
  const charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const data = [];
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = ((acc << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >>> bits) & 31);
    }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const hrp = 'naddr';
  const polymod = (values) =>
    values.reduce((chk, value) => {
      const top = chk >>> 25;
      let next = ((chk & 0x1ffffff) << 5) ^ value;
      [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => {
        if ((top >>> i) & 1) next ^= g;
      });
      return next;
    }, 1);
  const expanded = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expanded, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((p) => (mod >>> (5 * (5 - p))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => charset[d]).join('')}`;
}

test('naddr を読む。d は日本語でも空でもよい', () => {
  const entity = decodeEntity(naddr('長文の記事', { relays: ['wss://relay.example'] }));
  assert.equal(entity.type, 'naddr');
  assert.equal(entity.identifier, '長文の記事');
  assert.equal(entity.author, AUTHOR);
  assert.equal(entity.kind, 30023);
  assert.deepEqual(entity.relays, ['wss://relay.example']);
  assert.equal(decodeEntity(naddr('')).identifier, '');
});

test('長文記事の参照は印にして、文字にしない。ほかの naddr は文字のまま', () => {
  const ref = naddr('a');
  const text = `読んで nostr:${ref} おすすめ nostr:${ref}`;
  assert.deepEqual(rowSummaryOf(text), { text: '読んで おすすめ', photo: false, link: false, article: true, quote: false });
  assert.equal(previewOf(text), '読んで おすすめ');
  assert.deepEqual(articlesOf(text), [{ address: `30023:${AUTHOR}:a`, naddr: ref, pubkey: AUTHOR, identifier: 'a', relays: [] }]);
  const emojiSet = `nostr:${naddr('set', { kind: 30030 })}`;
  assert.deepEqual(segmentsOf(emojiSet), [{ type: 'text', value: emojiSet }]);
  assert.equal(segmentsOf(`nostr:${npubFromHex(AUTHOR)}`)[0].type, 'mention');
});

test('naddr は、投稿を読む画面の経路にしない', () => {
  assert.deepEqual(parseRoute(`#/e/${naddr('a')}`), { name: 'notFound' });
});

test('カードの中身：題・要約・画像。要約がなければ本文の頭、画像は https だけ', () => {
  const full = { tags: [['title', '題'], ['summary', '要約'], ['image', 'https://img.example/a.jpg']], content: '本文' };
  assert.deepEqual(articleOf(full), { title: '題', summary: '要約', image: 'https://img.example/a.jpg' });
  const bare = { tags: [['image', 'http://img.example/a.jpg']], content: '# 見出し\n\n![図](https://img.example/x.png) [ここ](https://example.com) を**読む**' };
  assert.deepEqual(articleOf(bare), { title: '', summary: '見出し ここ を 読む', image: null });
});

test('記事は、作者と d の合う新しい版を使う', async () => {
  const event = (created_at, d, title, pubkey = AUTHOR) => ({ id: `${created_at}`, kind: 30023, pubkey, created_at, tags: [['d', d], ['title', title]], content: '' });
  let asked;
  const query = async (urls, filters) => {
    asked = { urls, filters };
    return { events: [event(1, 'a', '古い'), event(3, 'b', '別の記事'), event(2, 'a', '新しい'), event(9, 'a', '別の人', 'cd'.repeat(32))] };
  };
  const found = await fetchArticle({ pubkey: AUTHOR, identifier: 'a' }, { urls: ['wss://relay.example'], query });
  assert.equal(found.title, '新しい');
  assert.deepEqual(asked.filters, [{ kinds: [30023], authors: [AUTHOR], '#d': ['a'] }]);
});

test('読みに行くリレー：naddr の場所は wss を3つまで', () => {
  const relays = ['wss://a.example', 'ws://plain.example', 'wss://b.example', 'wss://c.example', 'wss://d.example'];
  const urls = articleUrls({ relays }, { read: ['wss://mine.example'] }, { write: ['wss://author.example'] });
  assert.deepEqual(urls, ['wss://a.example/', 'wss://b.example/', 'wss://c.example/', 'wss://mine.example/', 'wss://yabu.me/', 'wss://author.example/']);
});

test('カードのリンク：ホーム画面のアプリからは Safari に渡す', () => {
  assert.deepEqual(articleLink('naddr1abc', false), { href: 'https://njump.me/naddr1abc', target: '_blank', rel: 'noopener noreferrer' });
  assert.deepEqual(articleLink('naddr1abc', true), { href: 'x-safari-https://njump.me/naddr1abc', rel: 'noopener noreferrer' });
});
