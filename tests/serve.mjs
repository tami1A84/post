// テスト用の静的サーバー。.ghost・.git・tests・scripts は配信しない。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4173);
// 既定はこの PC の中だけ。実機から見るときは HOST=0.0.0.0（npm run serve:lan）
const host = process.env.HOST || '127.0.0.1';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

http
  .createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const relative = decodeURIComponent(pathname).replace(/\/$/, '/index.html');
    if (/^\/(\.git|\.ghost|node_modules|tests|scripts)(\/|$)/.test(relative)) {
      res.writeHead(404).end('not found');
      return;
    }
    const file = path.normalize(path.join(root, relative));
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  })
  .listen(port, host, () => console.log(`serving ${root} on http://${host}:${port}`));
