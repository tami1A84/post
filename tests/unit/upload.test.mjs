import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCEPT,
  DEFAULT_SERVERS,
  MAX_SERVERS,
  SERVER_LIST_KIND,
  UPLOAD_AUTH_KIND,
  UploadError,
  authTemplate,
  authorizationOf,
  defaultServersFor,
  fetchServerList,
  latestServerList,
  serversOf,
  sha256Hex,
  uploadErrorText,
  uploadImage,
  uploadUrlOf,
  videoUrlOf,
  urlOfDescriptor,
  withPhoto,
} from '../../app/upload.js';
import { keyFromSeed, signed } from '../support/signing.mjs';

const NOW = 1_800_000_000;
const PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9]);
const PHOTO_SHA = createHash('sha256').update(PHOTO_BYTES).digest('hex');
const ALICE = keyFromSeed(0x21);
const MALLORY = keyFromSeed(0x22);
const A = 'https://blossom-a.example.test';
const B = 'https://blossom-b.example.test';
const C = 'https://blossom-c.example.test';

const serverList = (sk, servers, created_at = NOW) =>
  signed(sk, { kind: SERVER_LIST_KIND, created_at, tags: servers.map((url) => ['server', url]) });
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const original = () => new File([new Uint8Array([1, 2, 3])], 'IMG_0001.JPG', { type: 'image/jpeg' });
const stripAs = (type = 'image/jpeg', bytes = PHOTO_BYTES) => async () => ({ blob: new Blob([bytes], { type }), type });
const decodeAuth = (header) => JSON.parse(Buffer.from(header.slice('Nostr '.length), 'base64').toString('utf8'));

// 署名の代わり（一覧の取得や、送る前の確かめには使わない）。テンプレートに偽の id と署名をつける
const signFake = async (template) => ({ id: 'e'.repeat(64), pubkey: 'p'.repeat(64), sig: 's'.repeat(128), ...template });

// 通信の代わり。応答は、呼ばれたときに作る（Response の本文は一度しか読めないため）
function fetchQueue(responses) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`想定しない通信: ${url}`);
    return next();
  };
  return { fetchFn, calls };
}

// 受け付けた、というサーバーの返事（blob descriptor。sha256 は送った写真のもの）
const accepted = (url = `${A}/${PHOTO_SHA}.jpg`) => async () =>
  json(200, { url, sha256: PHOTO_SHA, size: PHOTO_BYTES.length, type: 'image/jpeg', uploaded: NOW });

// 一覧を返す問い合わせの代わり（REQ を記録する）
function queryWith(events) {
  const calls = [];
  const query = async (relays, filters) => {
    calls.push({ relays, filters });
    return { events, reached: 1 };
  };
  return { query, calls };
}

const deps = (overrides = {}) => ({
  pubkey: ALICE.pubkey,
  relays: ['wss://relay.example.test/'],
  strip: stripAs(),
  sign: signFake,
  now: () => NOW,
  query: queryWith([serverList(ALICE.sk, [A])]).query,
  ...overrides,
});

test('送り先は kind:10063 の server タグを、並びのとおりに使う。https だけ、末尾のスラッシュは外し、同じものは一つにする', () => {
  const event = signed(ALICE.sk, {
    kind: SERVER_LIST_KIND,
    tags: [
      ['server', 'https://one.example.test/'],
      ['server', 'http://plain.example.test'],
      ['server', 'wss://relay.example.test'],
      ['server', 'https://user:pw@auth.example.test'],
      ['server', 'https://two.example.test'],
      ['server', 'https://one.example.test'],
      ['d', 'x'],
    ],
  });
  assert.deepEqual(serversOf(event), ['https://one.example.test', 'https://two.example.test']);
});

test('一覧は、作者と種類が合い、署名の正しい最新のものを使う。ほかの人の一覧や、偽の署名は使わない', () => {
  const old = serverList(ALICE.sk, [A], NOW - 100);
  const newest = serverList(ALICE.sk, [B], NOW);
  const forged = { ...serverList(ALICE.sk, [C], NOW + 100), sig: 'f'.repeat(128) };
  const others = serverList(MALLORY.sk, [C], NOW + 200);
  const notList = signed(ALICE.sk, { kind: 1, created_at: NOW + 300, tags: [['server', C]] });
  assert.deepEqual(latestServerList([old, forged, others, notList, newest], ALICE.pubkey), [B]);
  assert.deepEqual(latestServerList([forged, others], ALICE.pubkey), []);
  assert.deepEqual(latestServerList([], ALICE.pubkey), []);
  assert.deepEqual(latestServerList([newest], 'not-a-pubkey'), []);
});

