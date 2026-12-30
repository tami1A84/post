// 画面の骨組み（HTML、CSS、JS、アイコン）だけをキャッシュする。オフラインでも起動できるように（platform.safari）。
// 投稿・プロフィール・リレーの応答は、ここでは保存しない（IndexedDB の端末の保存だけに入れる）。
// 自分とフォローしている人の写真だけは、ページが入れたものを先に出す（app/pictures.js）。
// 骨組みの一覧（SHELL）は、app/ の実際のファイルと一致させる（tests/unit/assets.test.mjs が確かめる）。
// 512px のアイコンは、ホーム画面に入れるときに manifest から読むだけなので、入れない。
const VERSION = 'post-shell-v41';
const SLOW_MS = 3000; // 骨組みの新しいものを待つ長さ。これより遅いときは、保存したものを出す

const SHELL = [
  'index.html',
  'manifest.webmanifest',
  'app/tokens.css',
  'app/app.css',
  'app/article.css',
  'app/desktop.css',
  'app/dictate.js',
  'app/main.js',
  'app/actions.js',
  'app/after-signin.js',
  'app/article.js',
  'app/article-flow.js',
  'app/article-html.js',
  'app/backup.js',
  'app/base64.js',
  'app/bech32.js',
  'app/blocks.js',
  'app/cache.js',
  'app/calendar-event.js',
  'app/components.js',
  'app/content.js',
  'app/dom.js',
  'app/events.js',
  'app/format.js',
  'app/here.js',
  'app/history.js',
  'app/keyboard.js',
  'app/keys.js',
  'app/local-sign.js',
  'app/lnurl.js',
  'app/markdown.js',
  'app/model.js',
  'app/nip04.js',
  'app/nip05.js',
  'app/nip10.js',
  'app/nip44.js',
  'app/nwc.js',
  'app/nwc-store.js',
  'app/origin.js',
  'app/other-tab.js',
  'app/passkey.js',
  'app/panes.js',
  'app/pictures.js',
  'app/places.js',
  'app/publish.js',
  'app/pull.js',
  'app/relay.js',
  'app/relay-list.js',
  'app/router.js',
  'app/schedule.js',
  'app/schedule-flow.js',
  'app/schedule-rules.js',
  'app/scroll-lock.js',
  'app/secret.js',
  'app/shortcuts.js',
  'app/signer.js',
  'app/signer-sheets.js',
  'app/signin.js',
  'app/sockets.js',
  'app/store.js',
  'app/stream.js',
  'app/sync.js',
  'app/upload.js',
  'app/video.js',
  'app/write.js',
  'app/zap.js',
  'app/zap-flow.js',
  'app/screens/article-preview.js',
  'app/screens/box.js',
  'app/screens/compose.js',
  'app/screens/compose-button.js',
  'app/screens/desk.js',
  'app/screens/keys.js',
  'app/screens/mailboxes.js',
  'app/screens/reader.js',
  'app/screens/rows.js',
  'app/screens/sheets.js',
  'app/screens/welcome.js',
  'app/vendor/nostr.js',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/art-192.png',
];

// ── 人の写真（共通部品 pictures） ──
// ページが PICTURES に入れた写真は、ネットワークより先に出す。入っていなければ普通に取りに行く。
// activate で古いキャッシュを消すときは、PICTURES を残す。
const PICTURES = 'twig-pictures-v1';
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.destination !== 'image') return;
  if (new URL(request.url).origin === self.location.origin) return;
  event.respondWith(
    caches
      .open(PICTURES)
      .then((cache) => cache.match(request.url, { ignoreVary: true }))
      .catch(() => undefined)
      .then((hit) => hit || fetch(request)),
  );
});

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION && key !== PICTURES).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = url.pathname.replace(/^\/+/, '');
  // 記事のページ（/a/…）は、サーバーが組み立てる。下で扱うと、骨組みの index.html の代わりに保存してしまうので、触らない
  if (path.startsWith('a/')) return;
  // 隅のゴーストへの取り次ぎ（here.html）も、骨組みの index.html を上書きしないように、触らない
  if (path === 'here.html') return;
  if (request.mode !== 'navigate' && !SHELL.includes(path)) return;
  event.respondWith(respond(request));
});

async function respond(request) {
  const cache = await caches.open(VERSION);
  if (request.mode === 'navigate') {
    // 開くときは、まず新しい骨組みを取る。つながらなければ、保存したものを出す
    try {
      const fresh = await fetch(request);
      if (fresh.ok) cache.put('index.html', fresh.clone());
      return fresh;
    } catch {
      return (await cache.match('index.html')) ?? Response.error();
    }
  }
  // 骨組みも、つながるときは新しいものを使う。保存したものを先に出すと、更新の直後に古い JS が動き、
  // 新しい経路（連絡先からのメンション #/person/<公開鍵>/compose など）が読めずに受信へ移ってしまうため（issue #20）。
  // 新しいものが届かない・遅いとき（SLOW_MS）は、保存したものを出す（オフラインでも起動できる）
  const hit = await cache.match(request);
  const fresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  if (!hit) return (await fresh) ?? Response.error();
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), SLOW_MS));
  const first = await Promise.race([fresh, slow]);
  return first && first.ok ? first : hit;
}
