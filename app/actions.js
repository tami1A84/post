// 画面からの操作をまとめる。読み（同期・スレッド）、書き込み（投稿・リアクション・削除・ブックマーク・ブロック）、
// 端末だけの記録（既読・下書き・VIP・箱の並び・フィルター）。
// 書き込みの前には、ボタンを押した処理の中で鍵を使える状態にする（unlockForWrite。Safari の決まり）。
import { absorb, followsOf, fromRecord, getState, keepAuthor, mergeSaved, resetAccount, sanitizeEmojiUse, sanitizeZaps, toRecord, touch, update, MAX_DRAFTS } from './store.js';
import * as passkey from './passkey.js';
import { tellIfRefused } from './signer.js';
import { defaultStore, forgetCache, readCache, writeCache } from './cache.js';
import { forgetPictures } from './pictures.js';
import { forgetNwcUri } from './nwc-store.js';
import { fetchNotesByIds, fetchPerson, fetchThread, patchOf, syncAccount, threadUrls } from './sync.js';
import {
  HEART,
  KIND,
  buildArticleTemplate,
  buildDeletionTemplate,
  buildNoteTemplate,
  buildReactionTemplate,
  reasonText,
  writeBlocks,
  writeList,
  writeSigned,
  TEXT as WRITE_TEXT,
} from './write.js';
import { BlockBook } from './blocks.js';
import { publishEvent } from './publish.js';
import { queryRelays } from './relay.js';
import { retireLines } from './sockets.js';
import { parseRelayTags, readUrlsOf, relaysFor, writeUrlsOf } from './relay-list.js';
import { parentRefOf } from './nip10.js';
import { noteIdsOf } from './content.js';
import { neventFromHex, noteFromHex } from './bech32.js';
import { addressOf, isHex64, tagValues } from './events.js';
import { context, customEmojisOf, keysToRead, nameOf, placedBoxes, reactionKeyOf, reactionsTo, symbolOf, unnamedIn, unreadCount } from './model.js';
import { uploadImage, withPhoto } from './upload.js';
import { settleScheduled } from './schedule-flow.js';

const now = () => Math.floor(Date.now() / 1000);
const CACHE_WAIT_MS = 500;
let persistTimer = null;
// いまの鍵の、端末の保存。read になるまでは、保存に書かない（まだ読んでいない下書きや予約を、空で上書きしないため）。
// reading は、走っている読み込み。opened は、保存を待たずに画面を出したか。gone と unread は、読む前に消したものと、未読に戻したもの（store.js の mergeSaved）
let stored = null; // { pubkey, read, reading, opened, gone, unread }
let syncing = null; // 走っている同期：{ pubkey, controller, stale, promise }

const notice = (message) => update({ ui: { ...getState().ui, notice: message } });

// 一行の知らせを消す（main.js が数秒後に呼ぶ）
export function clearNotice() {
  notice('');
}

// 書き込み・読みの道具。テストでは、ネットワークと鍵を差し替える
export const deps = () => ({
  sign: (template) => passkey.signWithCurrentKey(template),
  publish: (event, urls) => publishEvent(event, urls),
  open: (payload) => passkey.openOwn(payload),
  seal: (text) => passkey.sealOwn(text),
  query: (urls, filters) => queryRelays(urls, filters),
  now,
});

// ボタンを押した処理の中で呼ぶ。失敗（取り消し）は、そのあとの署名の結果で伝える
export function unlockNow() {
  passkey.unlockForWrite().catch(() => {});
}

// 写真か動画を送る（Blossom）。送り先は、ご自身の一覧（kind:10063）を、ご自身のリレーから取って決める（一覧がなければ規定のサーバー）。
// 送るボタンを押した処理の中で鍵を使える状態にしてから、描き直して（動画は情報だけを消して）送る。URL を返す
// async にするのは、同期の失敗も拒否にして、送る画面で受け取れるようにするため（unlockNow は、押した処理の中で同期に呼ばれる）
export async function sendPhoto(file) {
  unlockNow();
  const s = getState();
  const { sign, query } = deps();
  const relays = [...readUrlsOf(s.relays), ...writeUrlsOf(s.relays)];
  return uploadImage(file, { sign, query, pubkey: s.me?.pubkey, relays });
}

// ---- 端末の保存 ----------------------------------------------------------------

export function saveSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    void saveNow();
  }, 400);
}

// 保存をまだ読めていなければ、先に読む（遅れているなら待ち、失敗していたなら読み直す）。読めなければ、書かない
export async function saveNow() {
  const mine = stored;
  if (!mine || getState().me?.pubkey !== mine.pubkey) return;
  clearTimeout(persistTimer);
  if (!mine.read && !(await readSaved(mine))) return;
  if (stored !== mine) return;
  await writeCache(mine.pubkey, toRecord(getState()), defaultStore());
}

