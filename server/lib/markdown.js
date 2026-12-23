// 長文記事の本文（Markdown）を、安全な HTML にする。本文は他人が書いた文字なので、信用しない。
// 書かれた HTML は、そのまま文字として出す（タグにしない）。出すタグはここで組み立てるものだけで、属性に入れる URL は http(s) だけ。
// 正規表現の繰り返しには、上限を付ける（長い記号の並びで、サーバーが止まらないように）。
import { decodeEntity } from '../../app/bech32.js';
import { ARTICLE_KIND, isImageUrl } from '../../app/content.js';
import { httpsUrl, shortNpub } from '../../app/format.js';

export const MAX_SOURCE = 100_000;
const MAX_DEPTH = 4;
const MAX_COLUMNS = 20;

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const RULE = /^ {0,3}([-*_])( *\1){2,} *$/;
const SETEXT = /^ {0,3}(=+|-+) *$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?: +|$)/;
const TABLE_RULE = /^\|?(:?-+:?\|)+(:?-+:?)?\|?$/; // 空白を除いた行で確かめる

// 行の中で、ひとまとまりに扱うもの：コード、画像、リンク、<URL>、裸の URL、nostr: の参照、<br>
const ATOM = /(`{1,3})([^`]{1,1000}?)\1|!\[([^[\]]{0,300})\]\(\s{0,3}<?([^()\s<>]{1,1000})>?(?:\s{1,3}"[^"]{0,300}")?\s{0,3}\)|\[((?:[^[\]]|\[[^[\]]{0,100}\]){0,300})\]\(\s{0,3}<?((?:[^()\s<>]|\([^()\s<>]{0,100}\)){1,1000})>?(?:\s{1,3}"[^"]{0,300}")?\s{0,3}\)|<(https?:\/\/[^\s<>]{1,1000})>|(https?:\/\/[^\s<>"'`、。，．！？；：（）「」『』【】〈〉《》]{1,1000})|nostr:([a-z0-9]{8,2000})|<br\s{0,3}\/?>/gi;
const TRAILING = /[)\]}.,!?;:。、）」』】〉》'"*_~]+$/u;

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);

function linkHref(value) {
  if (!/^https?:\/\//i.test(value) || value.length > 2048) return null;
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}

const anchor = (href, inner) => `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow">${inner}</a>`;
const picture = (src, alt) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;

// nostr: の参照。人は @名前、長文記事はこのサイトの記事のページ、投稿は「投稿の引用」とだけ出す
function nostrRef(token, code, names, inLink) {
  let entity;
  try {
    entity = decodeEntity(code);
  } catch {
    return escapeHtml(token);
  }
  if (entity.type === 'npub' || entity.type === 'nprofile') return `<span class="story__ref">@${escapeHtml(names.get(entity.hex) || shortNpub(entity.hex))}</span>`;
  if (entity.type === 'note' || entity.type === 'nevent') return '<span class="story__ref">（投稿の引用）</span>';
  if (entity.type === 'naddr' && entity.kind === ARTICLE_KIND && !inLink) return anchor(`/a/${code.toLowerCase()}`, '長文記事');
  return escapeHtml(token);
}

const emphasize = (html) =>
  html
    .replace(/\*\*(?!\s)([^*<>]{1,500}?)(?<!\s)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![A-Za-z0-9_])__(?!\s)([^_<>]{1,500}?)(?<!\s)__(?![A-Za-z0-9_])/g, '<strong>$1</strong>')
    .replace(/\*(?!\s)([^*<>]{1,500}?)(?<!\s)\*/g, '<em>$1</em>')
    .replace(/(?<![A-Za-z0-9_])_(?!\s)([^_<>]{1,500}?)(?<!\s)_(?![A-Za-z0-9_])/g, '<em>$1</em>')
    .replace(/~~(?!\s)([^~<>]{1,500}?)(?<!\s)~~/g, '<del>$1</del>');

function inline(text, names, inLink = false) {
  const atoms = [];
  const keep = (html) => `\u0000${atoms.push(html) - 1}\u0000`;
  const marked = text.replace(ATOM, (token, tick, code, alt, src, label, href, angle, bare, nostr) => {
    if (tick) return keep(`<code>${escapeHtml(code)}</code>`);
    if (src !== undefined) {
      const url = httpsUrl(src);
      return keep(url ? picture(url, alt) : escapeHtml(alt));
    }
    if (href !== undefined) {
      const url = inLink ? null : linkHref(href);
      const inner = inline(label, names, true);
      return keep(url ? anchor(url, inner || escapeHtml(url)) : inner);
    }
    if (angle) {
      const url = inLink ? null : linkHref(angle);
      return keep(url ? anchor(url, escapeHtml(angle)) : escapeHtml(angle));
    }
    if (bare) {
      const trimmed = bare.replace(TRAILING, '');
      const tail = bare.slice(trimmed.length);
      const image = isImageUrl(trimmed) ? httpsUrl(trimmed) : null;
      if (image) return keep(picture(image, '')) + tail;
      const url = inLink ? null : linkHref(trimmed);
      return keep(url ? anchor(url, escapeHtml(trimmed)) : escapeHtml(trimmed)) + tail;
    }
    if (nostr) return keep(nostrRef(token, nostr, names, inLink));
    return keep('<br>');
  });
  return emphasize(escapeHtml(marked)).replace(/\u0000(\d+)\u0000/g, (_, index) => atoms[Number(index)] ?? '');
}

