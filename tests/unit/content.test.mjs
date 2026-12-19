import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasImage, isImageUrl, segmentsOf } from '../../app/content.js';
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