// 端末の保存を読んで、画面に入れる。遅れて読めたときも、そのあいだの操作と、届いた投稿を残して合わせる。読めたら true
function readSaved(mine) {
  if (mine.read) return Promise.resolve(true);
  mine.reading ??= (async () => {
    const result = await readCache(mine.pubkey, defaultStore()).then((record) => ({ record }), () => null);
    // 押しているあいだは、一覧を組み直さない（setPressing）
    while (pressing && stored === mine) await new Promise((resolve) => setTimeout(resolve, PRESS_WAIT_MS));
    mine.reading = null;
    if (!result || stored !== mine) return false;
    if (result.record) mergeSaved(fromRecord(result.record, mine.pubkey), mine);
    mine.read = true;
    if (mine.opened) {
      setBadge();
      saveSoon(); // そのあいだの操作を、合わせた形で残す
      // 予約のその後は、同期の終わりに確かめる。もう終わっていれば、ここで確かめる
      if (!syncing) void settleScheduled();
    }
    return true;
  })();
  return mine.reading;
}

// 初回の同期のあとで一度だけ（platform.safari）。端末の保存を、容量が足りないときにも消されにくくする
function requestPersistentStorage() {
  try {
    navigator.storage?.persist?.()?.catch(() => {});
  } catch {
    // 対応していない端末では、何もしない
  }
}

// ---- ブロックの一覧（@twig のアプリで共通。blocks.js）------------------------------

// 暗号化された部分の人。中身が変わったときだけ、次に画面に触れたときに Face ID を1回求めて開く
const book = new BlockBook('post', (payload) => tellIfRefused(passkey.openOwn(payload)), () => {
  showBlocks();
  void loadBlockedNames();
});

function showBlocks() {
  update({ hiddenBlocks: [...book.list.hidden] });
  setBadge();
}

// ブロックの箱に出す名前
async function loadBlockedNames() {
  const s = getState();
  await loadNames(s.hiddenBlocks.filter((pubkey) => !s.profiles.has(pubkey)), readUrlsOf(s.relays));
}

// 投稿の本文が指す人と、返信先の人の名前（フォローもせず、投稿も届いていない人は、同期では読まないので、ここで読む）
async function loadMentionedNames(notes) {
  const s = getState();
  await loadNames(unnamedIn(s, notes), threadUrls(s.relays, null));
}

// 名前（kind:0）を読んで、端末に入れる
export async function loadNames(pubkeys, urls) {
  const s = getState();
  const authors = pubkeys.slice(0, 300);
  if (!authors.length) return;
  const { events } = await queryRelays(urls, [{ kinds: [0], authors }]).catch(() => ({ events: [] }));
  if (!events.length || getState().me?.pubkey !== s.me?.pubkey) return;
  absorb({ own: {}, notes: [], reactions: [], profiles: events, relayLists: [] });
  saveSoon();
}

// 新規ポストに「@npub1…」と書かれた人の名前。名前は、ご自身のリレーか、その人の書き込み用リレーのどちらかにあればよいので、両方を並べて読む
export async function loadName(pubkey) {
  const { me, profiles, relays } = getState();
  if (!me || me.pubkey === pubkey || profiles.has(pubkey)) return;
  await Promise.all([
    loadNames([pubkey], threadUrls(relays, null)),
    relaysFor(pubkey).then((list) => (list.source === 'fallback' ? undefined : loadNames([pubkey], list.write.slice(0, 3)))),
  ]).catch(() => {}); // 読めなければ、省略した Nostr ID のまま
}

// ---- アカウント ---------------------------------------------------------------

// 鍵が決まったときに呼ぶ。保存から先に出し（500ms まで待つ）、そのあとリレーから読み直す。
// 500ms より遅れた保存は、読めたところで画面に入れる
export async function startSession(pubkey) {
  if (getState().me?.pubkey !== pubkey) {
    resetAccount();
    stored = null;
  }
  stored ??= { pubkey, read: false, reading: null, opened: false, gone: new Set(), unread: new Set() };
  const mine = stored;
  update({ me: { pubkey }, sync: { status: 'idle', at: 0 } });
  const reading = readSaved(mine);
  await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, CACHE_WAIT_MS))]);
  if (stored !== mine) return;
  book.start(pubkey);
  showBlocks();
  setBadge();
  void refresh();
  mine.opened = true;
  // 読むのに失敗していたら、少しあとに読み直す（saveNow。そのあとも、保存するたびに読み直す）
  void reading.then((ok) => {
    if (!ok && stored === mine) saveSoon();
  });
}

