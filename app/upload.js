// 写真の添付（Blossom）。送る前に、写真を描き直して、位置情報などの EXIF を消す。
// 送り先は、ご自身の kind:10063（BUD-03 のサーバー一覧。server タグの並び）。リレーから取り、並びの先頭から試す。
// 認証は kind:24242（BUD-02。t は upload、x は写真の SHA-256、expiration）。送信は PUT /upload（本文は写真のバイト列）。
// 返事（blob descriptor）の sha256 が送った写真と合い、url が https なら、その url を使う。処理の待ちはない。
// 鍵は、ボタンを押した処理の中で使えるようにしてから署名する（actions.js の sendPhoto。Safari の決まり）。
import { isHex64, isValidEvent, newest } from './events.js';
import { queryRelays } from './relay.js';

// ご自身のサーバー一覧（BUD-03）と、送るときの認証（BUD-02）の kind
export const SERVER_LIST_KIND = 10063;
export const UPLOAD_AUTH_KIND = 24242;
// 選べる写真。iPhone の写真は、JPEG に換えられて渡ることが多い。読めないものは、描き直すときに止める
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
// 描き直すときの、長い辺の上限（大きすぎる写真を送らない。キャンバスの大きさの限りにも合う）
export const MAX_SIDE = 2048;
// 試す送り先の上限（一覧の先頭から。ひとつでも受け付けられたら、そこで終わる）
export const MAX_SERVERS = 5;
// 一覧がないときに使う規定のサーバー（オーナーの指定）
export const DEFAULT_SERVER = 'https://blossoml3001.site';
// 認証の有効時間（秒）。送り終わるまでの余裕だけ付ける
const AUTH_SECONDS = 300;

// 送れなかった理由。文言は uploadErrorText で出す
export class UploadError extends Error {
  constructor(code, reason = '') {
    super(code);
    this.name = 'UploadError';
    this.code = code;
    // サーバーが X-Reason で返した理由（BUD-01）。他人が書いた文なので、文字として出すだけにする
    this.reason = reason;
  }
}

// X-Reason を1行・短くして取る（制御文字は外す）
const reasonOf = (response) => {
  const raw = response?.headers?.get?.('X-Reason') ?? '';
  // eslint-disable-next-line no-control-regex
  const line = String(raw).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

const REASON_OF_STATUS = { 401: 'auth', 402: 'payment', 403: 'refused', 413: 'size', 429: 'busy' };

const TEXT = Object.freeze({
  auth: '署名を確かめてもらえませんでした。もう一度、送ってください。',
  payment: 'このサーバーでは、写真を送るのに支払いが必要です。写真は添えられません。',
  refused: 'このサーバーが、この鍵からの写真を受け付けませんでした。',
  size: '写真が大きすぎます。小さくして、もう一度送ってください。',
  busy: '送りすぎです。少し待ってから、もう一度送ってください。',
  network: '写真を送れませんでした。電波を確かめて、もう一度送ってください。',
  read: 'この写真は読めませんでした。ほかの写真を選んでください。',
  mismatch: '写真を送れませんでした。サーバーが置いた写真を、送った写真と確かめられませんでした。',
});
const FAILED_TEXT = '写真を送れませんでした。もう一度送ってください。';

// 文言。理由の決まっていない失敗で、サーバーが理由を返したときは、その理由を添える（原因を確かめるため）
export const uploadErrorText = (error) => {
  const text = TEXT[error?.code];
  if (text) return text;
  const reason = typeof error?.reason === 'string' ? error.reason : '';
  return reason ? `写真を送れませんでした（サーバーの返事：${reason}）。もう一度送ってください。` : FAILED_TEXT;
};

const isHttps = (value) => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

// サーバーの URL（https だけ。末尾のスラッシュは外す）。だめなら null
const serverOf = (value) => {
  if (typeof value !== 'string' || value.length > 256) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.host || url.username || url.password) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
};

// 送り先の URL（BUD-02 の /upload）
export const uploadUrlOf = (server) => `${server}/upload`;

// kind:10063 の server タグを、並びのとおりに取る（https だけ。同じものは一つにする）
export function serversOf(event) {
  const servers = [];
  for (const tag of event?.tags ?? []) {
    if (!Array.isArray(tag) || tag[0] !== 'server') continue;
    const server = serverOf(tag[1]);
    if (server && !servers.includes(server)) servers.push(server);
  }
  return servers;
}

