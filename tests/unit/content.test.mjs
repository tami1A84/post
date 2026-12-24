import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasImage, isImageUrl, noteIdsOf, previewOf, rowSummaryOf, segmentsOf } from '../../app/content.js';
import { npubFromHex, noteFromHex } from '../../app/bech32.js';

const PUB = 'b'.repeat(64);
const NOTE = 'c'.repeat(64);

test('本文は、文字・リンク・メンション・タグに分ける（HTML にはしない）', () => {
  const text = `こんにちは <b>x</b> https://example.com/a。 #朝 nostr:${npubFromHex(PUB)}`;
  const segments = segmentsOf(text);
  const types = segments.map((segment) => segment.type);
  assert.ok(types.includes('url'));
  assert.ok(types.includes('mention'));
  assert.ok(types.includes('tag'));
  const url = segments.find((segment) => segment.type === 'url');
  assert.equal(url.href, 'https://example.com/a');
  assert.equal(segments.find((segment) => segment.type === 'mention').pubkey, PUB);
  assert.equal(segments.find((segment) => segment.type === 'tag').value, '#朝');
  // 山括弧は、そのまま文字として残る
  assert.equal(segments.filter((segment) => segment.type === 'text').map((segment) => segment.value).join('').includes('<b>x</b>'), true);
});

test('URL の末尾の句読点は、リンクに入れない', () => {
  const [, url] = segmentsOf('見て https://example.com/x、ね');
  assert.equal(url.type, 'url');
  assert.equal(url.href, 'https://example.com/x');
});

test('nostr:note の参照は、投稿の id として取り出す', () => {
  const segments = segmentsOf(`参照 nostr:${noteFromHex(NOTE)}`);
  const note = segments.find((segment) => segment.type === 'note');
  assert.equal(note.id, NOTE);
});

test('https 以外の URL は、リンクにしない（javascript: なども）', () => {
  const segments = segmentsOf('javascript:alert(1) http://plain.example');
  assert.equal(segments.some((segment) => segment.type === 'url' && segment.href.startsWith('javascript:')), false);
});

test('写真の URL を見つける', () => {
  assert.equal(isImageUrl('https://img.example/a.JPG?x=1'), true);
  assert.equal(isImageUrl('https://example.com/page'), false);
  assert.equal(hasImage('見て https://img.example/cat.png'), true);
  assert.equal(hasImage('文字だけ'), false);
});

test('空や不正な入力でも落ちない', () => {
  assert.deepEqual(segmentsOf(undefined), []);
  assert.deepEqual(segmentsOf(''), []);
});

test('本文の参照の投稿 id は、本文の順に、一度ずつ取り出す', () => {
  const OTHER = 'd'.repeat(64);
  const text = `nostr:${noteFromHex(NOTE)} と nostr:${noteFromHex(OTHER)} と nostr:${noteFromHex(NOTE)}`;
  assert.deepEqual(noteIdsOf(text), [NOTE, OTHER]);
  assert.deepEqual(noteIdsOf('参照なし'), []);
});

test('一覧や引用の頭では、写真の URL と、投稿の参照は文字にしない', () => {
  assert.equal(previewOf(`見て https://img.example/cat.png  ね nostr:${noteFromHex(NOTE)}`), '見て ね');
  assert.equal(previewOf('  空白の\n\n続き  '), '空白の 続き');
  assert.equal(previewOf('あいうえお', 3), 'あいう');
});

test('受信の行の頭では、写真・リンク・引用は文字にせず、印として数える', () => {
  assert.deepEqual(rowSummaryOf(`見て https://img.example/cat.png  ね nostr:${noteFromHex(NOTE)}`), { text: '見て ね', photo: true, link: false, article: false, event: false, ref: false, quote: true });
  assert.deepEqual(rowSummaryOf('読んで https://example.com/a?b=1 です'), { text: '読んで です', photo: false, link: true, article: false, event: false, ref: false, quote: false });
  assert.deepEqual(rowSummaryOf('写真だけ https://img.example/a.jpg https://img.example/b.png'), { text: '写真だけ', photo: true, link: false, article: false, event: false, ref: false, quote: false });
  assert.deepEqual(rowSummaryOf('  文字の\n\n続き  '), { text: '文字の 続き', photo: false, link: false, article: false, event: false, ref: false, quote: false });
  assert.deepEqual(rowSummaryOf(''), { text: '', photo: false, link: false, article: false, event: false, ref: false, quote: false });
  assert.equal(rowSummaryOf('あいうえお', 3).text, 'あいう');
});