test('一覧は、ご自身の kind:10063 を、ご自身のリレーに頼んで取る', async () => {
  const { query, calls } = queryWith([serverList(ALICE.sk, [A, B])]);
  const servers = await fetchServerList(ALICE.pubkey, { relays: ['wss://relay.example.test/'], query });
  assert.deepEqual(servers, [A, B]);
  assert.deepEqual(calls, [{ relays: ['wss://relay.example.test/'], filters: [{ kinds: [10063], authors: [ALICE.pubkey] }] }]);
  assert.deepEqual(await fetchServerList(undefined, { query }), []);
  assert.equal(calls.length, 1, '作者がわからなければ、リレーには頼まない');
});

test('認証のイベントは BUD-02 の形（kind 24242。t は upload、x は写真の SHA-256、expiration は有効な期限。本文は説明）', () => {
  assert.deepEqual(authTemplate({ sha256: 'ab'.repeat(32), now: NOW }), {
    kind: UPLOAD_AUTH_KIND,
    created_at: NOW,
    tags: [
      ['t', 'upload'],
      ['x', 'ab'.repeat(32)],
      ['expiration', String(NOW + 300)],
    ],
    content: 'Upload photo',
  });
});

test('Authorization は "Nostr " と、署名したイベントの base64', () => {
  const signedEvent = { id: 'a', kind: 24242 };
  const header = authorizationOf(signedEvent);
  assert.match(header, /^Nostr /);
  assert.deepEqual(decodeAuth(header), signedEvent);
});

test('Authorization は、base64 でも base64url でも同じ文字', () => {
  for (const content of ['Upload photo', '写真を送る', 'a>b?c~d', 'x', 'xy']) {
    const header = authorizationOf({ content });
    assert.match(header, /^Nostr [A-Za-z0-9]+$/);
    assert.deepEqual(decodeAuth(header), { content });
  }
});

test('写真の URL は、送った写真の SHA-256 と合う返事からだけ使い、https だけ通す', () => {
  assert.equal(urlOfDescriptor({ url: `${A}/x.jpg`, sha256: 'aa' }, 'aa'), `${A}/x.jpg`);
  assert.equal(urlOfDescriptor({ url: `${A}/x.jpg`, sha256: 'bb' }, 'aa'), null);
  assert.equal(urlOfDescriptor({ url: `${A}/x.jpg` }, 'aa'), null);
  assert.equal(urlOfDescriptor({ url: 'http://plain.example.test/x.jpg', sha256: 'aa' }, 'aa'), null);
  assert.equal(urlOfDescriptor(null, 'aa'), null);
});

test('PUT の送り先は、サーバーの URL に /upload を付けたもの', () => {
  assert.equal(uploadUrlOf(A), `${A}/upload`);
});

test('写真の URL は本文の末尾に一行で入る（本文が空なら、URL だけ）', () => {
  assert.equal(withPhoto('こんにちは\n\n', 'https://x.example.test/a.jpg'), 'こんにちは\nhttps://x.example.test/a.jpg');
  assert.equal(withPhoto('  ', 'https://x.example.test/a.jpg'), 'https://x.example.test/a.jpg');
});

test('送れなかった理由は、わかる文にする（知らない理由は、既定の文）。送り先がないときは、一覧のことを伝える', () => {
  assert.match(uploadErrorText(new UploadError('payment')), /支払い/);
  assert.equal(uploadErrorText(new UploadError('nonsense')), uploadErrorText(new UploadError('failed')));
  assert.equal(uploadErrorText(undefined), uploadErrorText(new UploadError('failed')));
});

test('写真は描き直され、先頭の送り先へ PUT され、受け付けた URL が返る。認証は写真の SHA-256（x）を指す', async () => {
  const { fetchFn, calls } = fetchQueue([accepted()]);
  const url = await uploadImage(original(), deps({ fetchFn }));

  assert.equal(url, `${A}/${PHOTO_SHA}.jpg`);
  assert.equal(calls.length, 1);
  const [{ url: target, init }] = calls;
  assert.equal(target, `${A}/upload`);
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers['Content-Type'], 'image/jpeg');
  assert.equal(init.referrerPolicy, 'no-referrer');
  const event = decodeAuth(init.headers.Authorization);
  assert.equal(event.kind, UPLOAD_AUTH_KIND);
  assert.deepEqual(event.tags.find((tag) => tag[0] === 'x'), ['x', PHOTO_SHA]);
  assert.deepEqual(event.tags.find((tag) => tag[0] === 't'), ['t', 'upload']);
  assert.equal(event.tags.some((tag) => tag[0] === 'u' || tag[0] === 'method' || tag[0] === 'payload'), false, 'NIP-98 のタグは使わない');
});

