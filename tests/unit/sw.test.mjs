// Service Worker（sw.js）の、骨組みの出し方。にせのキャッシュと通信の上で、本物の sw.js を動かして確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const code = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://app.example';
const full = (key) => new URL(typeof key === 'string' ? key : key.url, `${ORIGIN}/`).href;

class Reply {
  constructor(body, status = 200) {
    this.body = body;
    this.status = status;
    this.ok = status < 300;
  }
  clone() {
    return new Reply(this.body, this.status);
  }
}

async function phone() {
  const stores = new Map();
  const site = { version: '1', wait: 0, down: false, status: 200 };
  const fetching = async (key) => {
    if (site.wait) await new Promise((r) => setTimeout(r, site.wait));
    if (site.down) throw new TypeError('offline');
    return new Reply(`${new URL(full(key)).pathname} 版${site.version}`, site.status);
  };
  const cacheOf = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      match: async (key) => m.get(full(key))?.clone(),
      put: async (key, value) => void m.set(full(key), value),
      addAll: async (list) => {
        for (const url of list) m.set(full(url), await fetching(url));
      },
    };
  };
  const caches = {
    open: async (name) => cacheOf(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const handlers = [];
  const self = {
    location: new URL(ORIGIN),
    addEventListener: (type, f) => handlers.push([type, f]),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  // sw.js の中の待ち時間は、100分の1にする（3秒 → 30ミリ秒）
  const quick = (f, ms) => setTimeout(f, ms / 100);
  new Function('self', 'caches', 'fetch', 'setTimeout', 'Response', code)(self, caches, fetching, quick, { error: () => new Reply('つながらない', 599) });
  const fire = (type, extra = {}) => {
    const later = [];
    let answer;
    const event = { ...extra, waitUntil: (p) => void later.push(p), respondWith: (p) => void (answer = p) };
    for (const [name, f] of handlers) if (name === type) f(event);
    return { answer, done: () => Promise.all(later) };
  };
  await fire('install').done();
  await fire('activate').done();
  const get = (path, mode) => fire('fetch', { request: { url: `${ORIGIN}${path}`, method: 'GET', mode, destination: '' } });
  return { site, open: () => get('/', 'navigate'), get: (path) => get(path, 'cors') };
}
const body = async ({ answer }) => (await answer).body;

for (const [name, ask] of [
  ['HTML', (p) => p.open()],
  ['JS', (p) => p.get('/app/main.js')],
]) {
  test(`${name}：つながるときは、公開した新しい版をすぐ出す`, async () => {
    const p = await phone();
    p.site.version = '2';
    assert.match(await body(ask(p)), /版2/);
  });

  test(`${name}：返事が遅いときは、3秒で保存したものを出し、届いたものは次に出す`, async () => {
    const p = await phone();
    p.site.version = '2';
    p.site.wait = 90;
    const from = Date.now();
    const got = ask(p);
    assert.match(await body(got), /版1/);
    assert.ok(Date.now() - from < 80);
    await got.done();
    p.site.wait = 0;
    p.site.down = true;
    assert.match(await body(ask(p)), /版2/);
  });

  test(`${name}：つながらないときは、保存したものを出す`, async () => {
    const p = await phone();
    p.site.down = true;
    assert.match(await body(ask(p)), /版1/);
  });

  test(`${name}：エラーの返事は、保存しない`, async () => {
    const p = await phone();
    p.site.status = 500;
    const got = ask(p);
    await got.answer;
    await got.done();
    p.site.down = true;
    assert.match(await body(ask(p)), /版1/);
  });
}
