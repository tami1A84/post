// ウォレット（NWC）の接続情報を、この端末にだけ保存する（オーナーの決定、2026-12-20。ポストでも同じ、2026-12-21）。
// 接続情報は秘密を含むので、リレーにも、プロフィール（kind:0）にも入れない。ログアウトと、この端末からの削除で消す（actions.js の leaveAccount）。
// 画面に出すのは、つながっているかと、ウォレットのリレーのホスト名だけ。秘密も、接続情報の文字列も出さない。
import { NwcError, parseNwcUri } from './nwc.js';

const KEY_PREFIX = 'post.nwc.';

// 保存先。テストでは別の入れ物を渡す（既定は、この端末の localStorage）
function defaultStorage() {
  return globalThis.localStorage;
}

function keyFor(pubkey) {
  return `${KEY_PREFIX}${pubkey}`;
}

// 接続情報を保存する。形が合わなければ NwcError('invalid-uri') で、何も保存しない。保存できなければ 'save-failed'
export function saveNwcUri(pubkey, raw, storage = defaultStorage()) {
  const text = String(raw ?? '').trim();
  if (!parseNwcUri(text)) throw new NwcError('invalid-uri');
  try {
    storage.setItem(keyFor(pubkey), text);
  } catch {
    throw new NwcError('save-failed');
  }
}

// 保存された接続情報（そのままの文字列）。無い・形が壊れているときは null
export function loadNwcUri(pubkey, storage = defaultStorage()) {
  let text = null;
  try {
    text = storage.getItem(keyFor(pubkey));
  } catch {
    return null;
  }
  return typeof text === 'string' && parseNwcUri(text) ? text : null;
}

// この端末から接続を外す。消せなくても、呼び出し側の流れは止めない
export function forgetNwcUri(pubkey, storage = defaultStorage()) {
  try {
    storage.removeItem(keyFor(pubkey));
  } catch {
    // 次に開いたときに、もう一度消す（ログアウトや削除の流れは、ここで止めない）
  }
}

// 画面に出す状態。接続のあるなしと、ウォレットのリレーのホスト名だけ（秘密は入れない）
export function nwcStatus(pubkey, storage = defaultStorage()) {
  const text = loadNwcUri(pubkey, storage);
  if (text === null) return { connected: false, host: null };
  const connection = parseNwcUri(text);
  return { connected: true, host: new URL(connection.relays[0]).host };
}