test('送り先の一覧がなければ、規定のサーバー（blossom.band）へ送る', async () => {
  const [first] = DEFAULT_SERVERS;
  const { fetchFn, calls } = fetchQueue([accepted(`${first}/${PHOTO_SHA}.jpg`)]);
  const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([]).query }));
  assert.equal(url, `${first}/${PHOTO_SHA}.jpg`);
  assert.deepEqual(calls.map((call) => call.url), ['https://blossom.band/upload']);
});

test('規定のサーバーの先頭がつながらなくても、断っても、予備（blossom.primal.net）へ送る', async () => {
  const down = async () => {
    throw new TypeError('Failed to fetch');
  };
  for (const refuse of [down, () => json(401, {}), () => json(503, {})]) {
    const { fetchFn, calls } = fetchQueue([refuse, accepted(`https://blossom.primal.net/${PHOTO_SHA}.jpg`)]);
    const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([]).query }));
    assert.equal(url, `https://blossom.primal.net/${PHOTO_SHA}.jpg`);
    assert.deepEqual(calls.map((call) => call.url), ['https://blossom.band/upload', 'https://blossom.primal.net/upload']);
  }
});

test('blossom.band へ送るのは 20 MiB まで。大きい動画は、はじめから予備へ', () => {
  const limit = 20 * 1024 * 1024;
  assert.deepEqual(defaultServersFor(limit), ['https://blossom.band', 'https://blossom.primal.net']);
  assert.deepEqual(defaultServersFor(limit + 1), ['https://blossom.primal.net']);
});

test('先頭の送り先が受け付けなければ、次の送り先へ送る。受け付けられたら、そこで止まる', async () => {
  const { fetchFn, calls } = fetchQueue([() => json(402, {}), accepted(`${B}/${PHOTO_SHA}.jpg`), () => json(500, {})]);
  const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A, B, C])]).query }));
  assert.equal(url, `${B}/${PHOTO_SHA}.jpg`);
  assert.deepEqual(calls.map((call) => call.url), [`${A}/upload`, `${B}/upload`]);
});

test('どの送り先も受け付けなければ、最後に試した理由を返す。試すのは一覧の先頭から MAX_SERVERS まで', async () => {
  const servers = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `https://${name}.example.test`);
  const responses = [() => json(402, {}), () => json(402, {}), () => json(402, {}), () => json(402, {}), () => json(413, {})];
  const { fetchFn, calls } = fetchQueue(responses);
  await assert.rejects(
    uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, servers)]).query })),
    (error) => error.code === 'size',
  );
  assert.equal(calls.length, MAX_SERVERS);
  assert.deepEqual(calls.map((call) => call.url), servers.slice(0, MAX_SERVERS).map((server) => `${server}/upload`));
});

test('返事の SHA-256 が送った写真と合わなければ、受け付けられなかったことにして次へ', async () => {
  const { fetchFn, calls } = fetchQueue([
    () => json(200, { url: `${A}/wrong.jpg`, sha256: 'not-the-hash' }),
    accepted(`${B}/${PHOTO_SHA}.jpg`),
  ]);
  const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A, B])]).query }));
  assert.equal(url, `${B}/${PHOTO_SHA}.jpg`);
  assert.equal(calls.length, 2);
});

test('写真を描き直して置くサーバーは、nip94 の ox が送った写真と合えば受け付ける', async () => {
  const { fetchFn, calls } = fetchQueue([
    () => json(200, { url: `${A}/converted.webp`, sha256: 'c'.repeat(64), nip94: [['url', `${A}/converted.webp`], ['ox', PHOTO_SHA], ['x', 'c'.repeat(64)]] }),
  ]);
  const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A])]).query }));
  assert.equal(url, `${A}/converted.webp`);
  assert.equal(calls.length, 1);
});

test('ox も合わなければ mismatch にする', async () => {
  const { fetchFn } = fetchQueue([
    () => json(200, { url: `${A}/converted.webp`, sha256: 'c'.repeat(64), nip94: [['ox', 'd'.repeat(64)]] }),
  ]);
  await assert.rejects(
    uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A])]).query })),
    (error) => error.code === 'mismatch',
  );
});

test('理由の決まっていない失敗は、サーバーの X-Reason を文字として添える', async () => {
  const { fetchFn } = fetchQueue([
    () => new Response('bad', { status: 400, headers: { 'X-Reason': 'Unsupported\tfile   type' } }),
  ]);
  const error = await uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A])]).query })).catch((e) => e);
  assert.equal(error.code, 'failed');
  assert.equal(error.reason, 'Unsupported file type');
  assert.match(uploadErrorText(error), /サーバーの返事：Unsupported file type/);
});