// アカウントを外す。この端末の記録（受信・下書き・既読）は、その鍵の分を消す
export async function leaveAccount() {
  const pubkey = getState().me?.pubkey ?? null;
  stored = null; // 読んでいる途中の保存は、使わない
  clearTimeout(persistTimer);
  syncing?.controller.abort();
  syncing = null;
  if (pubkey) book.forget(pubkey);
  resetAccount();
  if (pubkey) await forgetCache(pubkey, defaultStore());
  await forgetPictures();
  // ウォレットの接続情報も、この端末から消す（ログアウトと削除のどちらでも。flow.signin）
  if (pubkey) forgetNwcUri(pubkey);
  clearBadge();
}

// ---- 読み ---------------------------------------------------------------------

// ブックマークした投稿の相手（端末にある投稿から）。読むたびに、その人の名前と写真を読み直す
function bookmarkedAuthorsOf(state) {
  const saved = new Set(tagValues(state.bookmarksEvent ?? { tags: [] }, 'e'));
  return [...state.notes.values()].filter((event) => saved.has(event.id)).map((event) => event.pubkey);
}

// フォローしている人のリレー（端末にある関係リストから。公開鍵 → { event, read, write }）
function listsOf(s) {
  return new Map([...s.relayLists].map(([pubkey, event]) => [pubkey, { event, ...parseRelayTags(event.tags) }]));
}

// 端末にある、確かめ済みのイベント（id → イベント）。同じものがまた届いたとき、署名を確かめ直さないため（stream.js）
function verifiedOf(s) {
  const own = [s.profile, s.followEvent, s.mutesEvent, s.bookmarksEvent, s.emojiEvent, s.relayEvent].filter(Boolean);
  const maps = [s.notes, s.articles, s.reactions, s.profiles, s.relayLists, s.emojiSets].flatMap((map) => [...map.values()]);
  return new Map([...own, ...maps].filter((event) => !s.pending.has(event.id)).map((event) => [event.id, event]));
}

const PART_FIRST_MS = 100; // 最初に届いた分を出すまで
const PART_GAP_MS = 1000; // そのあと、続けて届く分をまとめる間隔（一覧を何度も組み直さないため）
const PRESS_WAIT_MS = 300;
let pressing = false;
// 指やマウスで押しているあいだは、途中の分で一覧を組み直さない（押した行やスワイプが、手元で入れ替わらないように）
export function setPressing(value) {
  pressing = value;
}

// 読んでいる途中で画面が隠れたら、しるしを付ける。iOS は裏に回ると接続を切るので、戻ったら、待たずに読み直す（platform.safari）
export function noteHidden() {
  if (syncing) syncing.stale = true;
}

// 画面に戻ったとき：新しい接続で読み直す（隠れているあいだに切れた接続に、頼まないように）
export function noteShown() {
  retireLines();
  return refresh();
}

// 初めての同期で、最初に何かが読めたとき。ここより前のものは、既読として扱う
function startReading() {
  const { local } = getState();
  if (local.baseline !== 0) return;
  update({ local: { ...local, baseline: now() } });
  requestPersistentStorage();
}

