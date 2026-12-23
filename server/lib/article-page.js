// 長文記事（kind:30023）を読むページを組み立てる。本文まで HTML にして返すので、Safari のリーダー表示で読める。
// 読むだけで、何も送らない・残さない。だれでも呼べるページなので、読みに行くリレーは、外から見える wss:// だけにする。
// このページはアプリと同じ場所（オリジン）にあるので、CSP でスクリプトを一切動かさない。
import { decodeEntity } from '../../app/bech32.js';
import { ARTICLE_KIND, segmentsOf } from '../../app/content.js';
import { isWellFormed, newest, tagValues } from '../../app/events.js';
import { cleanLine, displayName, httpsUrl, parseProfile } from '../../app/format.js';
import { FALLBACK_RELAY, fetchRelayListsFor } from '../../app/relay-list.js';
import { normalizeRelayUrl, queryRelays } from '../../app/relay.js';
import { escapeHtml, renderMarkdown } from './markdown.js';
import { isPublicRelay } from './schedule-request.js';

const HINTS = 3; // naddr に書かれたリレーは、この数まで
const AUTHOR_RELAYS = 4;
const MAX_MENTIONS = 20;

const CSP = "default-src 'none'; style-src 'self'; img-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const safeRelays = (urls, max) =>
  (urls ?? [])
    .map(normalizeRelayUrl)
    .filter((url) => url && isPublicRelay(url) && !new URL(url).port)
    .slice(0, max);

function addressOfPath(value) {
  try {
    const entity = decodeEntity(value);
    return entity.type === 'naddr' && entity.kind === ARTICLE_KIND ? entity : null;
  } catch {
    return null;
  }
}

const dateText = (seconds) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(seconds * 1000));

function page(status, title, main, cache) {
  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/app/tokens.css">
<link rel="stylesheet" href="/app/article.css">
</head>
<body>
<header class="story__brand"><img src="/icons/icon-192.png" alt="" width="28" height="28">ポスト</header>
<main class="story">
${main}
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': cache,
    },
  });
}

const message = (status, text) => page(status, '長文記事', `<p class="story__message">${escapeHtml(text)}</p>`, 'no-store');

// 本文の nostr: が指す人の公開鍵
const mentionsOf = (content) => [...new Set(segmentsOf(content).filter((segment) => segment.type === 'mention').map((segment) => segment.pubkey))].slice(0, MAX_MENTIONS);

const nameFrom = (events, pubkey) => {
  const event = newest(events.filter((candidate) => candidate.kind === 0 && candidate.pubkey === pubkey && isWellFormed(candidate)));
  return displayName(pubkey, parseProfile(event));
};

export async function articlePage(naddr, { query = queryRelays, relayLists = fetchRelayListsFor } = {}) {
  const address = addressOfPath(naddr);
  if (!address) return message(404, 'この記事の場所は読めませんでした。');
  const { author, identifier } = address;

  const lists = await relayLists([author], { timeoutMs: 3000 }).catch(() => new Map());
  const urls = [...new Set([...safeRelays(address.relays, HINTS), ...safeRelays(lists.get(author)?.write, AUTHOR_RELAYS), normalizeRelayUrl(FALLBACK_RELAY)])];
  const { events } = await query(urls, [{ kinds: [ARTICLE_KIND], authors: [author], '#d': [identifier] }, { kinds: [0], authors: [author] }], { timeoutMs: 5000, maxEvents: 20 });
  const article = newest(events.filter((event) => event.kind === ARTICLE_KIND && event.pubkey === author && (tagValues(event, 'd')[0] ?? '') === identifier));
  if (!article) return message(404, '記事を読めませんでした。少し待ってから、開き直してください。');

  const mentioned = mentionsOf(article.content);
  const profiles = mentioned.length ? (await query(urls, [{ kinds: [0], authors: mentioned }], { timeoutMs: 3000 })).events : [];
  const names = new Map(mentioned.map((pubkey) => [pubkey, nameFrom(profiles, pubkey)]));

  const tag = (name) => tagValues(article, name)[0] ?? '';
  const title = cleanLine(tag('title'), 200) || '（題のない記事）';
  const image = httpsUrl(tag('image'));
  const published = Number(tag('published_at'));
  const at = Number.isSafeInteger(published) && published > 0 && published <= article.created_at ? published : article.created_at;
  const body = renderMarkdown(article.content, names);

  const main = `<article>
<h1>${escapeHtml(title)}</h1>
<p class="story__by">${escapeHtml(nameFrom(events, author))}　${escapeHtml(dateText(at))}</p>
${image ? `<img class="story__cover" src="${escapeHtml(image)}" alt="" referrerpolicy="no-referrer">` : ''}
${body}
</article>`;
  return page(200, title, main, 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
}
