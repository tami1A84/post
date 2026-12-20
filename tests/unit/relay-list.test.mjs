// 読みと書き込みに使うリレーの決め方（relay-list.js）。インデクサーは、読みにも書き込みにも使わない（オーナーの決定、2026-12-19）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INDEXER_RELAY, readUrlsOf, writeUrlsOf } from '../../app/relay-list.js';

test('読みには、ご自身の読み込み用リレーと yabu.me を使う。インデクサーは使わない', () => {
  const urls = readUrlsOf({ read: ['wss://relay.example.test', INDEXER_RELAY], write: ['wss://write.example.test'] });
  assert.deepEqual(urls, ['wss://relay.example.test/', 'wss://yabu.me/']);
});

test('書き込みには、ご自身の書き込み用リレーと yabu.me を使う。インデクサーには送らない', () => {
  const urls = writeUrlsOf({ read: ['wss://read.example.test'], write: ['wss://write.example.test', INDEXER_RELAY] });
  assert.deepEqual(urls, ['wss://write.example.test/', 'wss://yabu.me/']);
});

test('関係リストがないときは、読みも書きも yabu.me だけ', () => {
  assert.deepEqual(readUrlsOf(undefined), ['wss://yabu.me/']);
  assert.deepEqual(writeUrlsOf({ read: [], write: [] }), ['wss://yabu.me/']);
});