// 同期：ご自身の情報、あなた宛て、フォローしている人の投稿を読む。届いた分から受信に出し、全部読み終わるまでは「読んでいます」のまま。
// 二重には走らせない（隠れているあいだに途中だったものと、別の鍵のものは、やめて読み直す）
export function refresh() {
  const s = getState();
  if (!s.me) return Promise.resolve();
  const pubkey = s.me.pubkey;
  if (syncing && !syncing.stale && syncing.pubkey === pubkey) return syncing.promise;
  syncing?.controller.abort();
  const mine = { pubkey, controller: new AbortController(), stale: false, promise: null };
  const { signal } = mine.controller;
  const current = () => !signal.aborted && getState().me?.pubkey === pubkey;
  syncing = mine;
  update({ sync: { ...s.sync, status: 'loading' } });

  // どこまで読んだか。その組の投稿を画面に入れてから、記録する（投稿より先に進めない。途中で閉じても、読んでいない分を飛ばさないように）
  let places = [];
  const keepPlaces = () => {
    for (const [key, place] of places) getState().places.set(key, place);
    places = [];
  };
  let parts = [];
  let partTimer = null;
  let shownAt = 0;
  const show = () => {
    partTimer = null;
    if (!current() || parts.length === 0) return;
    if (pressing) {
      partTimer = setTimeout(show, PRESS_WAIT_MS);
      return;
    }
    const events = parts;
    parts = [];
    shownAt = Date.now();
    startReading();
    absorb(patchOf(pubkey, events));
    keepPlaces();
    setBadge();
  };
  const onEvents = (events) => {
    parts.push(...events);
    partTimer ??= setTimeout(show, Math.max(PART_FIRST_MS, shownAt + PART_GAP_MS - Date.now()));
  };

  const onPlaces = (found) => {
    if (!current()) return;
    places.push(...found);
    if (parts.length === 0) keepPlaces();
  };

  mine.promise = (async () => {
    try {
      const patch = await syncAccount(pubkey, {
        knownIds: new Set(s.notes.keys()),
        bookmarkedAuthors: bookmarkedAuthorsOf(s),
        blocked: s.hiddenBlocks,
        saved: { relay: s.relayEvent, follow: s.followEvent, mutes: s.mutesEvent, bookmarks: s.bookmarksEvent, emoji: s.emojiEvent, lists: listsOf(s), places: new Map(s.places), named: new Set(s.profiles.keys()) },
        known: verifiedOf(s),
        // 本文が指す人と、返信先の人の名前（フォローもせず、投稿も届いていない人は、ここで読む）
        unnamed: (events) => unnamedIn(getState(), [...getState().notes.values(), ...events.filter((event) => event.kind === 1)]),
        onEvents,
        onPlaces,
        signal,
        now,
      });
      clearTimeout(partTimer);
      if (!current()) return;
      if (patch.reached === 0) {
        update({ sync: { status: 'error', at: getState().sync.at, emoji: 'failed' } });
        return;
      }
      startReading();
      absorb(patch);
      if (patch.own.mutes) book.take([patch.own.mutes]);
      update({ sync: { status: 'done', at: now(), emoji: patch.emojiOk ? 'ok' : 'failed' } });
      setBadge();
      saveSoon();
    } catch {
      if (current()) update({ sync: { status: 'error', at: getState().sync.at, emoji: 'failed' } });
    } finally {
      clearTimeout(partTimer);
      if (syncing === mine) syncing = null;
      // 予約した投稿が出たかを、読み直すたびに確かめる
      if (current()) void settleScheduled();
    }
  })();
  return mine.promise;
}

// 読む画面を開いたとき：その投稿の返信・リアクション、投稿そのもの、返信の先を読む（端末に入れる）
export async function loadThread(id) {
  const s = getState();
  const note = s.notes.get(id);
  const authorList = note ? parseRelayTags(s.relayLists.get(note.pubkey)?.tags ?? []) : null;
  // 投稿がまだ端末にないとき（リアクションの先が、最新の投稿の外にあるとき）は、ご自身の書き込み用リレーも読む
  const urls = note ? threadUrls(s.relays, authorList) : [...new Set([...threadUrls(s.relays, null), ...writeUrlsOf(s.relays)])];
  const thread = await fetchThread(id, { urls });
  let found = null;
  if (!note) {
    const direct = await fetchNotesByIds([id], { urls });
    found = direct.notes[0] ?? null;
  }
  const current = getState();
  const parentIds = note ? [parentRefOf(note).replyId].filter(Boolean) : [];
  const parents = parentIds.filter((parent) => !current.notes.has(parent));
  const parentFound = parents.length ? await fetchNotesByIds(parents, { urls }) : { notes: [] };
  // 本文が nostr: で指す投稿も、手元になければ読む（読めたら、読む画面で引用として本文の下に出る）
  const subject = note ?? found;
  const references = subject ? noteIdsOf(subject.content).filter((ref) => ref !== id && !current.notes.has(ref)) : [];
  const referenced = references.length ? await fetchNotesByIds(references, { urls }) : { notes: [] };
  const replyAuthors = [...new Set(thread.notes.map((event) => event.pubkey))].filter((pubkey) => !getState().profiles.has(pubkey));
  const names = replyAuthors.length ? await queryRelays(urls, [{ kinds: [0], authors: replyAuthors.slice(0, 200) }]) : { events: [] };
  const notes = [...thread.notes, ...(found ? [found] : []), ...parentFound.notes, ...referenced.notes];
  absorb({
    own: {},
    notes,
    reactions: thread.reactions,
    profiles: names.events,
    relayLists: [],
  });
  saveSoon();
  void loadMentionedNames(note ? [note, ...notes] : notes);
  return { found: Boolean(found || note) };
}

// 人の投稿の一覧を開いたとき：その人の投稿と名前を読む（端末に入れる）。どのリレーからも読めなければ false
export async function loadPerson(pubkey) {
  const s = getState();
  const me = s.me?.pubkey;
  keepAuthor(pubkey);
  try {
    const person = await fetchPerson(pubkey, { route: s.relays });
    if (getState().me?.pubkey !== me) return true;
    if (person.reached === 0) return false;
    absorb({ own: {}, notes: person.notes, reactions: [], profiles: person.profiles, relayLists: person.relayLists });
    saveSoon();
    void loadMentionedNames(person.notes);
    return true;
  } catch {
    return false;
  }
}

// ---- 既読・箱・絞り込み（端末だけ）-------------------------------------------------

