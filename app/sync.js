// 同期（ローカルファースト）。保存した内容を先に出し、リレーから新しい分を後から足す。
// 読みは REQ と CLOSE だけ（relay.js）。受け取ったものは、そこで形・id・署名を確かめてある。
// 送る先は決めない（書き込みは write.js）。ここは読むだけ。
import { addressOf, isHex64, lastTagValue, newest, parseAddress, tagValues } from './events.js';
import { queryRelays, normalizeRelayUrl } from './relay.js';
import { FALLBACK_RELAY, fetchRelayListsFor, readUrlsOf, relaysFor, writeUrlsOf } from './relay-list.js';

const NOTE_WINDOW_SECONDS = 14 * 86400; // フォローしている人の投稿は、直近14日を読む
const MAX_FOLLOWS = 1000;
const PERSON_NOTES = 50;
const MAX_RELAY_GROUPS = 12;
const WRITE_RELAYS_PER_AUTHOR = 3;
const CHUNK = 120;
const MAX_MENTION_AUTHORS = 500;
const MAX_SAVED_AUTHORS = 500;
const MAX_EMOJI_SET_REFS = 100; // カスタム絵文字の一覧が指すセットは、一覧の a タグから、この数まで読む（絵文字アプリと同じ）

const unique = (values) => [...new Set(values)];
const pick = (events, kind, author) => newest(events.filter((event) => event.kind === kind && event.pubkey === author));

// フォローしている人の投稿を、その人の書き込み用リレーごとにまとめる。上位のリレーだけを使い、残りの人は yabu.me で読む
export function groupFollowsByRelay(follows, lists) {
  const groups = new Map();
  for (const pubkey of follows) {
    const list = lists.get(pubkey);
    const urls = (list?.write ?? []).slice(0, WRITE_RELAYS_PER_AUTHOR);
    for (const url of urls.length ? urls : [FALLBACK_RELAY]) {
      if (!groups.has(url)) groups.set(url, new Set());
      groups.get(url).add(pubkey);
    }
  }
  const ranked = [...groups.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, MAX_RELAY_GROUPS);
  const out = new Map(ranked.map(([url, set]) => [url, [...set]]));
  const covered = new Set(ranked.flatMap(([, set]) => [...set]));
  const rest = follows.filter((pubkey) => !covered.has(pubkey));
  if (rest.length) out.set(FALLBACK_RELAY, unique([...(out.get(FALLBACK_RELAY) ?? []), ...rest]));
  return out;
}