test('つながらない送り先は network として、次へ進む', async () => {
  const { fetchFn } = fetchQueue([
    async () => {
      throw new Error('offline');
    },
    accepted(`${B}/${PHOTO_SHA}.jpg`),
  ]);
  const url = await uploadImage(original(), deps({ fetchFn, query: queryWith([serverList(ALICE.sk, [A, B])]).query }));
  assert.equal(url, `${B}/${PHOTO_SHA}.jpg`);
});

test('署名できなかったときは、送らず auth にする', async () => {
  const { fetchFn, calls } = fetchQueue([]);
  await assert.rejects(
    uploadImage(original(), deps({ fetchFn, sign: async () => {
      throw new Error('cancelled');
    } })),
    (error) => error.code === 'auth',
  );
  assert.equal(calls.length, 0);
});

test('写真が読めなければ、送り先も見ずに read にする', async () => {
  const { fetchFn, calls } = fetchQueue([]);
  await assert.rejects(
    uploadImage(original(), deps({ fetchFn, strip: async () => {
      throw new UploadError('read');
    } })),
    (error) => error.code === 'read',
  );
  assert.equal(calls.length, 0);
});

test('PNG は PNG のまま送られる（Content-Type は image/png）', async () => {
  const { fetchFn, calls } = fetchQueue([accepted(`${A}/${PHOTO_SHA}.png`)]);
  await uploadImage(original(), deps({ fetchFn, strip: stripAs('image/png') }));
  assert.equal(calls[0].init.headers['Content-Type'], 'image/png');
});

// ---- 動画 ----

const movie = () => new File([new Uint8Array([1, 2, 3])], 'IMG_0002.MOV', { type: 'video/quicktime' });

test('写真も動画も選べる', () => {
  for (const type of ['image/jpeg', 'video/mp4', 'video/quicktime']) assert.ok(ACCEPT.split(',').includes(type), type);
});

test('動画は、動画の種類のまま PUT され、認証は長めの期限になる', async () => {
  const { fetchFn, calls } = fetchQueue([accepted(`${A}/${PHOTO_SHA}.mp4`)]);
  const url = await uploadImage(movie(), deps({ fetchFn, strip: stripAs('video/mp4') }));
  assert.equal(url, `${A}/${PHOTO_SHA}.mp4`);
  assert.equal(calls[0].init.headers['Content-Type'], 'video/mp4');
  const event = decodeAuth(calls[0].init.headers.Authorization);
  assert.equal(event.content, 'Upload video');
  assert.deepEqual(event.tags.find((tag) => tag[0] === 'expiration'), ['expiration', String(NOW + 3600)]);
});

test('動画の URL は、読む画面が動画と見分けられる終わりにする。ハッシュの URL でなければ、そのまま使う', () => {
  const sha = 'ab'.repeat(32);
  assert.equal(videoUrlOf(`${A}/${sha}.mov`, 'video/quicktime'), `${A}/${sha}.mov`);
  assert.equal(videoUrlOf(`${A}/${sha}`, 'video/quicktime'), `${A}/${sha}.mov`);
  assert.equal(videoUrlOf(`${A}/${sha}.bin`, 'video/mp4'), `${A}/${sha}.mp4`);
  assert.equal(videoUrlOf(`${A}/files/1`, 'video/mp4'), `${A}/files/1`);
});

test('動画でないファイルや、情報を消せない動画は、送り先も見ずに止める', async () => {
  const { fetchFn, calls } = fetchQueue([]);
  const error = await uploadImage(movie(), deps({ fetchFn, strip: undefined })).catch((e) => e);
  assert.equal(error.code, 'read');
  assert.match(uploadErrorText(error), /この動画は読めませんでした/);
  assert.equal(calls.length, 0);
});

test('動画の失敗の文言は「動画」と書き、サーバーの理由はそのまま添える', async () => {
  const fail = async (response) => {
    const { fetchFn } = fetchQueue([() => response]);
    return uploadErrorText(await uploadImage(movie(), deps({ fetchFn, strip: stripAs('video/mp4') })).catch((e) => e));
  };
  assert.match(await fail(new Response('', { status: 413 })), /動画が大きすぎます/);
  assert.match(await fail(new Response('', { status: 415 })), /この形式の動画を受け付けていません/);
  assert.match(await fail(new Response('', { status: 500, headers: { 'X-Reason': 'photo only' } })), /^動画を送れませんでした（サーバーの返事：photo only）/);
});

test('大きいファイルのハッシュは、少しずつ読んでも、まとめて取ったものと同じ', async () => {
  const bytes = new Uint8Array(9 * 1024 * 1024 + 5).map((_, index) => index % 251);
  assert.equal(await sha256Hex(new Blob([bytes])), createHash('sha256').update(bytes).digest('hex'));
});
