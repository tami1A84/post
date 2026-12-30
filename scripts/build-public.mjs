// 配るファイルだけを .public/ に写し、JS・CSS をまとめる（本番の組み立ての前に動く）。ガイド（.ghost）・テスト・道具は配らない。
// app/ もそのまま配る：記事のページ（/a/）が CSS を読み、更新の前から開いているタブが、まだ前の名前で読むことがあるため。
import { cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { bundle } from './bundle.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, '.public');
const PUBLIC = ['here.html', 'here.js', 'manifest.webmanifest', 'sw.js', 'app', 'icons'];

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const name of PUBLIC) await cp(join(root, name), join(out, name), { recursive: true });
const named = await bundle({ root, out, build });
console.log(`${PUBLIC.length} 件を ${out} に写しました`);
for (const [from, to] of named) console.log(`${from} → ${to}`);
