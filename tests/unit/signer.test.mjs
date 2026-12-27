// 隠した入り口（signer.js）：NIP-07 の拡張機能と、Nostr Login（NIP-46 の署名アプリ）。リレーと署名アプリは、ここで真似る。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationKey, nip44DecryptWithKey, nip44EncryptWithKey } from '../../app/nip44.js';
import { isValidEvent } from '../../app/events.js';
import { publicKeyOf, signWithSecret } from '../../app/local-sign.js';

const ME = '0'.repeat(62) + '11';
const REMOTE = '0'.repeat(62) + '13';
const OTHER = '0'.repeat(62) + '17';
const ME_PUB = publicKeyOf(ME);
const REMOTE_PUB = publicKeyOf(REMOTE);
const NONCE = new Uint8Array(32).fill(7);
const DRAFT = { kind: 1, created_at: 1700000000, tags: [['t', 'twig']], content: 'こんにちは' };

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
globalThis.location = { origin: 'https://post.atwig.xyz' };

const signer = await import('../../app/signer.js');
const { Keys, SignerError, TEXT, askApp, forgetOther, otherPubkey, parseAddress, signInWithApp, signInWithExtension, tellIfRefused, watchSigner } = signer;
const keys = new Keys({}, { name: 'ためし', kinds: [1, 7] });
const reason = (code) => (error) => error instanceof SignerError && error.message === TEXT[code];

// 署名アプリのいるリレー。answer(method, params) が返事を決める
function appSocket(answer, { log = [], impostor = false, down = false } = {}) {
  return class {
    constructor(url) {
      this.url = url;
      this.sub = null;
      setTimeout(() => (down ? this.onerror?.() : this.onopen?.()), 0);
    }
    send(text) {
      const [type, a, filter] = JSON.parse(text);
      if (type === 'REQ') {
        this.sub = a;
        this.filter = filter;
        return;
      }
      assert.equal(type, 'EVENT');
      assert.ok(isValidEvent(a));
      assert.deepEqual(this.filter['#p'], [a.pubkey]);
      const key = conversationKey(REMOTE, a.pubkey);
      const { id, method, params } = JSON.parse(nip44DecryptWithKey(key, a.content));
      log.push({ url: this.url, method, params, client: a.pubkey });
      const reply = (body, secret = REMOTE) => {
        const content = nip44EncryptWithKey(key, JSON.stringify({ id, ...body }), NONCE);
        const event = signWithSecret({ kind: 24133, created_at: 1700000001, tags: [['p', a.pubkey]], content }, secret);
        this.onmessage?.({ data: JSON.stringify(['EVENT', this.sub, event]) });
      };
      setTimeout(async () => {
        if (impostor) reply({ result: 'にせもの' }, OTHER);
        for (const body of [await answer(method, params)].flat()) if (body) reply(body);
      }, 0);
    }
    close() {}
  };
}

const goodApp = (method, params) => {
  if (method === 'connect') return { result: 'ack' };
  if (method === 'get_public_key') return { result: ME_PUB };
  if (method === 'sign_event') return { result: JSON.stringify(signWithSecret(JSON.parse(params[0]), ME)) };
  if (method === 'nip44_encrypt') return { result: `sealed:${params[1]}` };
  if (method === 'nip44_decrypt') return { result: params[1].replace('sealed:', '') };
  return { error: 'no permission' };
};

const goodExtension = () => ({
  getPublicKey: async () => ME_PUB,
  signEvent: async (draft) => {
    draft.pubkey = ME_PUB; // 渡したものを書き換える拡張機能がある
    return signWithSecret({ kind: draft.kind, created_at: draft.created_at, tags: draft.tags, content: draft.content }, ME);
  },
  nip44: { encrypt: async (_, text) => `ext:${text}`, decrypt: async (_, text) => text.replace('ext:', '') },
});

beforeEach(() => {
  forgetOther();
  store.clear();
  delete globalThis.nostr;
});

test('拡張機能：公開鍵だけを端末に残し、署名と暗号化を頼む', async () => {
  globalThis.nostr = goodExtension();
  assert.deepEqual(await signInWithExtension(), { pubkey: ME_PUB });
  assert.equal(otherPubkey(), ME_PUB);
  assert.deepEqual(JSON.parse(store.get('atwig:signer')), { type: 'nip07', pubkey: ME_PUB });
  assert.equal(keys.getCurrentKeyInfo(), null);
  const draft = structuredClone(DRAFT);
  const signed = await keys.signEvent(draft);
  assert.ok(isValidEvent(signed));
  assert.deepEqual(draft, DRAFT);
  assert.equal(await keys.nip44Decrypt(ME_PUB, await keys.nip44Encrypt(ME_PUB, 'x')), 'x');
});

test('拡張機能：ない・断られた・アカウントが違う・暗号化を扱えないときは、理由を伝える', async () => {
  await assert.rejects(signInWithExtension(), reason('noExtension'));
  globalThis.nostr = goodExtension();
  await signInWithExtension();
  globalThis.nostr = { ...goodExtension(), nip44: undefined, signEvent: () => Promise.reject(new Error('User rejected')) };
  await assert.rejects(keys.signEvent(DRAFT), reason('signExtension'));
  await assert.rejects(keys.nip44Encrypt(ME_PUB, 'x'), reason('noCipher'));
  globalThis.nostr = { ...goodExtension(), signEvent: async (draft) => signWithSecret(draft, OTHER) };
  await assert.rejects(keys.signEvent(DRAFT), reason('otherAccount'));
});