function setLocal(patch) {
  const s = getState();
  update({ local: { ...s.local, ...patch } });
  saveSoon();
}

export function markRead(keys) {
  const s = getState();
  const read = new Set(s.local.read);
  let changed = false;
  for (const key of keys) {
    stored?.unread.delete(key);
    if (!read.has(key)) {
      read.add(key);
      changed = true;
    }
  }
  if (changed) setLocal({ read });
  setBadge();
}

export function markUnread(keys) {
  const s = getState();
  const read = new Set(s.local.read);
  for (const key of keys) {
    read.delete(key);
    if (stored && !stored.read) stored.unread.add(key);
  }
  setLocal({ read });
  setBadge();
}

// 読む画面を開いたら、その投稿と、その投稿へのリアクションを既読にする
export function markNoteRead(id) {
  const latest = reactionsTo(getState(), id)[0];
  markRead([id, ...(latest ? [`r:${id}:${latest.id}`] : [])]);
}

export function markAllRead(rows) {
  markRead(keysToRead(rows));
}

export function rememberBox(box) {
  if (getState().local.lastBox !== box) setLocal({ lastBox: box });
}

export function setFilter(filter) {
  setLocal({ filter });
}

export function setUnreadOnly(unreadOnly) {
  update({ ui: { ...getState().ui, unreadOnly } });
}

// フィルターのシートの条件（この画面を開いている間だけ）
export function setNarrow(key, on) {
  const s = getState();
  update({ ui: { ...s.ui, narrow: { ...s.ui.narrow, [key]: on } } });
}

// 表示オプション（端末に残す）：カテゴリを出すか（categories）、連絡先の写真を出すか（avatars）
export function setView(key, on) {
  setLocal({ view: { ...getState().local.view, [key]: on } });
}

// カスタム絵文字を選んだ回数（端末に残す）。よく使う順に並べるため。多いものから上限まで残す
export function noteEmojiUse(shortcode) {
  const use = getState().local.emojiUse;
  const count = Object.prototype.hasOwnProperty.call(use, shortcode) ? use[shortcode] : 0;
  setLocal({ emojiUse: sanitizeEmojiUse({ ...use, [shortcode]: count + 1 }) });
}

// ZAP の払いが済んだことを、端末に残す（投稿ごとの、送った sats の合計）。読む画面のリアクションの行に ₿ の数で出す。
// 払いが済まなかったもの（請求書をコピーしただけ）は残さない。残したものは、ログアウトと削除で消える（forgetCache）
export function recordZap(noteId, sats) {
  const zaps = getState().local.zaps ?? {};
  const total = (zaps[noteId] ?? 0) + sats;
  const next = { ...zaps };
  delete next[noteId]; // 後から送ったものを末尾に置く（上限を超えたとき、古いものから消すため）
  setLocal({ zaps: sanitizeZaps({ ...next, [noteId]: total }) });
}

export function setBoxVisible(id, visible) {
  if (id === 'inbox') return;
  const boxes = getState().local.boxes.map((box) => (box.id === id ? { ...box, visible } : box));
  setLocal({ boxes });
}

// 同じ並び（a は受信・VIP、b は残り）の中で一つ動かす
// 箱の並べ替え（つまみのドラッグ、上下キー）。組の中での新しい位置を渡す。受信は動かさない（placedBoxes）
export function placeBox(id, position) {
  const boxes = getState().local.boxes;
  const next = placedBoxes(boxes, id, position);
  if (next !== boxes) setLocal({ boxes: next });
}

export function toggleVip(pubkey) {
  const vip = getState().local.vip;
  setLocal({ vip: vip.includes(pubkey) ? vip.filter((value) => value !== pubkey) : [...vip, pubkey] });
}

// ---- 書き込み：投稿と返信 -----------------------------------------------------

const newId = () => Math.random().toString(36).slice(2, 10);

// 下書きを保存する。id があれば同じ下書きを書き換える（送れなかった投稿を、そのまま残す）
export function keepDraft(draft, message) {
  const s = getState();
  const item = {
    id: draft.id ?? newId(),
    text: draft.text,
    replyTo: draft.replyTo ?? null,
    quote: draft.quote ?? null,
    mentions: draft.mentions ?? [],
    photoUrl: draft.photoUrl ?? null, // 送り終わった写真の URL（送るとき、本文の末尾に付く。記事なら、見出しの写真）
    article: draft.article ?? null, // 記事なら { title, d }（newArticle）。公開した記事の直しなら、edit も付く（article-flow.js）。短い投稿なら null
    updated: now(),
  };
  const drafts = [item, ...s.local.drafts.filter((value) => value.id !== item.id)].slice(0, MAX_DRAFTS);
  update({ local: { ...s.local, drafts }, ui: { ...s.ui, notice: message } });
  saveSoon();
  return item.id;
}

