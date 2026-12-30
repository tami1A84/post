// Service Worker（sw.js）の、骨組みの出し方。にせのキャッシュと通信の上で、本物の sw.js を動かして確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const code = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');

const ORIGIN = 'https://app.example';
const full = (key) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).href;

class Reply {
  type = 'basic';
  constructor(body, status = 200) {
    this.body = body;
    this.status = status;
  }
  get ok() {
    return this.status < 300;
  }
  text() {
    return Promise.resolve(this.body);
  }
  clone() {
    return new Reply(this.body, this.status);
  }
}

/** 端末（キャッシュは、Service Worker を入れ替えても残る） */
function phone() {
  const stores = new Map();
  const site = new Map();
  const net = { wait: 0, down: false, asked: [] };
  const cacheOf = (name) => {
    if (!stores.has(name))
      stores.set(name, new Map());
    const m = stores.get(name);
    const cache = {
      match: async (key) => m.get(full(key))?.clone(),
      put: async (key, value) => void m.set(full(key), value),
      delete: async (key) => m.delete(full(key)),
      keys: async () => [...m.keys()].map((url) => ({ url })),
      addAll: async (list) => {
        for (const url of list)
          m.set(full(url), await fetching(url));
      },
    };
    return cache;
  };
  const caches = {
    open: async (name) => cacheOf(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (key) => {
      for (const name of stores.keys()) {
        const hit = await cacheOf(name).match(key);
        if (hit)
          return hit;
      }
      return undefined;
    },
  };
  const fetching = async (key) => {
    const path = full(key).slice(ORIGIN.length);
    net.asked.push(path);
    if (net.wait)
      await new Promise((r) => setTimeout(r, net.wait));
    if (net.down)
      throw new TypeError('offline');
    const body = site.get(path);
    return body === undefined ? new Reply('ない', 404) : new Reply(body);
  };
  // sw.js の中の待ち時間は、100分の1にする（3秒 → 30ミリ秒）
  const quick = (f, ms) => setTimeout(f, ms / 100);

  const start = (source = code) => {
    const handlers = new Map();
    const self = {
      location: new URL(ORIGIN),
      addEventListener: (type, f) => void handlers.set(type, [...(handlers.get(type) ?? []), f]),
      skipWaiting: async () => { },
      clients: { claim: async () => { } },
    };
    new Function('self', 'caches', 'fetch', 'setTimeout', 'Response', source)(self, caches, fetching, quick, Reply);
    const fire = async (type, extra = {}) => {
      const later = [];
      let answer;
      const event = { ...extra, waitUntil: (p) => void later.push(p), respondWith: (p) => void (answer = p) };
      for (const f of handlers.get(type) ?? [])
        f(event);
      return { answer, done: () => Promise.all(later) };
    };
    const ask = (path, mode) => fire('fetch', { request: { url: ORIGIN + path, method: 'GET', mode, destination: mode === 'navigate' ? 'document' : 'script' } });
    return {
      install: async () => {
        await (await fire('install')).done();
        await (await fire('activate')).done();
      },
      open: (path = '/') => ask(path, 'navigate'),
      get: (path) => ask(path, 'cors'),
    };
  };

  /** 公開する。前の版の /assets/ は、サーバーから消える */
  const deploy = (version, files) => {
    for (const path of [...site.keys()])
      if (path.startsWith('/assets/'))
        site.delete(path);
    site.set('/', `<script src="/assets/index-${version}.js"></script><link href="/assets/index-${version}.css">`);
    site.set(`/assets/index-${version}.css`, 'css');
    for (const [name, body] of Object.entries(files))
      site.set(`/assets/${name}`, body);
  };
  for (const m of code.matchAll(/'(\/(?:icons\/|manifest)[^']+)'/g))
    site.set(m[1], 'もの');
  const saved = () => [...stores.entries()].filter(([name]) => name.includes('-shell-')).flatMap(([, m]) => [...m.keys()]).map((url) => url.slice(ORIGIN.length)).filter((p) => p.startsWith('/assets/')).sort();
  return { net, site, stores, start, deploy, saved };
}

const V1 = { 'index-1.js': 'import("./lazy-a.js")', 'lazy-a.js': 'new URL("engine-a.wasm")', 'engine-a.wasm': 'w' };
const V2 = { 'index-2.js': 'import("./lazy-a.js")', 'lazy-a.js': 'new URL("engine-a.wasm")', 'engine-a.wasm': 'w' };
const V3 = { 'index-3.js': 'import("./lazy-c.js")', 'lazy-c.js': 'c' };

async function ready(files = V1) {
  const p = phone();
  p.deploy('1', files);
  const sw = p.start();
  await sw.install();
  return { ...p, sw };
}
const body = async (r) => (await r.answer)?.body ?? '';

test('入れたときに、HTML と、その中の JS・CSS までそろう（すぐに圏外になっても開ける）', async () => {
  const { net, sw, saved } = await ready();
  assert.deepEqual(saved(), ['/assets/index-1.css', '/assets/index-1.js']);
  net.down = true;
  assert.ok((await body(await sw.open())).includes('index-1.js'));
  assert.ok((await body(await sw.get('/assets/index-1.js'))).includes('lazy-a'));
});

test('JS・CSS がそろわないときは、入れ替えない', async () => {
  const p = phone();
  p.deploy('1', {});
  await assert.rejects(p.start().install());
});

test('つながるときは、公開した新しい版をすぐ出す', async () => {
  const { deploy, sw, saved } = await ready();
  deploy('2', V2);
  const opened = await sw.open();
  assert.ok((await body(opened)).includes('index-2.js'));
  await opened.done();
  assert.ok(saved().includes('/assets/index-2.js'));
});

test('返事が遅いときは、3秒で保存した画面を出し、届いた新しい版は次に出す', async () => {
  const { deploy, net, sw } = await ready();
  deploy('2', V2);
  net.wait = 90;
  const opened = await sw.open();
  const from = Date.now();
  assert.ok((await body(opened)).includes('index-1.js'));
  assert.ok(Date.now() - from < 80);
  await opened.done();
  net.down = true;
  net.wait = 0;
  assert.ok((await body(await sw.open())).includes('index-2.js'));
  assert.ok((await body(await sw.get('/assets/index-2.js'))).includes('lazy-a'));
});

test('新しい HTML だけが届いて、JS が届かないときは、前の画面のまま開ける', async () => {
  const { deploy, net, site, sw } = await ready();
  deploy('2', V2);
  site.delete('/assets/index-2.js');
  await (await sw.open()).done();
  net.down = true;
  assert.ok((await body(await sw.open())).includes('index-1.js'));
});

test('エラーの画面は、保存しない', async () => {
  const { net, site, sw } = await ready();
  site.delete('/');
  await (await sw.open()).done();
  net.down = true;
  assert.ok((await body(await sw.open())).includes('index-1.js'));
});

test('ページと入れ替えが同じ JS を頼んでも、取りに行くのは1回', async () => {
  const { deploy, net, sw } = await ready();
  deploy('2', V2);
  net.asked.length = 0;
  net.wait = 5;
  const opened = await sw.open();
  await opened.answer;
  const got = await sw.get('/assets/index-2.js');
  await Promise.all([got.answer, got.done(), opened.done()]);
  assert.equal(net.asked.filter((path) => path === '/assets/index-2.js').length, 1);
});

test('2つ前の版のファイルを消し、1つ前の版と、いまも使うファイルは残す', async () => {
  const { deploy, sw, saved } = await ready();
  const use = async (...paths) => {
    for (const path of paths)
      await (await sw.get(path)).done();
  };
  await use('/assets/lazy-a.js', '/assets/engine-a.wasm');
  deploy('2', V2);
  await (await sw.open()).done();
  assert.deepEqual(saved(), ['/assets/engine-a.wasm', '/assets/index-1.css', '/assets/index-1.js', '/assets/index-2.css', '/assets/index-2.js', '/assets/lazy-a.js']);
  deploy('3', V3);
  await (await sw.open()).done();
  await use('/assets/lazy-c.js');
  assert.deepEqual(saved(), ['/assets/engine-a.wasm', '/assets/index-2.css', '/assets/index-2.js', '/assets/index-3.css', '/assets/index-3.js', '/assets/lazy-a.js', '/assets/lazy-c.js']);
  deploy('4', { 'index-4.js': '' });
  await (await sw.open()).done();
  assert.deepEqual(saved(), ['/assets/index-3.css', '/assets/index-3.js', '/assets/index-4.css', '/assets/index-4.js', '/assets/lazy-c.js']);
});

test('同じ版を開き直しても、何も消さず、JS・CSS を取り直さない', async () => {
  const { net, sw, saved } = await ready();
  await (await sw.get('/assets/lazy-a.js')).done();
  net.asked.length = 0;
  for (let i = 0; i < 3; i++) {
    await (await sw.open()).done();
    await (await sw.get('/assets/index-1.js')).done();
  }
  assert.deepEqual(net.asked, ['/', '/', '/']);
  assert.ok(saved().includes('/assets/lazy-a.js'));
});