const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').slice(0, MAX_COLUMNS);
const isTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1].replace(/ /g, ''));
const startsBlock = (lines, i) => FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i]) || QUOTE.test(lines[i]) || ITEM.test(lines[i]) || isTable(lines, i);
const indentOf = (line) => line.length - line.trimStart().length;

function nextFilled(lines, i) {
  let next = i;
  while (next < lines.length && !lines[next].trim()) next += 1;
  return next;
}

// 見出しは、題（h1）の下なので h2 から
function heading(level, text, names) {
  const tag = level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
  let body = text.trim();
  while (body.endsWith('#')) body = body.slice(0, -1);
  return `<${tag}>${inline(body.trim(), names)}</${tag}>`;
}

// 箇条書き。字下げした行は、その項目の中身（入れ子）。戻り値は [HTML, 次の行]
function list(lines, start, depth, names) {
  const first = ITEM.exec(lines[start]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const sibling = (line) => {
    const match = ITEM.exec(line ?? '');
    return match && match[1].length <= base + 1 && /\d/.test(match[2]) === ordered ? match : null;
  };
  const items = [];
  let i = start;
  for (let match = sibling(lines[i]); match; match = sibling(lines[i])) {
    const offset = match[0].length;
    const content = [lines[i].slice(offset)];
    i += 1;
    while (i < lines.length) {
      if (!lines[i].trim()) {
        const next = nextFilled(lines, i);
        if (next >= lines.length || indentOf(lines[next]) < base + 2) break;
        while (i < next) content.push(lines[i++]);
        continue;
      }
      const indent = indentOf(lines[i]);
      if (indent >= base + 2) content.push(lines[i++].slice(Math.min(indent, offset)));
      else if (!startsBlock(lines, i)) content.push(lines[i++].trim());
      else break;
    }
    let html = blocks(content, depth + 1, names);
    if (html.startsWith('<p>') && !html.includes('<p>', 3)) html = html.slice(3).replace('</p>', '');
    items.push(`<li>${html}</li>`);
    const next = nextFilled(lines, i);
    if (sibling(lines[next])) i = next;
  }
  const number = ordered ? Number.parseInt(first[2], 10) : 1;
  const tag = ordered ? 'ol' : 'ul';
  return [`<${tag}${ordered && number !== 1 ? ` start="${number}"` : ''}>${items.join('')}</${tag}>`, i];
}

function blocks(lines, depth, names) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let match;
    if (!line.trim()) {
      i += 1;
    } else if ((match = FENCE.exec(line))) {
      const code = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith(match[1])) code.push(lines[i++]);
      i += 1;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if ((match = HEADING.exec(line))) {
      out.push(heading(match[1].length, match[2], names));
      i += 1;
    } else if (RULE.test(line)) {
      out.push('<hr>');
      i += 1;
    } else if (depth < MAX_DEPTH && QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(lines[i++].replace(QUOTE, ''));
      out.push(`<blockquote>${blocks(inner, depth + 1, names)}</blockquote>`);
    } else if (depth < MAX_DEPTH && ITEM.test(line)) {
      const [html, next] = list(lines, i, depth, names);
      out.push(html);
      i = next;
    } else if (isTable(lines, i)) {
      const row = (tag, text) => `<tr>${cellsOf(text).map((cell) => `<${tag}>${inline(cell.trim(), names)}</${tag}>`).join('')}</tr>`;
      const head = row('th', line);
      const body = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) body.push(row('td', lines[i++]));
      out.push(`<table><thead>${head}</thead><tbody>${body.join('')}</tbody></table>`);
    } else {
      // 段落。書き手が入れた改行は、残す（NIP-23 は、幅に合わせた改行を入れないきまり）
      const paragraph = [line.trim()];
      let setext = null;
      i += 1;
      while (i < lines.length && lines[i].trim()) {
        setext = SETEXT.exec(lines[i]);
        if (setext || startsBlock(lines, i)) break;
        paragraph.push(lines[i++].trim());
      }
      if (setext) {
        i += 1;
        out.push(heading(2, paragraph.join(' '), names));
      } else {
        out.push(`<p>${paragraph.map((text) => inline(text, names)).join('<br>')}</p>`);
      }
    }
  }
  return out.join('\n');
}

// names は、本文に出てくる人の名前（公開鍵 → 名前）
export function renderMarkdown(source, names = new Map()) {
  const lines = String(source ?? '').slice(0, MAX_SOURCE).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  return blocks(lines, 0, names);
}
