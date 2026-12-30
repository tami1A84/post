// 本番で配る JS・CSS を組み立てる。ばらばらの JS を少数にまとめ、名前に中身のハッシュを付けて assets/ に置き、
// index.html の読み込み先をその名前に書きかえる。名前が変わるので、公開した新しい版は、次に開いたときに必ず読まれる。
// app/ はそのまま（手元の開発とテストは、組み立てずに動く）。連絡先とポストで同じ中身。
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const LINK = /(<(?:script|link)\b[^>]*\b(?:src|href)=")(?:\.\/)?(app\/[^"]+)(")/g;

// build は esbuild の build。テストでは、代わりのものを渡せる
export async function bundle({ root, out, build }) {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const paths = [...new Set([...html.matchAll(LINK)].map((m) => m[2]))];
  const scripts = paths.filter((path) => path.endsWith('.js'));
  const styles = paths.filter((path) => path.endsWith('.css'));
  const named = new Map(); // もとの場所 → 配る場所
  await mkdir(join(out, 'assets'), { recursive: true });

  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: scripts,
    outdir: join(out, 'assets'),
    entryNames: '[name]-[hash]',
    chunkNames: '[name]-[hash]',
    bundle: true,
    splitting: true, // あとから読む部品（QR など）は、別のファイルのまま
    format: 'esm',
    target: 'es2022',
    charset: 'utf8',
    minify: true,
    sourcemap: true,
    legalComments: 'inline',
    metafile: true,
  });
  for (const [file, { entryPoint }] of Object.entries(metafile.outputs)) {
    if (scripts.includes(entryPoint)) named.set(entryPoint, `/assets/${basename(file)}`);
  }

  // CSS は書きかえない（新しい書き方を、道具が古い形に直さないように）。名前だけ付ける
  for (const path of styles) {
    const css = await readFile(join(root, path));
    const hash = createHash('sha256').update(css).digest('hex').slice(0, 8);
    const name = `/assets/${basename(path, '.css')}-${hash}.css`;
    await writeFile(join(out, name), css);
    named.set(path, name);
  }

  const page = html.replace(LINK, (_, before, path, after) => {
    const name = named.get(path);
    if (!name) throw new Error(`${path} の配る名前がない`);
    return before + name + after;
  });
  await writeFile(join(out, 'index.html'), page);
  return named;
}
