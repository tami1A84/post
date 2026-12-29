// 記事のタイトル・名前と日付・見出しの写真・本文の HTML。記事のページ（server/lib/article-page.js）と、書いているときのプレビュー（article-preview.js）が
// 同じものを使う（見え方がずれないように）。見た目は、どちらも article.css。
// 文字は、すべて文字として入れる（escapeHtml と markdown.js）。タグになるのは、ここと markdown.js が組み立てたものだけ。
import { publishedAtOf, segmentsOf } from './content.js';
import { tagValues } from './events.js';
import { cleanLine, httpsUrl } from './format.js';
import { escapeHtml, renderMarkdown } from './markdown.js';

const MAX_MENTIONS = 20;

const dateText = (seconds) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(seconds * 1000));

export const articleTitle = (event) => cleanLine(tagValues(event, 'title')[0] ?? '', 200) || '（タイトルのない記事）';

// 本文の nostr: が指す人の公開鍵（名前を出す人）
export const mentionedIn = (content) => [...new Set(segmentsOf(content).filter((segment) => segment.type === 'mention').map((segment) => segment.pubkey))].slice(0, MAX_MENTIONS);

// author は書いた人の名前、names は本文に出てくる人の名前（公開鍵 → 名前）
export function articleHtml(event, { author, names = new Map() }) {
  const image = httpsUrl(tagValues(event, 'image')[0] ?? '');
  return `<article>
<h1>${escapeHtml(articleTitle(event))}</h1>
<p class="story__by">${escapeHtml(author)}　${escapeHtml(dateText(publishedAtOf(event)))}</p>
${image ? `<img class="story__cover" src="${escapeHtml(image)}" alt="" referrerpolicy="no-referrer">` : ''}
${renderMarkdown(event.content, names)}
</article>`;
}
