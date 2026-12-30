// 隅のゴーストへの取り次ぎ（here.js と app/here.js）。ゴースト以外には何も渡さない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { answerHere } from '../../app/here.js';

const GHOST = 'https://ghost.atwig.xyz';
const script = await readFile(new URL('../../here.js', import.meta.url), 'utf8');
const OPENED = { me: 'a'.repeat(64), kind: 'post', id: 'b'.repeat(64) };

// 自分以外に届く、にせの BroadcastChannel
function air() {
  const all = [];
  return class {
    constructor() {
      this.on = [];
      all.push(this);
    }
    addEventListener(_, f) {
      this.on.push(f);
    }
    postMessage(data) {
      for (const c of all) if (c !== this) c.on.forEach((f) => f({ data: structuredClone(data) }));
    }
  };
}

function setup(t, { now = () => OPENED, desktop = true } = {}) {
  const Channel = air();
  const app = {};
  const before = [globalThis.window, globalThis.document, globalThis.BroadcastChannel];
  globalThis.window = { matchMedia: () => ({ matches: desktop }), addEventListener: (kind, f) => (app[kind] = f) };
  globalThis.document = { hasFocus: () => false };
  globalThis.BroadcastChannel = Channel;
  t.after(() => ([globalThis.window, globalThis.document, globalThis.BroadcastChannel] = before));
  answerHere(now);
  const got = [];
  const on = [];
  const parent = { postMessage: (data, to) => got.push([data, to]) };
  new Function('window', 'BroadcastChannel', script)({ parent, addEventListener: (_, f) => on.push(f) }, Channel);
  return { app, got, parent, send: (event) => on.forEach((f) => f(event)) };
}

test('ゴーストに聞かれたら、開いている投稿の id と、離れた時刻だけを、ゴースト宛てに返す', (t) => {
  const { app, got, parent, send } = setup(t);
  assert.deepEqual(got, [[{ ready: true }, GHOST]]);
  app.blur();
  send({ origin: GHOST, source: parent, data: { ask: 'q1' } });
  const [{ here }, to] = got[1];
  assert.equal(to, GHOST);
  assert.ok(here.left > 0);
  assert.deepEqual({ ...here, left: 0 }, { ask: 'q1', ...OPENED, focused: false, left: 0 });
});

test('ほかのサイト、ほかの窓、形の違う問いには応えない', (t) => {
  const { got, parent, send } = setup(t);
  send({ origin: 'https://evil.example', source: parent, data: { ask: 'q' } });
  send({ origin: GHOST, source: {}, data: { ask: 'q' } });
  send({ origin: GHOST, source: parent, data: { ask: 1 } });
  assert.equal(got.length, 1);
});

for (const [name, options] of [['サインインしていないとき', { now: () => null }], ['iPhone', { desktop: false }]]) {
  test(`${name}は、答えない`, (t) => {
    const { got, parent, send } = setup(t, options);
    send({ origin: GHOST, source: parent, data: { ask: 'q' } });
    assert.equal(got.length, 1);
  });
}

test('here.html と here.js も配り、Service Worker は骨組みとして保存しない', async () => {
  const build = await readFile(new URL('../../scripts/build-public.mjs', import.meta.url), 'utf8');
  assert.match(build, /'here\.html', 'here\.js'/);
  assert.match(await readFile(new URL('../../sw.js', import.meta.url), 'utf8'), /const LEAVE = \[.*'\/here\.html', '\/here\.js'\]/);
});
