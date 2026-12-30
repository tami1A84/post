// 端末に残す写真（共通部品 pictures）：取り直すのは1週間に1回だけ。
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PICTURES, PICTURE_OLD_MS, PICTURES, dropPicture, forgetPictures, keepPicture } from '../../app/pictures.js';

const A = 'https://img.example/a.png';
const stores = new Map();
const real = { setTimeout: globalThis.setTimeout, now: Date.now, caches: globalThis.caches, fetch: globalThis.fetch };
let asked = [];
let now = 0;

const full = (key) => new URL(key, 'https://app.example').href;
const open = async (name) => {
  if (!stores.has(name)) stores.set(name, new Map());
  const m = stores.get(name);
  return {
    match: async (key) => m.get(full(key)),
    put: async (key, value) => {
      m.delete(full(key));
      m.set(full(key), value);
    },
    delete: async (key) => m.delete(full(typeof key === 'string' ? key : key.url)),
    keys: async () => [...m.keys()].map((url) => ({ url })),
  };
};
const held = () => [...(stores.get(PICTURES)?.keys() ?? [])].filter((url) => url.startsWith('https://img.example/'));
/** 一覧を書き終えてから、開き直す（この起動の覚えを捨てる。キャッシュは残る） */
const reopen = async () => {
  await new Promise((r) => setTimeout(r, 20));
  const saved = stores.get(PICTURES);
  await forgetPictures();
  if (saved) stores.set(PICTURES, saved);
};

beforeEach(async () => {
  now = Date.UTC(2026, 11, 31);
  globalThis.caches = { open, delete: async (name) => stores.delete(name) };
  globalThis.fetch = async (url) => {
    asked.push(url);
    return { type: 'opaque', ok: false, text: async () => '' };
  };
  globalThis.setTimeout = (f, ms) => real.setTimeout(f, ms === 500 ? 1 : ms);
  Date.now = () => now;
  await forgetPictures();
  asked = [];
});
afterEach(() => {
  Date.now = real.now;
  Object.assign(globalThis, { setTimeout: real.setTimeout, caches: real.caches, fetch: real.fetch });
});

test('1週間のあいだは、開き直しても取りに行かない。1週間たったら1回だけ取る', async () => {
  await keepPicture(A);
  assert.deepEqual(asked, [A]);
  await reopen();
  now += PICTURE_OLD_MS - 1;
  await keepPicture(A);
  assert.equal(asked.length, 1);
  await reopen();
  now += 1;
  await keepPicture(A);
  await keepPicture(A);
  assert.equal(asked.length, 2);
  await reopen();
  await keepPicture(A);
  assert.equal(asked.length, 2);
});

test('前の版で保存した写真（時刻がない）は、1回だけ取り直す', async () => {
  await (await open(PICTURES)).put(A, { text: async () => '' });
  await keepPicture(A);
  await reopen();
  await keepPicture(A);
  assert.equal(asked.length, 1);
});

test('壊れていて消した写真は、次に表示できたときに取る', async () => {
  await keepPicture(A);
  await dropPicture(A);
  assert.deepEqual(held(), []);
  await keepPicture(A);
  assert.equal(asked.length, 2);
  assert.deepEqual(held(), [A]);
});

test('時計が戻っていたら、取り直す', async () => {
  await keepPicture(A);
  await reopen();
  now -= 1000;
  await keepPicture(A);
  assert.equal(asked.length, 2);
});

test('上限を超えたら古い写真から消し、時刻の一覧は残す', async () => {
  for (let i = 0; i < MAX_PICTURES + 2; i++) await keepPicture(`https://img.example/${i}.png`);
  assert.equal(held().length, MAX_PICTURES);
  assert.equal(held().includes('https://img.example/0.png'), false);
  await reopen();
  asked = [];
  await keepPicture('https://img.example/5.png');
  assert.deepEqual(asked, []);
});

test('サインアウトで、写真も時刻も消える。サインアウトの前に始めた保存は、入れない', async () => {
  const going = keepPicture(A);
  await forgetPictures();
  await going;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(held(), []);
  await keepPicture(A);
  await new Promise((r) => setTimeout(r, 20));
  await forgetPictures();
  assert.equal(stores.has(PICTURES), false);
});

test('使えない URL は、何もしない', async () => {
  for (const url of ['', 'http://img.example/a.png', 'https://']) {
    await keepPicture(url);
    await dropPicture(url);
  }
  assert.deepEqual(asked, []);
});
