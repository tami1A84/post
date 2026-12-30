// 同期（ローカルファースト）。保存した内容を先に出し、リレーから新しい分を後から足す。
// 読みは REQ と CLOSE だけ（relay.js、同期は stream.js）。受け取ったものは、そこで形・id・署名を確かめてある。
// 送る先は決めない（書き込みは write.js）。ここは読むだけ。
import { addressOf, isHex64, isNewer, lastTagValue, newest, parseAddress, tagValues } from './events.js';
import { ARTICLE_KIND } from './content.js';
import { matchesFilter, normalizeRelayUrl, queryRelays } from './relay.js';
import { FALLBACK_RELAY, fetchRelayListsFor, parseRelayTags, readUrlsOf, relaysFor, writeUrlsOf } from './relay-list.js';
import { ADDRESSED, LISTS_CHECKED, OWN, continued, listsAreFresh, noteFilters, placeKey, placesAfter } from './places.js';
import { streamRelayLists, streamRelays } from './stream.js';

const YABU = normalizeRelayUrl(FALLBACK_RELAY); // 一覧に yabu.me がある人と、一覧のない人を、同じリレーとしてまとめる
const MAX_FOLLOWS = 1000;
const PERSON_NOTES = 50;
const OWN_NOTES = 200;
const ADDRESSED_LIMIT = 300;
const OWN_ARTICLES = 20; // ご自身の記事（送信済みに出す）。本文が長いので、新しいものだけを読む
const MAX_RELAY_GROUPS = 12;
const WRITE_RELAYS_PER_AUTHOR = 3;
const CHUNK = 120;
const MAX_MENTION_AUTHORS = 500;
const MAX_SAVED_AUTHORS = 500;
const MAX_UNNAMED = 300;
const AROUND_FIRST_MS = 300; // 投稿が届いてから、名前などを読みに行くまで（続けて届く分をまとめる）
const AROUND_GAP_MS = 1200;
const MAX_EMOJI_SET_REFS = 100; // カスタム絵文字の一覧が指すセットは、一覧の a タグから、この数まで読む（絵文字アプリと同じ）

const PLACED = new Set(['follows', 'mine', 'addressed']); // どこまで読んだかを覚える読み

const unique = (values) => [...new Set(values)];
const pick = (events, kind, author) => newest(events.filter((event) => event.kind === kind && event.pubkey === author));

// フォローしている人の投稿を、その人の書き込み用リレーごとにまとめる。上位のリレーだけを使い、残りの人は yabu.me で読む
export function groupFollowsByRelay(follows, lists) {
  const groups = new Map();
  for (const pubkey of follows) {
    const list = lists.get(pubkey);
    const urls = (list?.write ?? []).slice(0, WRITE_RELAYS_PER_AUTHOR);
    for (const url of urls.length ? urls : [YABU]) {
      if (!groups.has(url)) groups.set(url, new Set());
      groups.get(url).add(pubkey);
    }
  }
  const ranked = [...groups.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, MAX_RELAY_GROUPS);
  const out = new Map(ranked.map(([url, set]) => [url, [...set]]));
  const covered = new Set(ranked.flatMap(([, set]) => [...set]));
  const rest = follows.filter((pubkey) => !covered.has(pubkey));
  if (rest.length) out.set(YABU, unique([...(out.get(YABU) ?? []), ...rest]));
  return out;
}

const setRefsOf = (event) =>
  tagValues(event ?? { tags: [] }, 'a')
    .map(parseAddress)
    .filter((ref) => ref?.kind === 30030)
    .slice(0, MAX_EMOJI_SET_REFS);
const followListOf = (event) => unique(tagValues(event ?? { tags: [] }, 'p').filter(isHex64)).slice(0, MAX_FOLLOWS);
const latest = (current, events, kind, author) => {
  const found = pick(events, kind, author);
  return found && (!current || isNewer(found, current)) ? found : current;
};

