// 記事（kind:30023）を読むページを組み立てる。本文まで HTML にして返すので、Safari のリーダー表示で読める。
// 読むだけで、何も送らない・残さない。だれでも呼べるページなので、読みに行くリレーは、外から見える wss:// だけにする。
// このページはアプリと同じ場所（オリジン）にあるので、CSP でスクリプトを一切動かさない。
import { decodeEntity } from '../../app/bech32.js';
import { articleHtml, articleTitle, mentionedIn } from '../../app/article-html.js';
import { ARTICLE_KIND } from '../../app/content.js';
import { isWellFormed, newest, tagValues } from '../../app/events.js';
import { displayName, parseProfile } from '../../app/format.js';
import { FALLBACK_RELAY, fetchRelayListsFor } from '../../app/relay-list.js';
import { normalizeRelayUrl, queryRelays } from '../../app/relay.js';
import { escapeHtml } from '../../app/markdown.js';
import { isPublicRelay } from './schedule-request.js';

const HINTS = 3; // naddr に書かれたリレーは、この数まで
const AUTHOR_RELAYS = 4;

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

const message = (status, text) => page(status, '記事', `<p class="story__message">${escapeHtml(text)}</p>`, 'no-store');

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

  const mentioned = mentionedIn(article.content);
  const profiles = mentioned.length ? (await query(urls, [{ kinds: [0], authors: mentioned }], { timeoutMs: 3000 })).events : [];
  const names = new Map(mentioned.map((pubkey) => [pubkey, nameFrom(profiles, pubkey)]));

  const title = articleTitle(article);
  const main = articleHtml(article, { author: nameFrom(events, author), names });
  return page(200, title, main, 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
}