// 一回の同期。戻り値の reached は、返事をくれたリレーの数（0 なら、どこからも読めなかった）。
// blocked は、ブロックの一覧の暗号化された部分の人（名前を読むため）。
// bookmarkedAuthors は、ブックマークした投稿のうち端末にあるものの書いた人（その人の名前と写真を読み直す）
export async function syncAccount(me, { knownIds = new Set(), bookmarkedAuthors = [], blocked = [], now = () => Math.floor(Date.now() / 1000), query = queryRelays, relays = relaysFor, relayLists = fetchRelayListsFor } = {}) {
  const own = await relays(me);
  const readUrls = readUrlsOf(own);
  const ownUrls = unique([...readUrls, ...writeUrlsOf(own)]);

  const [mine, addressed] = await Promise.all([
    query(ownUrls, [{ kinds: [0, 3, 10000, 10003, 10030], authors: [me] }, { kinds: [1], authors: [me], limit: 200 }]),
    query(readUrls, [{ kinds: [1, 7], '#p': [me], limit: 300 }]),
  ]);
  const follow = pick(mine.events, 3, me);
  const follows = unique(tagValues(follow ?? { tags: [] }, 'p').filter(isHex64)).slice(0, MAX_FOLLOWS);
  const bookmarks = pick(mine.events, 10003, me);
  const mutes = pick(mine.events, 10000, me);
  // カスタム絵文字の一覧（kind:10030）が指すセット（a タグ：30030:公開鍵:d）。指されたものだけを読む
  const emoji = pick(mine.events, 10030, me);
  const setRefs = tagValues(emoji ?? { tags: [] }, 'a')
    .map(parseAddress)
    .filter((ref) => ref?.kind === 30030)
    .slice(0, MAX_EMOJI_SET_REFS);
  // セットは、書いた人の書き込み用リレーにある。ご自身のセットは、ご自身の読みと書きのリレー（絵文字アプリは書き込み用へ送る）、
  // ほかの人のセットは、その人の書き込み用リレー（上位のものだけ）からも読む
  const setAuthors = unique(setRefs.map((ref) => ref.pubkey));
  const otherSetAuthors = setAuthors.filter((pubkey) => pubkey !== me);
  const setAuthorLists = otherSetAuthors.length ? await relayLists(otherSetAuthors) : new Map();
  const setUrls = unique([
    ...ownUrls,
    ...otherSetAuthors.flatMap((pubkey) => writeUrlsOf({ write: (setAuthorLists.get(pubkey)?.write ?? []).slice(0, WRITE_RELAYS_PER_AUTHOR) })),
  ]);
  // 書いた人ごとに条件を分ける（書いた人と d の掛け合わせで、ほかの人の同じ名前のセットまで読んで、件数の上限を使わないように）
  const setFilters = setAuthors.map((pubkey) => ({ kinds: [30030], authors: [pubkey], '#d': unique(setRefs.filter((ref) => ref.pubkey === pubkey).map((ref) => ref.d)) }));
  const setResult = setRefs.length ? await query(setUrls, setFilters) : { events: [], reached: 0 };
  const wantedSets = new Set(setRefs.map((ref) => `30030:${ref.pubkey}:${ref.d}`));
  const emojiSets = setResult.events.filter((event) => event.kind === 30030 && wantedSets.has(addressOf(event)));
  // カスタム絵文字を読めたか：ご自身の読み先（一覧）と、一覧が指すセットに、返事があったか。読めなければ、画面から読み直せる
  const emojiOk = mine.reached > 0 && (setRefs.length === 0 || setResult.reached > 0);

  const lists = await relayLists(follows);
  const jobs = [];
  for (const [url, authors] of groupFollowsByRelay(follows, lists)) {
    for (let i = 0; i < authors.length; i += CHUNK) {
      const chunk = authors.slice(i, i + CHUNK);
      jobs.push(
        query([url], [
          { kinds: [1], authors: chunk, since: now() - NOTE_WINDOW_SECONDS, limit: 500 },
          { kinds: [0], authors: chunk },
        ]),
      );
    }
  }
  const followResults = await Promise.all(jobs);
  const followReached = followResults.reduce((sum, result) => sum + result.reached, 0);

  // 保存していない、ブックマークの投稿だけを取りに行く
  const missingIds = tagValues(bookmarks ?? { tags: [] }, 'e').filter((id) => isHex64(id) && !knownIds.has(id));
  const bookmarked = missingIds.length
    ? await query(unique([...readUrls, FALLBACK_RELAY]), [{ ids: missingIds.slice(0, 200), kinds: [1] }])
    : { events: [], reached: 0 };

  // ブックマークした投稿の相手の名前と写真（kind:0）。フォローしていない人でも、保存の一覧に名前と写真を出すため。
  // 端末にある投稿の相手も読み直す（前の同期で読めなかった人も、次の同期で取れる）
  const savedAuthors = unique([...bookmarkedAuthors, ...bookmarked.events.map((event) => event.pubkey)])
    .filter((pubkey) => isHex64(pubkey) && pubkey !== me)
    .slice(0, MAX_SAVED_AUTHORS);
  const saved = savedAuthors.length
    ? await query(unique([...readUrls, FALLBACK_RELAY]), [{ kinds: [0], authors: savedAuthors }])
    : { events: [], reached: 0 };

  // 受信に出てくる人（返信やメンションの相手）と、ブロックした人の名前
  const nameAuthors = unique([
    ...addressed.events.map((event) => event.pubkey),
    ...tagValues(mutes ?? { tags: [] }, 'p'),
    ...blocked,
  ])
    .filter((pubkey) => isHex64(pubkey) && pubkey !== me)
    .slice(0, MAX_MENTION_AUTHORS);
  const names = nameAuthors.length
    ? await query(readUrls, [{ kinds: [0], authors: nameAuthors }])
    : { events: [], reached: 0 };

  const followEvents = followResults.flatMap((result) => result.events);
  // リアクションの対象（投稿）で、まだ持っていないものを、ご自身のリレーから取る。最新の投稿の外にある自分の投稿も、引用して開けるように
  const have = new Set([...knownIds, ...[...mine.events, ...addressed.events, ...followEvents, ...bookmarked.events].map((event) => event.id)]);
  const targetIds = unique(addressed.events.filter((event) => event.kind === 7).map((event) => lastTagValue(event, 'e')).filter((id) => isHex64(id) && !have.has(id)));
  const targets = targetIds.length ? await query(unique([...ownUrls, FALLBACK_RELAY]), [{ ids: targetIds.slice(0, 200), kinds: [1] }]) : { events: [], reached: 0 };
  return {
    reached: mine.reached + addressed.reached + followReached + bookmarked.reached + names.reached + saved.reached + targets.reached + setResult.reached,
    own: {
      profile: pick(mine.events, 0, me),
      follow,
      mutes,
      bookmarks,
      emoji,
      relay: own.event ?? null,
      read: own.read,
      write: own.write,
    },
    follows,
    notes: [
      ...mine.events.filter((event) => event.kind === 1 && event.pubkey === me),
      ...addressed.events.filter((event) => event.kind === 1),
      ...followEvents.filter((event) => event.kind === 1),
      ...bookmarked.events.filter((event) => event.kind === 1),
      ...targets.events.filter((event) => event.kind === 1 && targetIds.includes(event.id)),
    ],
    reactions: addressed.events.filter((event) => event.kind === 7),
    emojiSets,
    emojiOk,
    profiles: [...followEvents, ...names.events, ...saved.events].filter((event) => event.kind === 0),
    relayLists: [...lists.values()].map((list) => list.event).filter(Boolean),
  };
}