test('拡張機能：続けて頼んでも、確認は1つずつ', async () => {
  let open = 0;
  let most = 0;
  globalThis.nostr = {
    ...goodExtension(),
    signEvent: async (draft) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      return signWithSecret(draft, ME);
    },
  };
  await signInWithExtension();
  await Promise.all([keys.signEvent(DRAFT), keys.signEvent({ ...DRAFT, content: '2' }), keys.signEvent({ ...DRAFT, content: '3' })]);
  assert.equal(most, 1);
});

test('Nostr Login：接続先につなぎ、署名と暗号化を頼む。合い言葉は端末に残さない', async () => {
  const log = [];
  globalThis.WebSocket = appSocket(goodApp, { log });
  assert.deepEqual(await signInWithApp(` bunker://${REMOTE_PUB}?relay=wss%3A%2F%2Frelay.example.com&secret=himitsu `), { pubkey: ME_PUB });
  assert.equal(log[0].method, 'connect');
  assert.deepEqual(log[0].params.slice(0, 3), [REMOTE_PUB, 'himitsu', 'sign_event:1,sign_event:7,nip44_encrypt,nip44_decrypt,nip04_decrypt']);
  assert.deepEqual(JSON.parse(log[0].params[3]), { name: 'ためし', url: 'https://post.atwig.xyz' });
  assert.ok(!store.get('atwig:signer').includes('himitsu'));
  assert.ok(isValidEvent(await keys.signEvent(DRAFT)));
  assert.equal(await keys.nip44Decrypt(ME_PUB, await keys.nip44Encrypt(ME_PUB, 'x')), 'x');
  assert.equal(new Set(log.map((entry) => entry.client)).size, 1);
  globalThis.WebSocket = appSocket(() => ({ error: 'denied' }));
  await assert.rejects(keys.signEvent(DRAFT), reason('signApp'));
  await assert.rejects(keys.nip44Decrypt(ME_PUB, 'x'), reason('notOpened'));
  keys.clearCurrentKeyInfo();
  assert.equal(otherPubkey(), null);
  assert.equal(store.has('atwig:signer'), false);
});

test('Nostr Login：返事がない・つながらないときは silent。ほかの人の返事は使わない', async () => {
  const to = { client: OTHER, remote: REMOTE_PUB, relays: ['wss://relay.example.com/'] };
  await assert.rejects(askApp(to, 'ping', [], { waitMs: 20, WebSocketImpl: appSocket(() => null) }), reason('silent'));
  await assert.rejects(askApp(to, 'ping', [], { WebSocketImpl: appSocket(() => null, { down: true }) }), reason('silent'));
  assert.equal(await askApp(to, 'ping', [], { WebSocketImpl: appSocket(() => ({ result: 'pong' }), { impostor: true }) }), 'pong');
});

test('Nostr Login：確認のページは https だけを開き、そのあとの返事を待つ', async () => {
  const pages = [];
  watchSigner({ tell: () => {}, openPage: (url) => pages.push(url) });
  const to = { client: OTHER, remote: REMOTE_PUB, relays: ['wss://relay.example.com/'] };
  const answer = () => [{ result: 'auth_url', error: 'javascript:alert(1)' }, { result: 'auth_url', error: 'https://signer.example.com/ok' }, { result: 'pong' }];
  assert.equal(await askApp(to, 'ping', [], { WebSocketImpl: appSocket(answer) }), 'pong');
  assert.deepEqual(pages, ['https://signer.example.com/ok']);
});

test('接続先：bunker と name@domain を読み、ほかは断る', async () => {
  const none = () => assert.fail('問い合わせない');
  assert.equal(await parseAddress('nsec1abc', none), null);
  assert.equal(await parseAddress(`bunker://${REMOTE_PUB}`, none), null);
  assert.equal(await parseAddress(`bunker://${REMOTE_PUB}?relay=http%3A%2F%2Fa.example.com`, none), null);
  const json = { names: { aki: ME_PUB }, nip46: { [ME_PUB]: ['wss://relay.example.com'] } };
  const found = await parseAddress('aki@example.com', async (url) => {
    assert.equal(url, 'https://example.com/.well-known/nostr.json?name=aki');
    return { json: async () => json };
  });
  assert.deepEqual(found, { pubkey: ME_PUB, relays: ['wss://relay.example.com/'], secret: '' });
  assert.equal(await parseAddress('ken@example.com', async () => ({ json: async () => json })), null);
  await assert.rejects(signInWithApp('nsec1abc'), reason('badAddress'));
});

test('押していないときに開けなかった理由は、1文で伝えて、失敗のまま返す', async () => {
  const told = [];
  watchSigner({ tell: (text) => told.push(text), openPage: () => {} });
  await assert.rejects(tellIfRefused(Promise.reject(new SignerError('notOpened'))));
  await assert.rejects(tellIfRefused(Promise.reject(new DOMException('', 'NotAllowedError'))));
  assert.deepEqual(told, [TEXT.notOpened]);
});

test('パスキーの鍵に替えたら、隠した入り口のほうは忘れる', async () => {
  globalThis.nostr = goodExtension();
  await signInWithExtension();
  const info = { credentialId: 'aa', pubkey: publicKeyOf(OTHER), salt: 'bb' };
  keys.setCurrentKeyInfo(info);
  assert.equal(otherPubkey(), null);
  assert.equal(keys.getCurrentKeyInfo()?.pubkey, info.pubkey);
});