export function discardDraft(id) {
  discardDrafts([id]);
}

// 選んだ下書きだけを消す（確かめているあいだに増えた下書きは、残す）
export function discardDrafts(ids) {
  const s = getState();
  setLocal({ drafts: s.local.drafts.filter((draft) => !ids.includes(draft.id)) });
}

// その人へのメンションを入れた新規ポスト（人の投稿の一覧の ✎ と、連絡先からの #/person/<公開鍵>/compose）。
// 本文は「@名前 」で始まり、送るときに nostr:npub… と p タグになる（write.js の resolveMentions）
export function openMention(pubkey) {
  if (!isHex64(pubkey)) return openCompose();
  const name = nameOf(getState(), pubkey);
  openCompose({ text: `@${name} `, mentions: [{ name, pubkey }] });
}

// 新規ポストのシート（開く）。text と mentions は、下書きを開くとき・返信の引用を入れるとき。photoUrl は、下書きに残した写真。article は、記事の下書き
export function openCompose({ replyTo = null, quote = null, text = '', mentions = [], draftId = null, photoUrl = null, article = null } = {}) {
  update({ ui: { ...getState().ui, sheet: null, notice: '', compose: { replyTo, quote, text, mentions, draftId, photoUrl, article, token: newId() } } });
}

export function closeCompose() {
  update({ ui: { ...getState().ui, compose: null } });
}

// 書きかけから、投稿（kind:1）の形を作る。at は投稿の時刻（すぐ送るときは今、予約なら送る時刻）
export function noteTemplateOf(draft, at) {
  // 送り終わった写真があれば、その URL を本文の末尾に一行で付ける（欄には URL の文字を出さないので、送るときに付ける）
  const text = draft.photoUrl ? withPhoto(draft.text ?? '', draft.photoUrl) : draft.text;
  // カスタム絵文字は、送るときの一覧で :名前: に emoji タグを付ける（一覧にない名前は文字のまま）
  return buildNoteTemplate({ text, replyTo: draft.replyTo, quote: draft.quote, mentions: draft.mentions, emojis: customEmojisOf(getState()), now: at });
}

// 送る。公開の確認は出さない（オーナーの決定、2026-12-20）。オフラインのときは下書きに残し、勝手に送らない
export function sendPost(draft) {
  const s = getState();
  const me = s.me?.pubkey;
  if (!me) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    closeCompose();
    keepDraft({ ...draft, id: draft.draftId }, 'オフラインのため、下書きに残しました。つながったら、下書きから送れます。');
    return;
  }
  const template = noteTemplateOf(draft, now());
  if (!template) {
    notice(WRITE_TEXT.empty);
    return;
  }
  unlockNow();
  const tempId = `pending:${newId()}`;
  const placeholder = { id: tempId, pubkey: me, created_at: template.created_at, kind: 1, tags: template.tags, content: template.content, sig: '' };
  s.notes.set(tempId, placeholder);
  s.pending.set(tempId, true);
  closeCompose();
  touch();
  void writeSigned({ template, author: me, urls: writeUrlsOf(s.relays) }, deps()).then((result) => {
    const current = getState();
    current.notes.delete(tempId);
    current.pending.delete(tempId);
    if (result.ok) {
      current.notes.set(result.event.id, result.event);
      // 下書きから送ったときは、その下書きを消す
      const drafts = draft.draftId ? current.local.drafts.filter((item) => item.id !== draft.draftId) : current.local.drafts;
      update({ local: { ...current.local, drafts } });
      saveSoon();
      touch();
      return;
    }
    keepDraft({ id: draft.draftId, text: draft.text, replyTo: draft.replyTo, quote: draft.quote, mentions: draft.mentions, photoUrl: draft.photoUrl }, `${reasonText(result)}。下書きに残してあります。`);
    touch();
  });
}