// 読めたイベントを、端末に入れる形（store.js の absorb）に分ける。ご自身の一覧は、この中でいちばん新しいもの
export function patchOf(me, events, own = {}) {
  return {
    own: {
      profile: pick(events, 0, me),
      follow: pick(events, 3, me),
      mutes: pick(events, 10000, me),
      bookmarks: pick(events, 10003, me),
      emoji: pick(events, 10030, me),
      relay: own.event ?? null,
      read: own.read ?? [],
      write: own.write ?? [],
    },
    notes: events.filter((event) => event.kind === 1),
    articles: events.filter((event) => event.kind === ARTICLE_KIND && event.pubkey === me),
    reactions: events.filter((event) => event.kind === 7),
    emojiSets: events.filter((event) => event.kind === 30030),
    profiles: events.filter((event) => event.kind === 0 && event.pubkey !== me),
    relayLists: events.filter((event) => event.kind === 10002),
  };
}

// 一回の同期。読みは順番に待たせず、分かったところから並べて始める。
// - 端末にあるもの（saved：ご自身のリレー、フォロー、絵文字の一覧、フォローの人のリレー）で、すぐに読み始める。
//   新しい一覧が届いたら、まだ頼んでいない分（リレーと人の組）だけを足して読む。
// - フォローの人の投稿と名前、ご自身の投稿、あなた宛てのものは、前回の続きだけを頼む（places.js）。端末に投稿がある saved.places の組だけで、ほかはまるごと。
// - フォローの人のリレー（関係リスト）を全員分聞くのは、6時間に1回。あいだは、端末に一覧がない人の分だけを聞く。
// - onEvents には、届いた分から渡す（端末にないものだけ）。遅いリレーや、絵文字・ブックマークの読みは、投稿を待たせない。
// - 終わるのは、すべてのリレーが返事をするか、時間切れになったとき。そこまでは「読んでいます」のまま。取りこぼしはここで拾う。
// 戻り値の reached は、返事をくれたリレーの数（0 なら、どこからも読めなかった）。
// onPlaces には、リレーが返事をするたびに、どこまで読んだか（places.js の組の並び）を渡す。その組の投稿は、先に onEvents に渡してある。
// 戻り値の places は、いま頼む組だけの記録（フォローやリレーから外れた組は、忘れる）。
// blocked は、ブロックの一覧の暗号化された部分の人（名前を読むため）。
// bookmarkedAuthors は、ブックマークした投稿のうち端末にあるものの書いた人（その人の名前と写真を読み直す）。
// known は、端末にある確かめ済みのイベント（id → イベント）。unnamed は、投稿に出てくる人のうち、名前をまだ読んでいない人を返す
export async function syncAccount(
  me,
  {
    knownIds = new Set(),
    bookmarkedAuthors = [],
    blocked = [],
    saved = {},
    known = new Map(),
    unnamed = () => [],
    onEvents = () => {},
    onPlaces = () => {},
    signal = null,
    now = () => Math.floor(Date.now() / 1000),
    query = streamRelays,
    relays = relaysFor,
    relayLists = streamRelayLists,
  } = {},
) {
  const onDevice = new Map(known);
  const all = new Map(); // この同期で読めたもの（id → イベント）
  const reached = { mine: 0, sets: 0, other: 0 };
  const began = now();
  const places = saved.places ?? new Map(); // 前回までの記録
  const placed = new Map(); // この同期で進んだ分
  const namedBefore = saved.named ?? new Set(); // 名前が端末にある人

  const isAddressed = (event) => event.tags.some((tag) => tag[0] === 'p' && tag[1] === me);

  // 並べて走る読み。読みの中から、次の読みを足してよい。settled は、足された分も含めて全部を待つ
  const jobs = [];
  let waited = 0;
  const run = (work) => {
    const job = work();
    job.catch(() => {}); // 失敗は、下の settled で伝える
    jobs.push(job);
  };
  const settled = async () => {
    while (waited < jobs.length) await jobs[waited++];
  };

  // 同じことを、同じリレーに二度は頼まない。items のうち、まだ頼んでいないものだけを、size ずつ読む
  const asked = new Map();
  const ask = (label, urls, items, filtersOf, { size = Infinity, count = 'other', onAnswer = () => {} } = {}) => {
    const groups = new Map(); // 頼むものが同じリレーは、一つの読みにまとめる
    for (const url of urls) {
      const key = `${label} ${url}`;
      if (!asked.has(key)) asked.set(key, new Set());
      const before = asked.get(key);
      const rest = items.filter((item) => !before.has(item));
      if (rest.length === 0) continue;
      for (const item of rest) before.add(item);
      const sign = rest.join('\n');
      if (!groups.has(sign)) groups.set(sign, { urls: [], rest });
      groups.get(sign).urls.push(url);
    }
    for (const group of groups.values()) {
      for (let i = 0; i < group.rest.length; i += size) {
        const chunk = group.rest.slice(i, i + size);
        const filters = filtersOf(chunk);
        run(async () => {
          const result = await query(group.urls, filters, { known, signal, onEvents: take });
          reached[count] += result.reached;
          const events = result.events.filter((event) => filters.some((filter) => matchesFilter(filter, event)));
          take(events);
          if (result.reached === group.urls.length) onAnswer(chunk, events); // 頼んだリレーが、みな最後まで返した
        });
      }
    }
  };

  // ご自身のリレー。端末にある一覧で始め、インデクサーから新しい一覧が取れたら、増えたリレーだけを足して読む
  let own = null;
  let route = saved.relay ? { event: saved.relay, ...parseRelayTags(saved.relay.tags) } : null;
  let routeKnown = route !== null;
  // リレーが返事をしたら、その組をどこまで読んだかを進める
  const advance = (url, names, events) => {
    const found = placesAfter(places, url, names, events, began);
    for (const [key, place] of found) placed.set(key, place);
    if (found.length && !finished && !signal?.aborted) onPlaces(found);
  };
  const readMine = () => {
    const readUrls = readUrlsOf(route);
    // どこまで読んだかはリレーごとに違うので、リレーごとに頼む。一覧（置き換えられるもの）と、端末に残さない記事は、いつもまるごと
    for (const url of unique([...readUrls, ...writeUrlsOf(route)])) {
      ask(
        'mine',
        [url],
        [OWN],
        () => [
          { kinds: [0, 3, 10000, 10003, 10030], authors: [me] },
          continued(places, url, OWN, { kinds: [1], authors: [me], limit: OWN_NOTES }, began),
          { kinds: [ARTICLE_KIND], authors: [me], limit: OWN_ARTICLES },
        ],
        { count: 'mine', onAnswer: (names, events) => advance(url, names, events.filter((event) => event.kind === 1)) },
      );
    }
    for (const url of readUrls) {
      ask('addressed', [url], [ADDRESSED], () => [continued(places, url, ADDRESSED, { kinds: [1, 7], '#p': [me], limit: ADDRESSED_LIMIT }, began)], {
        onAnswer: (names, events) => advance(url, names, events),
      });
    }
  };

  // フォローしている人の投稿と名前。リレーが分からない人は、まず yabu.me で読み、一覧が取れたら、その人のリレーからも読む
  let followEvent = saved.follow ?? null;
  const lists = new Map(saved.lists ?? []);
  const listAsked = new Set();
  const readNotes = () => {
    for (const [url, authors] of groupFollowsByRelay(followListOf(followEvent), lists)) {
      ask(
        'follows',
        [url],
        authors,
        (chunk) => noteFilters(places, url, chunk, { named: namedBefore, now: began }),
        {
          size: CHUNK,
          onAnswer: (chunk, events) => advance(url, chunk, events),
        },
      );
    }
  };
  const listsFresh = listsAreFresh(places, began);
  let listsWaiting = 0;
  let listsMissed = false; // 返事のなかった問い合わせがあった（次に開いたときも、全員分を聞く）
  const readFollows = () => {
    readNotes();
    // 全員分を聞いたばかりなら、一覧が端末にない人（見つからなかった人、新しくフォローした人）の分だけを聞く
    const people = followListOf(followEvent).filter((pubkey) => !listAsked.has(pubkey) && !(listsFresh && lists.has(pubkey)));
    if (people.length === 0) return;
    for (const pubkey of people) listAsked.add(pubkey);
    run(async () => {
      const use = (found) => {
        for (const [pubkey, list] of found) {
          const current = lists.get(pubkey)?.event;
          if (!current || !list.event || isNewer(list.event, current)) lists.set(pubkey, list);
        }
        take([...found.values()].map((list) => list.event).filter(Boolean));
        readNotes();
      };
      let answered = false;
      listsWaiting += 1;
      use(await relayLists(people, { known, signal, onFirst: use, onAnswered: () => (answered = true) }));
      listsWaiting -= 1;
      listsMissed ||= !answered;
      if (listsFresh || listsMissed || listsWaiting > 0) return;
      const checked = [LISTS_CHECKED, { at: began, full: began }];
      placed.set(...checked);
      if (!finished && !signal?.aborted) onPlaces([checked]);
    });
  };

  // カスタム絵文字の一覧（kind:10030）が指すセット（a タグ：30030:公開鍵:d）。指されたものだけを読む。
  // セットは、書いた人の書き込み用リレーにある。ご自身のセットは、ご自身の読みと書きのリレー（絵文字アプリは書き込み用へ送る）、
  // ほかの人のセットは、その人の書き込み用リレー（上位のものだけ）からも読む
  let emojiEvent = saved.emoji ?? null;
  const setAuthorLists = new Map();
  let emojiWork = Promise.resolve();
  const readEmoji = () => {
    if (!routeKnown || !emojiEvent) return;
    const work = emojiWork.then(async () => {
      const refs = setRefsOf(emojiEvent);
      const authors = unique(refs.map((ref) => ref.pubkey));
      const others = authors.filter((pubkey) => pubkey !== me);
      const missing = others.filter((pubkey) => !setAuthorLists.has(pubkey));
      const found = missing.length ? await relayLists(missing, { known, signal }) : new Map();
      for (const pubkey of missing) setAuthorLists.set(pubkey, found.get(pubkey) ?? null);
      const urls = unique([
        ...readUrlsOf(route),
        ...writeUrlsOf(route),
        ...others.flatMap((pubkey) => writeUrlsOf({ write: (setAuthorLists.get(pubkey)?.write ?? []).slice(0, WRITE_RELAYS_PER_AUTHOR) })),
      ]);
      // 書いた人ごとに条件を分ける（書いた人と d の掛け合わせで、ほかの人の同じ名前のセットまで読んで、件数の上限を使わないように）
      const filtersOf = (addresses) => {
        const wanted = addresses.map(parseAddress);
        return unique(wanted.map((ref) => ref.pubkey)).map((pubkey) => ({
          kinds: [30030],
          authors: [pubkey],
          '#d': unique(wanted.filter((ref) => ref.pubkey === pubkey).map((ref) => ref.d)),
        }));
      };
      ask('sets', urls, unique(refs.map((ref) => `30030:${ref.pubkey}:${ref.d}`)), filtersOf, { count: 'sets' });
    });
    emojiWork = work.catch(() => {});
    run(() => work);
  };

  // 周りのもの：受信に出てくる人（返信やメンションの相手）・ブロックした人・ブックマークの相手の名前、
  // 端末にないブックマークの投稿、リアクションの対象の投稿（最新の投稿の外にある自分の投稿も、引用して開けるように）。
  // 投稿が届くたびに少し待ってまとめて読み、最後にもう一度、足りないものを読む
  const readAround = ({ last = false } = {}) => {
    if (!routeKnown) return;
    const events = [...all.values()];
    const bookmarkIds = tagValues(latest(saved.bookmarks ?? null, events, 10003, me) ?? { tags: [] }, 'e').filter(isHex64);
    const marked = new Set(bookmarkIds);
    // 前に届いたもの（端末にある分）も見る：対象の投稿や名前を、まだ読めていないことがあるため
    const held = [...onDevice.values()].filter((event) => (event.kind === 1 || event.kind === 7) && isAddressed(event));
    const targetIds = [...events, ...held].filter((event) => event.kind === 7).map((event) => lastTagValue(event, 'e'));
    // 上限は、同期一回の数（読めた分だけ次へ進むと、多いときに一度に読みすぎるため）
    const missing = (ids) => unique(ids.filter((id) => isHex64(id) && !knownIds.has(id))).slice(0, 200).filter((id) => !all.has(id));
    const ids = unique([...missing(bookmarkIds), ...missing(targetIds)]);
    ask('ids', unique([...readUrlsOf(route), ...writeUrlsOf(route), FALLBACK_RELAY]), ids, (chunk) => [{ ids: chunk, kinds: [1] }], { size: 200 });

    const others = (pubkeys, limit) => unique(pubkeys.filter((pubkey) => isHex64(pubkey) && pubkey !== me)).slice(0, limit);
    const follows = new Set(followListOf(followEvent));
    const named = new Set(events.filter((event) => event.kind === 0).map((event) => event.pubkey));
    const heldFollow = (pubkey) => follows.has(pubkey) && namedBefore.has(pubkey); // 名前は端末にあり、変わっていれば上の読みで届く
    const mutes = latest(saved.mutes ?? null, events, 10000, me);
    const authors = unique([
      ...others(
        [
          ...events.filter((event) => (event.kind === 1 || event.kind === 7) && isAddressed(event)).map((event) => event.pubkey),
          ...held.map((event) => event.pubkey).filter((pubkey) => !namedBefore.has(pubkey)),
          ...tagValues(mutes ?? { tags: [] }, 'p'),
          ...blocked,
        ],
        MAX_MENTION_AUTHORS,
      ),
      ...others([...bookmarkedAuthors, ...events.filter((event) => marked.has(event.id)).map((event) => event.pubkey)], MAX_SAVED_AUTHORS),
      ...others(unnamed(events), MAX_UNNAMED),
    ]).filter((pubkey) => !named.has(pubkey) && !heldFollow(pubkey) && (last || !follows.has(pubkey))); // フォローしている人の名前は、上の読みで届く
    ask('names', readUrlsOf(route), authors, (chunk) => [{ kinds: [0], authors: chunk }], { size: 500 });
  };
  let aroundTimer = null;
  let aroundAt = 0;
  const aroundSoon = () => {
    const wait = Math.max(AROUND_FIRST_MS, aroundAt + AROUND_GAP_MS - Date.now());
    aroundTimer ??= setTimeout(() => {
      aroundTimer = null;
      aroundAt = Date.now();
      readAround();
    }, wait);
  };

  // 届いたイベント。一覧の新しい版なら、その先の読みを足す
  let finished = false;
  function take(events) {
    if (finished || signal?.aborted) return;
    const fresh = events.filter((event) => !all.has(event.id));
    if (fresh.length === 0) return;
    for (const event of fresh) all.set(event.id, event);
    const news = fresh.filter((event) => !onDevice.has(event.id));
    if (news.length) onEvents(news);
    const follow = latest(followEvent, fresh, 3, me);
    if (follow !== followEvent) {
      followEvent = follow;
      readFollows();
    }
    const emoji = latest(emojiEvent, fresh, 10030, me);
    if (emoji !== emojiEvent) {
      emojiEvent = emoji;
      readEmoji();
    }
    aroundSoon();
  }

  try {
    readMine();
    if (followEvent) readFollows();
    readEmoji();
    run(async () => {
      own = await relays(me);
      // 取れなかったとき・手元より古いときは、端末にある一覧のまま
      if (!route || (own.event && !isNewer(route.event, own.event))) route = own;
      routeKnown = true;
      readMine();
      readEmoji();
    });
    await settled();
    // 名前の先（取れた投稿の書いた人など）まで。増えなくなったら終わり
    for (let round = 0; round < 3 && !signal?.aborted; round += 1) {
      const before = jobs.length;
      readAround({ last: true });
      if (jobs.length === before) break;
      await settled();
    }
  } finally {
    finished = true;
    clearTimeout(aroundTimer);
  }

  const patch = patchOf(me, [...all.values()], own ?? {});
  const wantedSets = new Set(setRefsOf(emojiEvent).map((ref) => `30030:${ref.pubkey}:${ref.d}`));
  return {
    ...patch,
    reached: reached.mine + reached.sets + reached.other,
    follows: followListOf(followEvent),
    places: new Map(
      [
        ...[...asked].flatMap(([key, names]) => {
          const [label, url] = key.split(' ');
          return PLACED.has(label) ? [...names].map((name) => placeKey(url, name)) : [];
        }),
        LISTS_CHECKED,
      ]
        .map((key) => [key, placed.get(key) ?? places.get(key)])
        .filter(([, place]) => place),
    ),
    emojiSets: patch.emojiSets.filter((event) => wantedSets.has(addressOf(event))),
    // カスタム絵文字を読めたか：ご自身の読み先（一覧）と、一覧が指すセットに、返事があったか。読めなければ、画面から読み直せる
    emojiOk: reached.mine > 0 && (wantedSets.size === 0 || reached.sets > 0),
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
