// サインインのあとに開く場所。サインインしていないときに開かれた深い経路（連絡先からのメンション #/person/<公開鍵>/compose や、
// 1件の投稿 #/e/...）を覚えておき、サインインが済んだら受信ではなくそこを開く（issue #20、連絡先 #20）。
// 覚えるのは、このタブのあいだだけ（sessionStorage）。開いたら消す。経路として読めないものは使わない。
import { parseRoute } from './router.js';

const KEY = 'post.afterSignin';
const DEEP = ['person', 'note'];

function defaultStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

// サインインしていないときに開かれた経路を覚える。深い経路（人・投稿）だけ
export function rememberTarget(hash, storage = defaultStorage()) {
  if (!storage || !DEEP.includes(parseRoute(hash).name)) return;
  try {
    storage.setItem(KEY, String(hash));
  } catch {
    // 保存できないときは、受信を開く（今までと同じ）
  }
}

// サインインのあとに開く経路を取り出して消す。なければ受信
export function takeTarget(storage = defaultStorage(), fallback = '#/box/inbox') {
  if (!storage) return fallback;
  let hash = null;
  try {
    hash = storage.getItem(KEY);
    storage.removeItem(KEY);
  } catch {
    return fallback;
  }
  return hash && DEEP.includes(parseRoute(hash).name) ? hash : fallback;
}
