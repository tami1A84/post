// 配るもののきまり：トークンの写し、オフラインの骨組みの一覧、CSS の書き方（色は変数だけ）、相手の文字を HTML にしない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;

async function listFiles(dir, pattern) {
  const out = [];
  for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFiles(path, pattern)));
    } else if (pattern.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

test('app/tokens.css は、.ghost/materials/tokens.css と同じ（トークンの出どころは一つ）', async () => {
  const source = await readFile(join(ROOT, '.ghost/materials/tokens.css'), 'utf8');
  const copy = await readFile(join(ROOT, 'app/tokens.css'), 'utf8');
  assert.equal(copy, source);
});

test('sw.js の骨組みの一覧は、配るファイルと一致する（足りない・余計なものがない）', async () => {
  const sw = await readFile(join(ROOT, 'sw.js'), 'utf8');
  const block = /const SHELL = \[([\s\S]*?)\];/.exec(sw);
  assert.ok(block, 'SHELL の一覧が見つからない');
  const listed = [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();

  const expected = [
    'index.html',
    'manifest.webmanifest',
    ...(await listFiles('app', /\.(js|css)$/)).map((path) => path),
    'icons/apple-touch-icon.png',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
    'icons/art-192.png',
  ]
    .map((path) => path.split('\\').join('/'))
    .sort();
  assert.deepEqual(listed, expected);
  for (const path of listed) {
    await stat(join(ROOT, path));
  }
});

// コメントの中の語（説明の文）は、確かめない
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

test('CSS は色・角丸・余白・時間を変数で書く（直書きの色や、線以外の px を使わない）', async () => {
  const css = stripComments(await readFile(join(ROOT, 'app/app.css'), 'utf8'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, '16進の色');
  assert.equal(/\b(rgb|rgba|hsl|hsla)\(/.test(css), false, '関数の色');
  const pixels = [...css.matchAll(/(\d*\.?\d+)px\b/g)].map((match) => match[1]);
  // 線（0.5px の境界、1px の見えない文字、2px のフォーカス）だけ許す
  const allowed = new Set(['0.5', '1', '2']);
  assert.deepEqual(pixels.filter((value) => !allowed.has(value)), []);
  assert.equal(/font-size:\s*[\d.]+px/.test(css), false, 'px の文字の大きさ');
});

test('相手が書いた文字を HTML として組み立てない（innerHTML などを使わない）', async () => {
  for (const path of await listFiles('app', /\.js$/)) {
    if (path.includes('vendor')) continue;
    const text = stripComments(await readFile(join(ROOT, path), 'utf8'));
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text), false, `${relative(ROOT, path)} で HTML を直接作っている`);
  }
});
