// #/ で始まるハッシュの経路。画面の深さは、戻る先が親かどうかを決めるために使う（向きは history.js が決める）。
//   #/welcome            初回の画面
//   #/mailboxes          メールボックス（いちばん上の親）
//   #/box/<箱>            受信・VIP・送信済み・下書き・予約・ブックマーク・ブロック
//   #/person/<公開鍵>     その人の投稿の一覧
//   #/person/<公開鍵>/compose  その人の投稿の一覧を開き、その人へのメンションを入れた新規ポストを開く（連絡先から。issue #20）
//   #/e/<nevent|note|16進>  1件の投稿を読む画面
//   #/keys               鍵とセキュリティ（アカウントの一覧から開く）
import { decodeEntity } from './bech32.js';
import { isHex64 } from './events.js';
import { BOX_IDS } from './model.js';

const DEPTH = { root: 0, welcome: 0, mailboxes: 0, box: 1, person: 2, note: 2, notFound: 1, keys: 1 };

function safeDecode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseRoute(hash) {
  const parts = String(hash || '')
    .replace(/^#/, '')
    .split('/')
    .filter(Boolean)
    .map(safeDecode);
  const [head, arg] = parts;
  if (parts.length === 0) return { name: 'root' };
  if (head === 'welcome' && parts.length === 1) return { name: 'welcome' };
  if (head === 'mailboxes' && parts.length === 1) return { name: 'mailboxes' };
  if (head === 'keys' && parts.length === 1) return { name: 'keys' };
  // ホーム画面のアプリの開始位置（manifest の start_url）。受信と同じ
  if (head === 'inbox' && parts.length === 1) return { name: 'box', box: 'inbox' };
  if (head === 'box' && parts.length === 2 && BOX_IDS.includes(arg)) return { name: 'box', box: arg };
  if (head === 'person' && parts.length === 2 && isHex64(arg)) return { name: 'person', pubkey: arg };
  if (head === 'person' && parts.length === 3 && isHex64(arg) && parts[2] === 'compose') return { name: 'person', pubkey: arg, compose: true };
  if (head === 'e' && parts.length === 2) {
    try {
      const entity = decodeEntity(arg);
      if (entity.type === 'npub' || entity.type === 'nprofile' || entity.type === 'naddr') return { name: 'notFound' };
      return { name: 'note', id: entity.hex };
    } catch {
      if (isHex64(arg)) return { name: 'note', id: arg };
      return { name: 'notFound' };
    }
  }
  return { name: 'notFound' };
}

export function directionBetween(from, to) {
  if (!from) return 'init';
  const a = DEPTH[from.name] ?? 0;
  const b = DEPTH[to.name] ?? 0;
  if (b > a) return 'forward';
  if (b < a) return 'back';
  return 'none';
}

// 一つ前の場所（from）が、今の場所（hash）より浅いか。戻るボタンは、そのときだけ履歴を戻る
export function isShallowerThan(from, hash) {
  if (!from) return false;
  return directionBetween(parseRoute(from), parseRoute(hash)) === 'forward';
}
