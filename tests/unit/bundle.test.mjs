// 本番の組み立て（scripts/bundle.mjs）：index.html の読み込み先が、名前にハッシュの付いたファイルに替わる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '../../scripts/bundle.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

// esbuild の代わり：まとめずに、名前だけを付けて置く
async function fakeBuild({ entryPoints, outdir }) {
  const outputs = {};
  for (const entryPoint of entryPoints) {
    await writeFile(join(outdir, 'main-ABCD1234.js'), '');
    outputs[join(outdir, 'main-ABCD1234.js')] = { entryPoint };
  }
  outputs[join(outdir, 'main-ABCD1234.js.map')] = {};
  return { metafile: { outputs } };
}

test('index.html の JS と CSS は、配る assets/ の名前に替わり、ファイルがそこにある', async (t) => {
  const out = await mkdtemp(join(tmpdir(), 'bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await bundle({ root, out, build: fakeBuild });
  const [before, after] = [await readFile(join(root, 'index.html'), 'utf8'), await readFile(join(out, 'index.html'), 'utf8')];
  const names = [...after.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(names.length, [...before.matchAll(/(?:src|href)="(?:\.\/)?app\//g)].length);
  assert.doesNotMatch(after, /(?:src|href)="(?:\.\/)?app\//);
  for (const name of names) await access(join(out, name));
  // 読み込み先のほかは、1文字も変えない
  const plain = (html) => html.replace(/(?:src|href)="[^"]*"/g, '');
  assert.equal(plain(after), plain(before));
});

test('CSS は中身をそのまま配る', async (t) => {
  const out = await mkdtemp(join(tmpdir(), 'bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const named = await bundle({ root, out, build: fakeBuild });
  const styles = [...named].filter(([path]) => path.endsWith('.css'));
  assert.ok(styles.length >= 3);
  for (const [path, name] of styles) {
    assert.match(name, /-[0-9a-f]{8}\.css$/);
    assert.equal(await readFile(join(out, name), 'utf8'), await readFile(join(root, path), 'utf8'));
  }
});

test('まとめたファイルの名前が分からないときは、組み立てを止める', async (t) => {
  const out = await mkdtemp(join(tmpdir(), 'bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await assert.rejects(bundle({ root, out, build: async () => ({ metafile: { outputs: {} } }) }), /main\.js/);
});

test('sw.js が入れたときに保存するものは、配るファイルにある', async () => {
  const sw = await readFile(join(root, 'sw.js'), 'utf8');
  const listed = [...(/const SHELL = \[([\s\S]*?)\];/.exec(sw)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(listed.length >= 3);
  for (const path of listed) await access(join(root, path));
  // index.html が読む JS・CSS は、ほかのファイルの名前と重ならない
  assert.equal((await readdir(root)).includes('assets'), false);
});
