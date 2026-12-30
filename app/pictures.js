// 人の写真を端末に残し、次に開いたときすぐ出す（@twig の共通部品。もとは tami1A84/-twig の shared/cache/）。
// 入れてよいのは、自分と、連絡先（kind:3 でフォローしている人）の写真だけ（foundation.family）。呼ぶ側が確かめる。
// 出すのは Service Worker（sw.js）。写真のサーバーは CORS を許していないことが多いので、中身は読まずに保存する。
export const PICTURES = 'twig-pictures-v1';
/** 残す枚数の上限。超えたら古いものから消す。 */
export const MAX_PICTURES = 300;

/** 保存した写真を新しくする間隔（1週間）。同じ URL のまま絵だけ替えた人の写真は、最大でこれだけ遅れて変わる。 */
export const PICTURE_OLD_MS = 7 * 24 * 60 * 60 * 1000;
/** いつ保存したかの一覧（URL → 時刻）。中身の読めない写真には時刻を付けられないので、同じキャッシュに並べて置く（一緒に消える）。 */
const TIMES = '/__picture-times';

const seen = new Set(); // この起動で確かめたもの（1回だけ）
let generation = 0; // サインアウトの前に始めた保存を、あとから入れないための番号
let times = null; // 読んだ一覧（Promise）
let writing = false;

/** キャッシュの鍵と同じ書き方にそろえる。使えない URL は null。 */
function keyOf(address) {
  if (typeof address !== 'string' || !address.startsWith('https:') || !('caches' in globalThis) || !URL.canParse(address)) return null;
  return new URL(address).href.split('#')[0];
}

async function readTimes(cache) {
  try {
    const saved = JSON.parse((await (await cache.match(TIMES))?.text()) ?? '{}');
    return new Map(Object.entries(saved).filter(([, at]) => typeof at === 'number'));
  } catch {
    return new Map(); // 読めなければ、もう一度ずつ取る
  }
}

// 続けて何枚も入れるときは、まとめて1回だけ書く。書く前に閉じても、次にもう一度取るだけ
function writeTimes(list) {
  if (writing) return;
  writing = true;
  const started = generation;
  setTimeout(async () => {
    writing = false;
    if (started !== generation) return;
    try {
      const cache = await caches.open(PICTURES);
      if (started !== generation) return;
      await cache.put(TIMES, new Response(JSON.stringify(Object.fromEntries(list))));
    } catch {
      /* 書けなければ、次にもう一度取る */
    }
  }, 500);
}

/** 写真が表示できたときに呼ぶ。保存がなければ入れ、1週間より古ければ新しくする。確かめるのは起動ごとに1回だけ。 */
export async function keepPicture(address) {
  const url = keyOf(address);
  if (!url || seen.has(url)) return;
  seen.add(url);
  const started = generation;
  try {
    times ??= caches.open(PICTURES).then(readTimes).catch(() => new Map());
    const list = await times;
    const age = Date.now() - (list.get(url) ?? 0);
    if (age >= 0 && age < PICTURE_OLD_MS && (await (await caches.open(PICTURES)).match(url, { ignoreVary: true }))) return;
    if (started !== generation) return;
    const response = await fetch(url, { mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (response.type !== 'opaque' && !response.ok) return;
    const cache = await caches.open(PICTURES);
    if (started !== generation) return;
    await cache.put(url, response);
    list.set(url, Date.now());
    const pictures = (await cache.keys()).filter((request) => new URL(request.url).pathname !== TIMES);
    for (const old of pictures.slice(0, Math.max(0, pictures.length - MAX_PICTURES))) {
      await cache.delete(old);
      list.delete(old.url);
    }
    if (started === generation) writeTimes(list);
  } catch {
    seen.delete(url); // 取れなければ、前の保存をそのまま使う
  }
}

/** 写真が表示できなかったときに呼ぶ。壊れた保存を残さない（次は通信で読む）。 */
export async function dropPicture(address) {
  const url = keyOf(address);
  if (!url) return;
  seen.delete(url);
  try {
    await (await caches.open(PICTURES)).delete(url, { ignoreVary: true });
  } catch {
    /* 消せなくても、サインアウトで消える */
  }
}

/** サインアウトと、この端末から削除で呼ぶ。 */
export async function forgetPictures() {
  generation += 1;
  seen.clear();
  times = null;
  writing = false;
  if (!('caches' in globalThis)) return;
  try {
    await caches.delete(PICTURES);
  } catch {
    /* 消せなくても、ほかの鍵の画面では読み込みを決め直す */
  }
}
