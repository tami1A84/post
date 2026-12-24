// nostr: の naddr が指すもの（長文記事、カレンダーの予定など）を読んで、カードに出す形にする。読むだけで、何も送らない。端末にも残さない（開くたびの記憶だけ）。
import { ARTICLE_KIND, EVENT_KINDS } from './content.js';
import { eventOf } from './calendar-event.js';
import { newest, tagValues } from './events.js';
import { cleanLine, httpsUrl } from './format.js';
import { fetchRelayListsFor, parseRelayTags } from './relay-list.js';
import { normalizeRelayUrl, queryRelays } from './relay.js';
import { getState, touch } from './store.js';
import { threadUrls } from './sync.js';

const HINTS = 3; // naddr に書かれたリレーは、この数まで読む

// 予定のリンク先（@twig のアプリ）。招待状は招待状のアプリで開く（サインインの前でも中身が見られる）。
// iPhone のカレンダーへの追加は、カレンダーのアプリが配る .ics を開く（サインインは要らない）
const INVITATION_ORIGIN = 'https://invitation.atwig.xyz';
const CALENDAR_ORIGIN = 'https://calendar.atwig.xyz';

// ホーム画面のアプリで普通のリンクを押すと、アプリの中で開くので、x-safari-https: で Safari に渡す
function safariLink(url, standalone) {
  return standalone ? { href: `x-safari-${url}`, rel: 'noopener noreferrer' } : { href: url, target: '_blank', rel: 'noopener noreferrer' };
}

// 長文記事のカードのリンク。開く先は、このサイトの記事のページ（/a/<naddr>。サーバーが本文まで組み立てる：server/lib/article-page.js）
export function articleLink(naddr, standalone = globalThis.navigator?.standalone === true, origin = globalThis.location?.origin ?? '') {
  return safariLink(`${origin}/a/${naddr}`, standalone);
}

// 招待状のカードのリンク
export function invitationLink(naddr, standalone = globalThis.navigator?.standalone === true) {
  return safariLink(`${INVITATION_ORIGIN}/#/i/${naddr}`, standalone);
}

// 「iPhoneのカレンダーに追加」のリンク
export function icsLink(naddr, standalone = globalThis.navigator?.standalone === true) {
  return safariLink(`${CALENDAR_ORIGIN}/ics/${naddr}.ics`, standalone);
}

// 本文の Markdown の記号を、おおまかに落とす（要約がない記事の、頭の文）
const plain = (markdown) =>
  String(markdown ?? '')
    .slice(0, 2000)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/nostr:[a-z0-9]+/gi, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*_`~|]+/g, ' ');

export function articleOf(event) {
  const tag = (name) => tagValues(event, name)[0] ?? '';
  return {
    title: cleanLine(tag('title'), 200),
    summary: cleanLine(tag('summary'), 300) || cleanLine(plain(event.content), 160),
    image: httpsUrl(tag('image')),
  };
}

// 長文記事と予定のほかは、題だけを出す
const namedOf = (event) => ({ title: cleanLine(tagValues(event, 'title')[0] ?? '', 200) || cleanLine(tagValues(event, 'name')[0] ?? '', 200) });
const readerOf = (kind) => (kind === ARTICLE_KIND ? articleOf : EVENT_KINDS.includes(kind) ? eventOf : namedOf);

// 住所（種類・作者・d）の合う、いちばん新しい版。どこにもなければ null
export async function fetchCard(ref, { urls, query = queryRelays }) {
  const kind = ref.kind ?? ARTICLE_KIND;
  const filter = { kinds: [kind], authors: [ref.pubkey] };
  // 30000 より前の種類は d タグを持たないので、d では絞らない
  const byD = kind >= 30000;
  if (byD) filter['#d'] = [ref.identifier];
  const { events } = await query(urls, [filter]);
  const found = newest(events.filter((event) => event.kind === kind && event.pubkey === ref.pubkey && (!byD || (tagValues(event, 'd')[0] ?? '') === ref.identifier)));
  return found ? readerOf(kind)(found) : null;
}

// 読みに行くリレー：naddr に書かれた場所、書いた人の書き込み用リレー、ご自身の読み先と yabu.me
export function articleUrls(ref, route, authorList) {
  const hints = ref.relays.map(normalizeRelayUrl).filter(Boolean).slice(0, HINTS);
  return [...new Set([...hints, ...threadUrls(route, authorList).map(normalizeRelayUrl)])];
}

const cache = new Map(); // 住所 → { status: 'loading' | 'done' | 'missing', data }

async function load(ref) {
  const state = getState();
  const known = state.relayLists.get(ref.pubkey);
  const authorList = known ? parseRelayTags(known.tags) : ((await fetchRelayListsFor([ref.pubkey])).get(ref.pubkey) ?? null);
  return fetchCard(ref, { urls: articleUrls(ref, state.relays, authorList) });
}

// いま分かっていること。まだ読んでいなければ、読みに行く（読めたら画面を描き直す）
export function cardState(ref) {
  let entry = cache.get(ref.address);
  if (!entry) {
    entry = { status: 'loading', data: null };
    cache.set(ref.address, entry);
    load(ref)
      .catch(() => null)
      .then((data) => {
        entry.status = data ? 'done' : 'missing';
        entry.data = data;
        touch();
      });
  }
  return entry;
}

export function forgetMissingCards() {
  for (const [address, entry] of cache) if (entry.status === 'missing') cache.delete(address);
}
