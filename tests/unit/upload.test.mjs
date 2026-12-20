import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UPLOAD_URL,
  UploadError,
  authTemplate,
  authorizationOf,
  sha256Hex,
  uploadErrorText,
  uploadImage,
  urlOfResult,
  withPhoto,
} from '../../app/upload.js';

const FINAL = 'https://share.yabu.me/f/9d2c1e.jpg';
const PROCESSING = 'https://share.yabu.me/media/9d2c1e';
const NOW = 1_800_000_000;
const PHOTO_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9]);

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const original = () => new File([new Uint8Array([1, 2, 3])], 'IMG_0001.JPG', { type: 'image/jpeg' });

// 描き直しの代わり（ブラウザの外では描き直せないため）
const stripAs = (type = 'image/jpeg', bytes = PHOTO_BYTES) => async () => ({ blob: new Blob([bytes], { type }), type });

// 署名の代わり。テンプレートに、偽の id と署名をつける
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

const deps = (overrides = {}) => ({
  strip: stripAs(),
  sign: signFake,
  now: () => NOW,
  wait: async () => {},
  pollMs: 0,
  pollTries: 5,
  ...overrides,
});

test('SHA-256 は、標準の値と合う', async () => {
  assert.equal(await sha256Hex(new Blob(['abc'])), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('認証のイベントは NIP-98 の形（kind 27235。u・method・payload のタグ、本文は空）', () => {
  assert.deepEqual(authTemplate({ url: UPLOAD_URL, payload: 'ab12', now: NOW }), {
    kind: 27235,
    created_at: NOW,
    tags: [
      ['u', UPLOAD_URL],
      ['method', 'POST'],
      ['payload', 'ab12'],
    ],
    content: '',
  });
});

test('Authorization は "Nostr " と、署名したイベントの base64', () => {
  const signed = { id: 'x', kind: 27235, tags: [['u', UPLOAD_URL]] };
  const header = authorizationOf(signed);
  assert.ok(header.startsWith('Nostr '));
  assert.deepEqual(JSON.parse(Buffer.from(header.slice('Nostr '.length), 'base64').toString('utf8')), signed);
});

test('処理が済んだ写真の URL は、nip94_event の url タグから取り、https だけ使う', () => {
  assert.equal(urlOfResult({ nip94_event: { tags: [['m', 'image/jpeg'], ['url', FINAL]] } }), FINAL);
  assert.equal(urlOfResult({ nip94_event: { tags: [['url', 'http://share.yabu.me/x.jpg']] } }), null);
  assert.equal(urlOfResult({ nip94_event: { tags: [['url', 'not a url']] } }), null);
  assert.equal(urlOfResult({ nip94_event: { tags: [] } }), null);
  assert.equal(urlOfResult(null), null);
});

test('写真の URL は本文の末尾に一行で入る（本文が空なら、URL だけ）', () => {
  assert.equal(withPhoto('', FINAL), FINAL);
  assert.equal(withPhoto('   ', FINAL), FINAL);
  assert.equal(withPhoto('今日の写真  \n', FINAL), `今日の写真\n${FINAL}`);
});

test('送れなかった理由は、わかる文にする（知らない理由は、既定の文）', () => {
  assert.match(uploadErrorText(new UploadError('payment')), /支払い/);
  assert.match(uploadErrorText(new UploadError('read')), /読めませんでした/);
  assert.equal(uploadErrorText(new UploadError('nope')), uploadErrorText(new UploadError('failed')));
  assert.equal(uploadErrorText(undefined), uploadErrorText(new UploadError('failed')));
  const error = new UploadError('busy');
  assert.equal(error.code, 'busy');
  assert.ok(error instanceof Error);
});

test('送り先は share.yabu.me の media の API', () => {
  assert.equal(UPLOAD_URL, 'https://share.yabu.me/api/v2/media');
});

test('写真は描き直され、SHA-256 を署名して送られ、受け付けた URL が返る', async () => {
  const signed = [];
  const { fetchFn, calls } = fetchQueue([() => json(200, { nip94_event: { tags: [['url', FINAL]] } })]);
  const url = await uploadImage(original(), {
    ...deps(),
    sign: async (template) => {
      const event = await signFake(template);
      signed.push(event);
      return event;
    },
    fetchFn,
  });

  assert.equal(url, FINAL);
  const payload = await sha256Hex(new Blob([PHOTO_BYTES]));
  assert.deepEqual(signed[0].tags, [
    ['u', UPLOAD_URL],
    ['method', 'POST'],
    ['payload', payload],
  ]);
  assert.equal(calls.length, 1);
  const [{ url: sentTo, init }] = calls;
  assert.equal(sentTo, UPLOAD_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.headers.Authorization, authorizationOf(signed[0]));
  // 元の名前は送らず、描き直した写真だけを送る
  const file = init.body.get('file');
  assert.equal(file.name, 'photo.jpg');
  assert.equal(await sha256Hex(file), payload);
});

test('PNG は PNG のまま送り、名前は photo.png', async () => {
  const { fetchFn, calls } = fetchQueue([() => json(200, { nip94_event: { tags: [['url', FINAL]] } })]);
  await uploadImage(original(), { ...deps({ strip: stripAs('image/png') }), fetchFn });
  assert.equal(calls[0].init.body.get('file').name, 'photo.png');
  assert.equal(calls[0].init.body.get('file').type, 'image/png');
});

test('受け付けられたら、処理が済むまで待つ。途中の URL は使わず、200 の URL を返す', async () => {
  const early = 'https://share.yabu.me/early.jpg';
  const { fetchFn, calls } = fetchQueue([
    () => json(202, { status: 'processing', processing_url: PROCESSING, nip94_event: { tags: [['url', early]] } }),
    () => json(202, { status: 'processing', percentage: 40 }),
    () => json(202, { status: 'processing', percentage: 90 }),
    () => json(200, { status: 'success', nip94_event: { tags: [['url', FINAL]] } }),
  ]);
  let waits = 0;
  const url = await uploadImage(original(), {
    ...deps({ wait: async () => (waits += 1) }),
    fetchFn,
  });
  assert.equal(url, FINAL);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].url, PROCESSING);
  assert.equal(waits, 3);
});

test('処理が終わらなければ、待ち切って timeout にする', async () => {
  const { fetchFn, calls } = fetchQueue([
    () => json(202, { processing_url: PROCESSING }),
    () => json(202, { status: 'processing' }),
    () => json(202, { status: 'processing' }),
  ]);
  await assert.rejects(uploadImage(original(), { ...deps({ pollTries: 2 }), fetchFn }), { code: 'timeout' });
  assert.equal(calls.length, 3);
});

test('処理の途中で失敗の状態が返ったら、その理由にする', async () => {
  const { fetchFn } = fetchQueue([() => json(202, { processing_url: PROCESSING }), () => json(402, { message: 'pay' })]);
  await assert.rejects(uploadImage(original(), { ...deps(), fetchFn }), { code: 'payment' });
});

test('送るときの失敗は、状態ごとの理由にする', async () => {
  const cases = [
    [401, 'auth'],
    [402, 'payment'],
    [403, 'refused'],
    [409, 'mismatch'],
    [413, 'size'],
    [429, 'busy'],
    [500, 'failed'],
  ];
  for (const [status, code] of cases) {
    const { fetchFn } = fetchQueue([() => json(status, { message: 'no' })]);
    await assert.rejects(uploadImage(original(), { ...deps(), fetchFn }), { code }, `状態 ${status}`);
  }
});

test('署名できなかったときは、送らない（auth）', async () => {
  const { fetchFn, calls } = fetchQueue([]);
  await assert.rejects(
    uploadImage(original(), {
      ...deps({
        sign: async () => {
          throw new Error('cancelled');
        },
      }),
      fetchFn,
    }),
    { code: 'auth' },
  );
  assert.equal(calls.length, 0);
});

test('つながらなかったときは network。写真が読めないときは、送らずに read', async () => {
  const offline = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(uploadImage(original(), { ...deps(), fetchFn: offline }), { code: 'network' });

  const { fetchFn, calls } = fetchQueue([]);
  await assert.rejects(
    uploadImage(original(), {
      ...deps({
        strip: async () => {
          throw new UploadError('read');
        },
      }),
      fetchFn,
    }),
    { code: 'read' },
  );
  assert.equal(calls.length, 0);
});

test('受け付けられても URL が無ければ failed。処理の場所が https でなければ、待たない', async () => {
  const { fetchFn } = fetchQueue([() => json(200, { status: 'success' })]);
  await assert.rejects(uploadImage(original(), { ...deps(), fetchFn }), { code: 'failed' });

  const insecure = fetchQueue([() => json(202, { processing_url: 'http://share.yabu.me/media/1' })]);
  await assert.rejects(uploadImage(original(), { ...deps(), fetchFn: insecure.fetchFn }), { code: 'failed' });
  assert.equal(insecure.calls.length, 1);
});

test('確認（GET）の認証は、payload を付けない', () => {
  assert.deepEqual(authTemplate({ url: PROCESSING, method: 'GET', now: NOW }), {
    kind: 27235,
    created_at: NOW,
    tags: [
      ['u', PROCESSING],
      ['method', 'GET'],
    ],
    content: '',
  });
});

test('処理が済むのを見るときも、送った人の署名（NIP-98 の GET）を付ける。サーバーは、署名のない確認を 401 にする', async () => {
  const signed = [];
  const { fetchFn, calls } = fetchQueue([
    () => json(202, { status: 'processing', processing_url: PROCESSING }),
    () => json(202, { status: 'processing', percentage: 50 }),
    () => json(200, { status: 'success', nip94_event: { tags: [['url', FINAL]] } }),
  ]);
  const url = await uploadImage(original(), {
    ...deps(),
    sign: async (template) => {
      const event = await signFake(template);
      signed.push(event);
      return event;
    },
    fetchFn,
  });
  assert.equal(url, FINAL);
  assert.equal(calls.length, 3);
  // 1つ目は送るときの署名。確認のたびに、GET の署名を付ける
  assert.equal(signed.length, 3);
  assert.deepEqual(signed[1].tags, [
    ['u', PROCESSING],
    ['method', 'GET'],
  ]);
  assert.equal(calls[1].url, PROCESSING);
  assert.equal(calls[1].init.headers.Authorization, authorizationOf(signed[1]));
  assert.equal(calls[2].init.headers.Authorization, authorizationOf(signed[2]));
});

test('確認の署名ができなかったときは、署名なしで確認を送らず、auth にする', async () => {
  let signs = 0;
  const { fetchFn, calls } = fetchQueue([() => json(202, { status: 'processing', processing_url: PROCESSING })]);
  await assert.rejects(
    uploadImage(original(), {
      ...deps({
        sign: async (template) => {
          signs += 1;
          if (signs > 1) throw new Error('locked');
          return signFake(template);
        },
      }),
      fetchFn,
    }),
    { code: 'auth' },
  );
  assert.equal(calls.length, 1); // 送ったのは写真だけ。確認は送っていない
});