// 作者と種類が合い、形・id・署名が正しいものの中で最新の一覧を使う。ひとつもなければ空の配列
export function latestServerList(events, pubkey) {
  if (!isHex64(pubkey)) return [];
  const best = newest(
    (events ?? []).filter((event) => event?.kind === SERVER_LIST_KIND && event.pubkey === pubkey && isValidEvent(event)),
  );
  return best ? serversOf(best) : [];
}

// ご自身のリレーに REQ を送り、サーバーの一覧を取る。取れなければ空の配列
export async function fetchServerList(pubkey, { relays = [], query = queryRelays } = {}) {
  if (!isHex64(pubkey)) return [];
  const { events } = await query(relays, [{ kinds: [SERVER_LIST_KIND], authors: [pubkey] }]);
  return latestServerList(events, pubkey);
}

// 返事の nip94 にある、元の写真の SHA-256（["ox", <hash>]）。写真を描き直して置くサーバー
// （WebP に換えるなど）は、descriptor の sha256 が置いた後のものになり、元の写真のものは ox に入る
const originalHashOf = (body) => {
  const tags = Array.isArray(body?.nip94) ? body.nip94 : Array.isArray(body?.nip94?.tags) ? body.nip94.tags : [];
  const ox = tags.find((tag) => Array.isArray(tag) && tag[0] === 'ox');
  return typeof ox?.[1] === 'string' ? ox[1].toLowerCase() : null;
};

// 送り終わった写真の URL（blob descriptor の url）。https のものだけ使う。
// 送った写真の sha256 と合うもの、または写真を描き直したサーバーが元の写真の sha256（nip94 の ox）を返したものを受け付ける
export function urlOfDescriptor(body, sha256) {
  const sameBlob = body?.sha256 === sha256;
  const converted = !sameBlob && originalHashOf(body) === sha256;
  if (!sameBlob && !converted) return null;
  const url = body?.url;
  return typeof url === 'string' && isHttps(url) ? url : null;
}

// 本文の末尾に、写真の URL を一行で足す（本文が空なら、URL だけ）
export function withPhoto(text, url) {
  const head = text.replace(/\s+$/, '');
  return head === '' ? url : `${head}\n${url}`;
}

// 認証のイベントの下書き（BUD-02）。t は upload、x は写真の SHA-256、expiration は有効な期限
export function authTemplate({ sha256, now }) {
  return {
    kind: UPLOAD_AUTH_KIND,
    created_at: now,
    tags: [
      ['t', 'upload'],
      ['x', sha256],
      ['expiration', String(now + AUTH_SECONDS)],
    ],
    content: 'Upload photo',
  };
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

// 1つの送り先へ送る（PUT /upload）。受け付けられたら、写真の URL を返す
async function putTo(server, { blob, type, sha256, authorization, fetchFn }) {
  const response = await request(fetchFn, uploadUrlOf(server), {
    method: 'PUT',
    headers: { Authorization: authorization, 'Content-Type': type },
    body: blob,
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new UploadError(REASON_OF_STATUS[response.status] ?? 'failed', reasonOf(response));
  const url = urlOfDescriptor(await readJson(response), sha256);
  if (!url) throw new UploadError('mismatch');
  return url;
}

// 写真を送る。描き直す → SHA-256 → ご自身のサーバー一覧（kind:10063）を取る → 署名（kind:24242）→
// 一覧の先頭から PUT する（受け付けられたら、その URL）。一覧がなければ規定のサーバー（DEFAULT_SERVER）。
// どこも受け付けなければ、最後の理由を返す。
// 道具（署名・通信・描き直し・一覧の取得）は差し替えられる（テストで使う）
export async function uploadImage(file, deps = {}) {
  const {
    sign,
    pubkey,
    relays = [],
    fetchFn = globalThis.fetch,
    strip = stripImage,
    query = queryRelays,
    now = nowSeconds,
  } = deps;
  const { blob, type } = await strip(file);
  const sha256 = await sha256Hex(blob);
  const listed = await fetchServerList(pubkey, { relays, query });
  const servers = (listed.length ? listed : [DEFAULT_SERVER]).slice(0, MAX_SERVERS);
  const authorization = await authorizationFor(sign, authTemplate({ sha256, now: now() }));
  let lastError = new UploadError('failed');
  for (const server of servers) {
    try {
      return await putTo(server, { blob, type, sha256, authorization, fetchFn });
    } catch (error) {
      lastError = error instanceof UploadError ? error : new UploadError('failed');
    }
  }
  throw lastError;
}