// 書きはじめる記事。d は記事の住所で、下書きに残し、送り直しても同じものを使う（同じ記事が二つ出ないように）。
// 前に書いた記事を置き換えないように、毎回ちがう値にする
export function newArticle() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return { title: '', d: [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
}

// 記事（kind:30023）を送る。流れは投稿（sendPost）と同じ：すぐに閉じて送信済みに「送信中」で出し、送れなければ下書きに戻す
export function sendArticle(draft) {
  const s = getState();
  const me = s.me?.pubkey;
  if (!me) return undefined;
  const { text, mentions, photoUrl, article } = draft;
  const keep = (message) => keepDraft({ id: draft.draftId, text, mentions, photoUrl, article }, message);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    closeCompose();
    keep('オフラインのため、下書きに残しました。つながったら、下書きから送れます。');
    return undefined;
  }
  const template = buildArticleTemplate({ title: article.title, text, image: photoUrl, identifier: article.d, mentions, now: now() });
  if (!template) {
    notice(WRITE_TEXT['empty-article']);
    return undefined;
  }
  unlockNow();
  const tempId = `pending:${newId()}`;
  s.articles.set(tempId, { ...template, id: tempId, pubkey: me, sig: '' });
  s.pending.set(tempId, true);
  closeCompose();
  touch();
  return writeSigned({ template, author: me, urls: writeUrlsOf(s.relays) }, deps()).then((result) => {
    s.articles.delete(tempId);
    s.pending.delete(tempId);
    if (getState().me?.pubkey !== me) return;
    if (!result.ok) {
      keep(`${reasonText(result)}。下書きに残してあります。`);
      return;
    }
    const current = getState();
    current.articles.set(addressOf(result.event), result.event);
    if (draft.draftId) discardDraft(draft.draftId);
    notice('記事を公開しました。「送信済み」から開けます。');
  });
}

// 返信の先（NIP-10 のタグを作るのに使う最小限の形）
export function parentOf(event) {
  return { id: event.id, pubkey: event.pubkey, tags: event.tags };
}

// ---- 書き込み：リアクション・取り消し・削除 ------------------------------------

// 消したものを、画面から外す。保存をまだ読んでいなければ、読めたときに戻らないように覚えておく
function forgetEvent(name, id) {
  getState()[name].delete(id);
  if (stored && !stored.read) stored.gone.add(id);
}

function setReactionPending(id, value) {
  const s = getState();
  const pending = new Map(s.ui.reactionPending);
  if (value === undefined) pending.delete(id);
  else pending.set(id, value);
  update({ ui: { ...s.ui, reactionPending: pending } });
}

// 押すとすぐに塗る（楽観的な更新）。失敗したら塗りを戻し、理由を書く。同じ絵文字をもう一度押すと取り消す。
// カスタム絵文字（emoji）は、content を :名前: にして送る（NIP-30）。同じ名前かどうかは、集計の鍵で比べる
export function react(targetId, content = HEART, emoji = null) {
  const s = getState();
  const me = s.me?.pubkey;
  const target = s.notes.get(targetId);
  if (!me || !target) {
    notice('投稿を読めなかったので、リアクションできませんでした。開き直してください');
    return undefined;
  }
  const mine = reactionsTo(s, targetId).find((event) => event.pubkey === me) ?? null;
  const key = emoji ? `:${emoji.shortcode}:` : symbolOf(content);
  const removing = mine !== null && reactionKeyOf(mine) === key;
  if (emoji && !removing) noteEmojiUse(emoji.shortcode);
  setReactionPending(targetId, removing ? null : content);
  unlockNow();
  return (async () => {
    try {
      const urls = writeUrlsOf(getState().relays);
      if (mine) {
        const removed = await writeSigned({ template: buildDeletionTemplate({ ids: [mine.id], kinds: [KIND.reaction], now: now() }), author: me, urls }, deps());
        if (!removed.ok) throw removed;
        forgetEvent('reactions', mine.id);
      }
      if (!removing) {
        const template = buildReactionTemplate({ target, content, emoji, now: now() });
        const sent = await writeSigned({ template, author: me, urls }, deps());
        if (!sent.ok) throw sent;
        getState().reactions.set(sent.event.id, sent.event);
      }
      saveSoon();
    } catch (failure) {
      notice(failure?.reason ? `${reasonText(failure)}` : WRITE_TEXT.failed);
    } finally {
      setReactionPending(targetId, undefined);
      touch();
    }
  })();
}

// 削除の依頼（ご自身の投稿だけ）。確認を経てから送る。リレーによっては残ることがある（画面で伝える）
export function deleteNote(id) {
  const s = getState();
  const me = s.me?.pubkey;
  const note = s.notes.get(id);
  if (!me || !note || note.pubkey !== me) return undefined;
  unlockNow();
  return writeSigned({ template: buildDeletionTemplate({ ids: [id], kinds: [KIND.note], now: now() }), author: me, urls: writeUrlsOf(s.relays) }, deps()).then(
    (result) => {
      if (!result.ok) return notice(reasonText(result));
      forgetEvent('notes', id);
      saveSoon();
      touch();
      return undefined;
    },
  );
}

// ---- 書き込み：ブックマーク・フォロー・ブロック（一覧の差分）--------------------------

function setListEvent(kind, event) {
  if (kind === KIND.follows) update({ followEvent: event, follows: followsOf(event) });
  else update({ bookmarksEvent: event });
}