// 一つの投稿への返信とリアクション（読む画面を開いたとき）。urls は、その人の書き込み用リレーを含めて渡す
export async function fetchThread(id, { urls, query = queryRelays }) {
  const { events, reached } = await query(urls, [{ kinds: [1, 7], '#e': [id], limit: 300 }]);
  return {
    reached,
    notes: events.filter((event) => event.kind === 1),
    reactions: events.filter((event) => event.kind === 7),
  };
}

// 一人の投稿と名前（人の投稿の一覧を開いたとき）。フォローしていない人の投稿は同期では読まないので、ここで読む。
// その人の書き込み用リレー（上位のものだけ）と、ご自身の読み先、yabu.me から、新しいものを読む
export async function fetchPerson(pubkey, { route, query = queryRelays, relayLists = fetchRelayListsFor } = {}) {
  const lists = await relayLists([pubkey]);
  const list = lists.get(pubkey);
  const urls = unique([...(list?.write ?? []).slice(0, WRITE_RELAYS_PER_AUTHOR).map(normalizeRelayUrl).filter(Boolean), ...readUrlsOf(route)]);
  const { events, reached } = await query(urls, [
    { kinds: [1], authors: [pubkey], limit: PERSON_NOTES },
    { kinds: [0], authors: [pubkey] },
  ]);
  return {
    reached,
    notes: events.filter((event) => event.kind === 1).sort((a, b) => b.created_at - a.created_at).slice(0, PERSON_NOTES),
    profiles: events.filter((event) => event.kind === 0),
    relayLists: list?.event ? [list.event] : [],
  };
}

// 投稿を id で取る（返信の先を読むとき）
export async function fetchNotesByIds(ids, { urls, query = queryRelays }) {
  const wanted = unique(ids.filter(isHex64)).slice(0, 200);
  if (wanted.length === 0) return { reached: 0, notes: [] };
  const { events, reached } = await query(urls, [{ ids: wanted, kinds: [1] }]);
  return { reached, notes: events.filter((event) => event.kind === 1) };
}

// 読む画面で読みに行くリレー：ご自身の読み先と yabu.me、それに相手の書き込み用リレー
export function threadUrls(route, authorList) {
  const extra = (authorList?.write ?? []).map(normalizeRelayUrl).filter(Boolean);
  return unique([...readUrlsOf(route), ...extra, FALLBACK_RELAY]);
}
