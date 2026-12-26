// 配るファイルだけを .public/ に写す（本番の組み立ての前に動く）。ガイド（.ghost）・テスト・道具は配らない。
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const out = new URL('.public/', root);
const PUBLIC = ['index.html', 'manifest.webmanifest', 'sw.js', 'app', 'icons', 'demo.html', 'demo.js', 'before'];

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const name of PUBLIC) await cp(new URL(name, root), new URL(name, out), { recursive: true });
console.log(`${PUBLIC.length} 件を ${fileURLToPath(out)} に写しました`);