// 一覧の読み先と送り先。フォローとブロックは、消すと取り返せないので、書くたびにご自身のリレーの一覧を取り直す
async function listTargets(kind, s) {
  if (kind === KIND.bookmarks) return { urls: writeUrlsOf(s.relays) };
  const fresh = await relaysFor(s.me.pubkey, { careful: true });
  const route = fresh.source === 'fallback' && s.relays.write.length ? s.relays : fresh;
  const urls = writeUrlsOf(route);
  return {
    urls,
    readUrls: [...new Set([...urls, ...readUrlsOf(route)])],
    known: kind === KIND.blocks ? s.mutesEvent : s.followEvent,
    // 読み終わって0人のときだけ、最初の一覧を作れる。それ以外は、読み直して見つからなければ書かない（連絡先アプリと同じ）
    expectExisting: !(s.sync.status === 'done' && s.follows.size === 0),
  };
}

// 一覧を変える。2人以上減る・0になるときは、確認のシートを出す（write.js の planListChange）
export function changeList({ kind, add = [], remove = [], confirmed = false }) {
  const s = getState();
  const me = s.me?.pubkey;
  if (!me) return undefined;
  unlockNow();
  return listTargets(kind, s).then((targets) => writeList({ kind, author: me, ...targets, add, remove, confirmed }, deps())).then((result) => {
    if (getState().me?.pubkey !== me) return;
    if (result.reason === 'confirm') {
      update({ ui: { ...getState().ui, sheet: { kind: 'confirm-list', listKind: kind, add, remove, before: result.before, after: result.after } } });
      return;
    }
    if (!result.ok) {
      notice(reasonText(result));
      return;
    }
    // 変えるところがなかったときも、読み直した一覧を画面に入れる（ほかの端末でフォローしていたときなど）
    const event = result.changed ? result.event : result.latest;
    if (event) {
      setListEvent(kind, event);
      saveSoon();
    }
    if (result.created && kind === KIND.follows) notice('フォローしている人の一覧は公開されます');
    touch();
  });
}

const hexTagsOf = (event, name) => (event ? tagValues(event, name).filter(isHex64) : []);

export function isBookmarked(id) {
  return hexTagsOf(getState().bookmarksEvent, 'e').includes(id);
}

export function toggleBookmark(id) {
  const current = isBookmarked(id);
  return changeList({ kind: KIND.bookmarks, add: current ? [] : [id], remove: current ? [id] : [] });
}

export function isBlocked(pubkey) {
  return context(getState()).blocks.has(pubkey);
}

// ブロックする・解除する。@twig のどのアプリでも同じ人が隠れる
export async function setBlocked(pubkey, blocked) {
  const s = getState();
  const me = s.me?.pubkey;
  if (!me || !isHex64(pubkey) || pubkey === me) return;
  unlockNow();
  const { urls, readUrls, known } = await listTargets(KIND.blocks, s);
  const result = await writeBlocks({ author: me, urls, readUrls, known, add: blocked ? [pubkey] : [], remove: blocked ? [] : [pubkey] }, deps());
  if (getState().me?.pubkey !== me) return;
  if (!result.ok) {
    notice(reasonText(result));
    return;
  }
  const event = result.changed ? result.event : result.latest;
  if (event) {
    update({ mutesEvent: event });
    book.wrote(event, result.plain);
    showBlocks();
    saveSoon();
  }
}

export function setFollowing(pubkey, follow) {
  if (!isHex64(pubkey) || pubkey === getState().me?.pubkey) return Promise.resolve();
  return changeList({ kind: KIND.follows, add: follow ? [pubkey] : [], remove: follow ? [] : [pubkey] });
}

// ---- 共有とコピー（ボタンを押したときだけ）-----------------------------------------

export async function copyText(text, done = 'コピーしました') {
  try {
    await navigator.clipboard.writeText(text);
    notice(done);
  } catch {
    notice('コピーできませんでした。文字を長押しして選んでください');
  }
}

export function nostrRefOf(id, author) {
  try {
    return `nostr:${neventFromHex(id, { author, kind: KIND.note })}`;
  } catch {
    return `nostr:${noteFromHex(id)}`;
  }
}

export async function shareNote(id, author) {
  const text = nostrRefOf(id, author);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text });
    } catch {
      // 取り消されたときは、何もしない
    }
    return;
  }
  await copyText(text);
}

// ---- バッジ（ホーム画面のアイコン）------------------------------------------------

// あなた宛ての未読の数（受信の件数と同じ）。対応していない端末では何もしない
export function setBadge() {
  if (typeof navigator === 'undefined' || typeof navigator.setAppBadge !== 'function') return;
  const count = unreadCount(getState());
  const call = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge?.();
  Promise.resolve(call).catch(() => {});
}

export function clearBadge() {
  if (typeof navigator === 'undefined') return;
  Promise.resolve(navigator.clearAppBadge?.()).catch(() => {});
}
