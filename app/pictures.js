// 人の写真を端末に残し、次に開いたときすぐ出す（@twig の共通部品。もとは tami1A84/-twig の shared/cache/）。
// 入れてよいのは、自分と、連絡先（kind:3 でフォローしている人）の写真だけ（foundation.family）。呼ぶ側が確かめる。
// 出すのは Service Worker（sw.js）。写真のサーバーは CORS を許していないことが多いので、中身は読まずに保存する。
export const PICTURES = 'twig-pictures-v1';
/** 残す枚数の上限。超えたら古いものから消す。 */
export const MAX_PICTURES = 300;

const fetched = new Set(); // この起動で取りに行ったもの（1回だけ新しくする）
let generation = 0; // サインアウトの前に始めた保存を、あとから入れないための番号

const usable = (url) => typeof url === 'string' && url.startsWith('https:') && 'caches' in globalThis;

/** 写真が表示できたときに呼ぶ。保存がなければ入れ、あれば起動ごとに1回だけ新しくする。 */
export async function keepPicture(url) {
  if (!usable(url) || fetched.has(url)) return;
  fetched.add(url);
  const started = generation;
  try {
    const response = await fetch(url, { mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (response.type !== 'opaque' && !response.ok) return;
    const cache = await caches.open(PICTURES);
    if (started !== generation) return;
    await cache.put(url, response);
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PICTURES))) await cache.delete(old);
  } catch {
    fetched.delete(url); // 取れなければ、前の保存をそのまま使う
  }
}

/** 写真が表示できなかったときに呼ぶ。壊れた保存を残さない（次は通信で読む）。 */
export async function dropPicture(url) {
  if (!usable(url)) return;
  fetched.delete(url);
  try {
    await (await caches.open(PICTURES)).delete(url, { ignoreVary: true });
  } catch {
    /* 消せなくても、サインアウトで消える */
  }
}

/** サインアウトと、この端末から削除で呼ぶ。 */
export async function forgetPictures() {
  generation += 1;
  fetched.clear();
  if (!('caches' in globalThis)) return;
  try {
    await caches.delete(PICTURES);
  } catch {
    /* 消せなくても、ほかの鍵の画面では読み込みを決め直す */
  }
}
