import test from 'node:test';
import assert from 'node:assert/strict';
import { articleLink, articleOf, articleUrls, fetchCard, icsLink, invitationLink } from '../../app/article.js';
import { decodeEntity, npubFromHex } from '../../app/bech32.js';
import { eventOf } from '../../app/calendar-event.js';
import { cardsOf, previewOf, rowSummaryOf, segmentsOf } from '../../app/content.js';
import { parseRoute } from '../../app/router.js';
import { naddr as buildNaddr } from './naddr.mjs';

const AUTHOR = 'ab'.repeat(32);
const naddr = (identifier, options = {}) => buildNaddr(identifier, { author: AUTHOR, ...options });

test('naddr を読む。d は日本語でも空でもよい', () => {
  const entity = decodeEntity(naddr('長文の記事', { relays: ['wss://relay.example'] }));
  assert.equal(entity.type, 'naddr');
  assert.equal(entity.identifier, '長文の記事');
  assert.equal(entity.author, AUTHOR);
  assert.equal(entity.kind, 30023);
  assert.deepEqual(entity.relays, ['wss://relay.example']);
  assert.equal(decodeEntity(naddr('')).identifier, '');
});

test('naddr の参照は印にして、文字にしない', () => {
  const ref = naddr('a');
  const text = `読んで nostr:${ref} おすすめ nostr:${ref}`;
  assert.deepEqual(rowSummaryOf(text), { text: '読んで おすすめ', photo: false, link: false, article: true, event: false, ref: false, quote: false });
  assert.equal(previewOf(text), '読んで おすすめ');
  assert.deepEqual(cardsOf(text), [{ type: 'article', address: `30023:${AUTHOR}:a`, naddr: ref, kind: 30023, pubkey: AUTHOR, identifier: 'a', relays: [] }]);
  assert.equal(segmentsOf(`nostr:${npubFromHex(AUTHOR)}`)[0].type, 'mention');
});

test('予定（31922・31923）は予定の印、そのほかの naddr はリンクの印になる', () => {
  const day = `nostr:${naddr('d', { kind: 31922 })}`;
  const timed = `nostr:${naddr('t', { kind: 31923 })}`;
  const emojiSet = `nostr:${naddr('set', { kind: 30030 })}`;
  const text = `予定 ${day} ${timed} ${emojiSet}`;
  assert.deepEqual(cardsOf(text).map((card) => [card.type, card.kind]), [['event', 31922], ['event', 31923], ['address', 30030]]);
  assert.deepEqual(rowSummaryOf(text), { text: '予定', photo: false, link: false, article: false, event: true, ref: true, quote: false });
  assert.equal(previewOf(text), '予定');
});

test('予定のカードの中身：題、日時（この端末の時刻）、場所', () => {
  const unix = (...parts) => String(Math.floor(new Date(...parts).getTime() / 1000));
  const event = (kind, tags) => ({ kind, tags, content: '' });
  assert.deepEqual(eventOf(event(31923, [['title', '忘年会'], ['start', unix(2026, 11, 24, 18, 0)], ['end', unix(2026, 11, 24, 20, 0)], ['location', '渋谷']])), {
    title: '忘年会',
    when: '2026年12月24日(木) 18:00〜20:00',
    location: '渋谷',
    description: '',
    invitation: false,
  });
  const invitation = eventOf({ kind: 31923, content: '一行目\r\n\n\n\n二行目\u202e', tags: [['summary', 'ひとこと'], ['L', 'xyz.atwig.invitation'], ['l', 'paper', 'xyz.atwig.invitation']] });
  assert.equal(invitation.invitation, true);
  assert.equal(invitation.description, 'ひとこと\n\n一行目\n\n二行目');
  assert.equal(eventOf(event(31923, [['start', unix(2026, 11, 31, 23, 0)], ['end', unix(2027, 0, 1, 1, 0)]])).when, '2026年12月31日(木) 23:00〜2027年1月1日(金) 1:00');
  assert.equal(eventOf(event(31923, [['start', unix(2026, 11, 24, 9, 5)]])).when, '2026年12月24日(木) 9:05');
  assert.equal(eventOf(event(31922, [['start', '2026-12-24'], ['end', '2026-12-25']])).when, '2026年12月24日(木) 終日');
  assert.equal(eventOf(event(31922, [['start', '2026-12-24'], ['end', '2026-12-27']])).when, '2026年12月24日(木)〜12月26日(土) 終日');
  assert.deepEqual(eventOf(event(31922, [['name', '古い形'], ['start', '2026-02-30']])), { title: '古い形', when: '', location: '', description: '', invitation: false });
});

test('予定は、種類と作者と d の合う版を読む。そのほかは題だけ', async () => {
  let asked;
  const query = async (urls, filters) => {
    asked = filters;
    return { events: [{ id: '1', kind: 31924, pubkey: AUTHOR, created_at: 1, tags: [['d', 'a'], ['title', '仕事']], content: '' }] };
  };
  assert.deepEqual(await fetchCard({ kind: 31924, pubkey: AUTHOR, identifier: 'a' }, { urls: [], query }), { title: '仕事' });
  assert.deepEqual(asked, [{ kinds: [31924], authors: [AUTHOR], '#d': ['a'] }]);
  assert.equal(await fetchCard({ kind: 31923, pubkey: AUTHOR, identifier: 'a' }, { urls: [], query }), null);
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
  const found = await fetchCard({ pubkey: AUTHOR, identifier: 'a' }, { urls: ['wss://relay.example'], query });
  assert.equal(found.title, '新しい');
  assert.deepEqual(asked.filters, [{ kinds: [30023], authors: [AUTHOR], '#d': ['a'] }]);
});

test('読みに行くリレー：naddr の場所は wss を3つまで', () => {
  const relays = ['wss://a.example', 'ws://plain.example', 'wss://b.example', 'wss://c.example', 'wss://d.example'];
  const urls = articleUrls({ relays }, { read: ['wss://mine.example'] }, { write: ['wss://author.example'] });
  assert.deepEqual(urls, ['wss://a.example/', 'wss://b.example/', 'wss://c.example/', 'wss://mine.example/', 'wss://yabu.me/', 'wss://author.example/']);
});

test('カードのリンク：ホーム画面のアプリからは Safari に渡す', () => {
  assert.deepEqual(invitationLink('naddr1abc', true), { href: 'x-safari-https://invitation.atwig.xyz/#/i/naddr1abc', rel: 'noopener noreferrer' });
  assert.deepEqual(icsLink('naddr1abc', false), { href: 'https://calendar.atwig.xyz/ics/naddr1abc.ics', target: '_blank', rel: 'noopener noreferrer' });
  assert.deepEqual(articleLink('naddr1abc', false, 'https://post.example'), { href: 'https://post.example/a/naddr1abc', target: '_blank', rel: 'noopener noreferrer' });
  assert.deepEqual(articleLink('naddr1abc', true, 'https://post.example'), { href: 'x-safari-https://post.example/a/naddr1abc', rel: 'noopener noreferrer' });
});
