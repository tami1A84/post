// 写真の添付（share.yabu.me）。送る前に、写真を描き直して、位置情報などの EXIF を消す。
// 認証は NIP-98（kind 27235。u・method・payload のタグ）、送信は NIP-96 の形（multipart の file）。
// 新しい写真は 202 で受け付けられるので、処理が済むまで processing_url を見てから、nip94_event の url を使う。
// 鍵は、ボタンを押した処理の中で使えるようにしてから署名する（actions.js の sendPhoto。Safari の決まり）。

export const UPLOAD_URL = 'https://share.yabu.me/api/v2/media';
// 選べる写真。iPhone の写真は、JPEG に換えられて渡ることが多い。読めないものは、描き直すときに止める
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
// 描き直すときの、長い辺の上限（大きすぎる写真を送らない。キャンバスの大きさの限りにも合う）
export const MAX_SIDE = 2048;
const POLL_MS = 1500;
// 確認のたびに、送った人の署名が要る。鍵は、Face ID のあと 60 秒だけ端末のキャッシュにある（passkey.js）。
// それより後の署名は、ボタンの外では Face ID を求められず失敗するので、確認は 60 秒の中で終える回数にする
const POLL_TRIES = 24;

// 送れなかった理由。文言は uploadErrorText で出す
export class UploadError extends Error {
  constructor(code) {
    super(code);
    this.name = 'UploadError';
    this.code = code;
  }
}

const REASON_OF_STATUS = { 401: 'auth', 402: 'payment', 403: 'refused', 409: 'mismatch', 413: 'size', 429: 'busy' };

const TEXT = Object.freeze({
  auth: '署名を確かめてもらえませんでした。もう一度、送ってください。',
  payment: 'このサーバーでは、写真を送るのに支払いが必要です。写真は添えられません。',
  refused: 'このサーバーが、この鍵からの写真を受け付けませんでした。',
  mismatch: '写真の確かめが合いませんでした。もう一度、送ってください。',
  size: '写真が大きすぎます。小さくして、もう一度送ってください。',
  busy: '送りすぎです。少し待ってから、もう一度送ってください。',
  timeout: '写真の処理に時間がかかっています。あとで、もう一度送ってください。',
  network: '写真を送れませんでした。電波を確かめて、もう一度送ってください。',
  read: 'この写真は読めませんでした。ほかの写真を選んでください。',
  failed: '写真を送れませんでした。もう一度送ってください。',
});

export const uploadErrorText = (error) => TEXT[error?.code] ?? TEXT.failed;

const isHttps = (value) => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

// 処理が済んだ写真の URL（nip94_event の url タグ。https だけ使う）
export function urlOfResult(body) {
  const url = body?.nip94_event?.tags?.find((tag) => tag[0] === 'url')?.[1];
  return typeof url === 'string' && isHttps(url) ? url : null;
}

// 本文の末尾に、写真の URL を一行で足す（本文が空なら、URL だけ）
export function withPhoto(text, url) {
  const head = text.replace(/\s+$/, '');
  return head === '' ? url : `${head}\n${url}`;
}

// 認証のイベントの下書き（NIP-98）。u は送り先、method は POST（送る）か GET（処理を見る）。
// payload は送る写真の SHA-256。送るときだけ付ける（処理を見るときは付けない）
export function authTemplate({ url, method = 'POST', payload, now }) {
  const tags = [['u', url], ['method', method]];
  if (payload !== undefined) tags.push(['payload', payload]);
  return { kind: 27235, created_at: now, tags, content: '' };
}

// Authorization ヘッダー（"Nostr " と、署名したイベントの base64）
export function authorizationOf(signed) {
  return `Nostr ${btoa(JSON.stringify(signed))}`;
}

export async function sha256Hex(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// 写真を描き直す（ブラウザだけ）。向きは絵に焼き込み、EXIF や位置情報は残さない。
// PNG は PNG のまま、ほかは JPEG（透ける部分は白い地に）。長い辺は MAX_SIDE まで
export async function stripImage(file, { maxSide = MAX_SIDE } = {}) {
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new UploadError('read');
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    const png = file.type === 'image/png';
    if (!png) {
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const type = png ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) throw new UploadError('read');
    return { blob, type: blob.type || type };
  } catch {
    throw new UploadError('read');
  } finally {
    URL.revokeObjectURL(source);
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowSeconds = () => Math.floor(Date.now() / 1000);

// 通信。つながらなかったときは network にする
async function request(fetchFn, url, init) {
  try {
    return await fetchFn(url, init);
  } catch {
    throw new UploadError('network');
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

// 署名して、Authorization の値にする。署名できなかったら auth（送らない）
async function authorizationFor(sign, template) {
  let signed;
  try {
    signed = await sign(template);
  } catch {
    // 署名を取り消した、または確かめられなかった（送っていない）
    throw new UploadError('auth');
  }
  return authorizationOf(signed);
}

// 処理が済むまで、processing_url を見る。確認のたびに、送った人の署名（NIP-98 の GET）を付ける。
// サーバーは、署名のない確認を 401 にする。202 は処理中、200（または 201）で url が出る
async function waitForUrl(processing, { fetchFn, sign, now, wait, pollMs, pollTries }) {
  for (let tries = 0; tries < pollTries; tries += 1) {
    await wait(pollMs);
    const authorization = await authorizationFor(sign, authTemplate({ url: processing, method: 'GET', now: now() }));
    const response = await request(fetchFn, processing, { headers: { Authorization: authorization }, referrerPolicy: 'no-referrer' });
    if (response.status === 202) continue;
    if (!response.ok) throw new UploadError(REASON_OF_STATUS[response.status] ?? 'failed');
    const url = urlOfResult(await readJson(response));
    if (!url) throw new UploadError('failed');
    return url;
  }
  throw new UploadError('timeout');
}

// 写真を送る。描き直す → SHA-256 → NIP-98 で署名 → 送る →（受け付けられたら）処理が済むまで待つ → URL。
// 道具（署名・通信・描き直し・待ち）は差し替えられる（テストで使う）
export async function uploadImage(file, deps = {}) {
  const {
    sign,
    fetchFn = globalThis.fetch,
    strip = stripImage,
    now = nowSeconds,
    wait = delay,
    pollMs = POLL_MS,
    pollTries = POLL_TRIES,
  } = deps;
  const { blob, type } = await strip(file);
  const payload = await sha256Hex(blob);
  const authorization = await authorizationFor(sign, authTemplate({ url: UPLOAD_URL, payload, now: now() }));
  const form = new FormData();
  // 元のファイル名は送らない（写真の撮った時刻や機種が、名前に入っていることがあるため）
  form.append('file', blob, type === 'image/png' ? 'photo.png' : 'photo.jpg');
  const response = await request(fetchFn, UPLOAD_URL, {
    method: 'POST',
    headers: { Authorization: authorization },
    body: form,
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new UploadError(REASON_OF_STATUS[response.status] ?? 'failed');
  const body = await readJson(response);
  const processing = typeof body?.processing_url === 'string' && isHttps(body.processing_url) ? body.processing_url : '';
  // 202 は、処理が済むまで URL を使わない（nip94_event に入っていても、まだ見られないことがある）
  if (response.status === 202 && processing) return waitForUrl(processing, { fetchFn, sign, now, wait, pollMs, pollTries });
  const url = urlOfResult(body);
  if (!url) throw new UploadError('failed');
  return url;
}
