// 投稿の本文を、安全な断片に分ける。HTML にはしない（画面では textContent で組み立てる）。
// 認めるのは https の URL、nostr: の人・投稿・住所（naddr：長文記事、予定など）の参照、ハッシュタグだけ。それ以外の文字は、そのまま文字として出す。
import { decodeEntity, hexFromNpub } from './bech32.js';
import { tagValues } from './events.js';
import { shortNpub } from './format.js';

// URL は、空白と、山括弧・引用符・全角の句読点と括弧で終わる（日本語の文の中の URL も、そこで切る）
const TOKEN = /nostr:([a-z0-9]{8,})|(https?:\/\/[^\s<>"'`、。，．！？；：（）「」『』【】〈〉《》]+)|(^|\s)(#[\p{L}\p{N}_]{1,64})/giu;
const TRAILING = /[)\]}.,!?;:。、）」』】〉》'"]+$/u;
export const ARTICLE_KIND = 30023; // 長文記事（NIP-23）
// 長文記事を最初に公開した時刻（published_at タグ）。なければ、または後の時刻なら、いまの版の時刻
export function publishedAtOf(event) {
  const at = Number(tagValues(event, 'published_at')[0]);
  return Number.isSafeInteger(at) && at > 0 && at <= event.created_at ? at : event.created_at;
}
export const EVENT_KINDS = [31922, 31923]; // カレンダーの予定（NIP-52：終日、時刻つき）
// naddr の参照の区切り。文字にせず、本文の下のカードで出す
const CARD_TYPES = new Set(['article', 'event', 'address']);
export const isCardSegment = (segment) => CARD_TYPES.has(segment.type);
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|heic)(?:[?#].*)?$/i;
const VIDEO = /\.(?:mp4|m4v|mov|webm|m3u8)(?:[?#].*)?$/i;

// 戻り値は { type, value, … } の列。type は text・url（href）・mention（pubkey）・note（id）・article・event・address（naddr・kind・pubkey・identifier・relays）・tag
export function segmentsOf(text) {
  const source = typeof text === 'string' ? text : '';
  const out = [];
  let last = 0;
  const pushText = (end) => {
    if (end > last) out.push({ type: 'text', value: source.slice(last, end) });
  };
  for (const match of source.matchAll(TOKEN)) {
    let start = match.index;
    let token = match[0];
    if (match[4] !== undefined) {
      // ハッシュタグ：前の空白は文字として残す
      const lead = match[3] ?? '';
      start += lead.length;
      token = match[4];
      pushText(start);
      out.push({ type: 'tag', value: token });
      last = start + token.length;
      continue;
    }
    if (match[2] !== undefined) {
      // URL：末尾の句読点（。や ) など）は、リンクに入れず、文字として残す
      const trimmed = token.replace(TRAILING, '');
      pushText(start);
      out.push({ type: 'url', value: trimmed, href: trimmed });
      last = start + trimmed.length;
      continue;
    }
    // nostr:…（人か投稿の参照）
    pushText(start);
    try {
      const entity = decodeEntity(match[1]);
      if (entity.type === 'npub' || entity.type === 'nprofile') {
        out.push({ type: 'mention', value: token, pubkey: entity.hex });
      } else if (entity.type !== 'naddr') {
        out.push({ type: 'note', value: token, id: entity.hex });
      } else {
        const type = entity.kind === ARTICLE_KIND ? 'article' : EVENT_KINDS.includes(entity.kind) ? 'event' : 'address';
        out.push({ type, value: token, naddr: match[1].toLowerCase(), kind: entity.kind, pubkey: entity.author, identifier: entity.identifier, relays: entity.relays });
      }
    } catch {
      out.push({ type: 'text', value: token });
    }
    last = start + token.length;
  }
  pushText(source.length);
  return out;
}

export function isImageUrl(url) {
  return typeof url === 'string' && IMAGE.test(url);
}

export function isVideoUrl(url) {
  return typeof url === 'string' && VIDEO.test(url);
}

const isMediaSegment = (segment) => segment.type === 'url' && (isImageUrl(segment.href) || isVideoUrl(segment.href));

// 投稿に付いた動画の手がかり（NIP-92 の imeta タグ）。URL → { poster（止まった絵の URL）, ratio（[幅, 高さ]） }。
// 相手が書いた値なので、poster は使う側で https を確かめ、極端な縦横比は捨てる（画面を埋めないように）
export function videoHintsOf(tags) {
  const hints = new Map();
  for (const tag of Array.isArray(tags) ? tags : []) {
    if (!Array.isArray(tag) || tag[0] !== 'imeta') continue;
    const fields = new Map();
    for (const entry of tag.slice(1)) {
      const [, key, value] = /^(\S+)\s+(.+)$/.exec(String(entry)) ?? [];
      if (key && !fields.has(key)) fields.set(key, value.trim());
    }
    const url = fields.get('url');
    if (!url) continue;
    const [, width, height] = (/^(\d{1,5})x(\d{1,5})$/.exec(fields.get('dim') ?? '') ?? []).map(Number);
    const shape = width / height;
    hints.set(url, { poster: fields.get('image') ?? fields.get('thumb') ?? null, ratio: shape >= 0.4 && shape <= 4 ? [width, height] : null });
  }
  return hints;
}

// 本文に写真の URL があるか（一覧では「写真」と書く。foundation.* の受信の行）
export function hasImage(text) {
  return segmentsOf(text).some((segment) => segment.type === 'url' && isImageUrl(segment.href));
}

// 本文の参照（nostr:nevent・nostr:note）の投稿の id。本文の順に、同じ投稿は一度だけ
export function noteIdsOf(text) {
  const ids = segmentsOf(text)
    .filter((segment) => segment.type === 'note' && /^[0-9a-f]{64}$/.test(segment.id ?? ''))
    .map((segment) => segment.id);
  return [...new Set(ids)];
}

// 本文の nostr: の naddr が指すもの（カードで出す）。本文の順に、同じものは一度だけ
export function cardsOf(text) {
  const found = new Map();
  for (const segment of segmentsOf(text)) {
    if (!isCardSegment(segment)) continue;
    const { type, naddr, kind, pubkey, identifier, relays } = segment;
    const address = `${kind}:${pubkey}:${identifier}`;
    if (!found.has(address)) found.set(address, { type, address, naddr, kind, pubkey, identifier, relays });
  }
  return [...found.values()];
}

// 本文の nostr: が指す人の公開鍵。本文の順に、同じ人は一度だけ
export function mentionsOf(text) {
  return [...new Set(segmentsOf(text).filter((segment) => segment.type === 'mention').map((segment) => segment.pubkey))];
}

// 書いている本文の「@npub1…」が指す人。戻り値は { start, end, pubkey } の列（本文の順）。
// リンクの中と、メールアドレスのように前後が続いているもの、読めない（打ち間違えた）npub は、入れない
const TYPED_NPUB = /@(npub1[a-z0-9]{58})/gi;
export function typedMentionsOf(text) {
  const source = typeof text === 'string' ? text : '';
  const found = [];
  let offset = 0;
  for (const segment of segmentsOf(source)) {
    for (const match of segment.type === 'text' ? segment.value.matchAll(TYPED_NPUB) : []) {
      const start = offset + match.index;
      const end = start + match[0].length;
      if (/[\w@/=]/.test(source.charAt(start - 1)) || /[\w@]/.test(source.charAt(end))) continue;
      try {
        found.push({ start, end, pubkey: hexFromNpub(match[1]) });
      } catch {
        // 形の合わない npub は、文字のまま
      }
    }
    offset += segment.value.length;
  }
  return found;
}

// 文字だけで出すところの、断片の文字。人の参照は「@名前」にする（foundation.identity）。nameFor は、公開鍵 → 名前
const wordOf = (segment, nameFor) => (segment.type === 'mention' ? `@${nameFor(segment.pubkey)}` : segment.value);

// 本文の人の参照だけを「@名前」にした文字。ほかは、そのまま残す
export function namedText(text, nameFor = shortNpub) {
  return segmentsOf(text)
    .map((segment) => wordOf(segment, nameFor))
    .join('');
}

// 引用や一覧の頭。写真と動画の URL と、nostr: の投稿や住所の参照は、文字にしない（写真と動画は別に出し、参照は引用やカードで出す）
export function previewOf(text, max = 160, nameFor = shortNpub) {
  return segmentsOf(text)
    .filter((segment) => segment.type !== 'note' && !isCardSegment(segment) && !isMediaSegment(segment))
    .map((segment) => wordOf(segment, nameFor))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// 受信の行の頭：文字と、写真・動画・リンク・長文記事・予定・引用が入っているか。これらは文字にせず、印（アイコン）で出す。
// 写真の URL は photo、動画の URL は video、そのほかの URL は link、nostr: の長文記事は article、予定は event、そのほかの naddr は ref（印はリンクと同じ）、投稿の参照は quote。
// 印は、あるかどうかだけを立てる（同じ印が何度あっても一つ）
export function rowSummaryOf(text, max = 160, nameFor = shortNpub) {
  const marks = { photo: false, video: false, link: false, article: false, event: false, ref: false, quote: false };
  const words = [];
  for (const segment of segmentsOf(text)) {
    if (segment.type === 'note') marks.quote = true;
    else if (segment.type === 'article') marks.article = true;
    else if (segment.type === 'event') marks.event = true;
    else if (segment.type === 'address') marks.ref = true;
    else if (segment.type === 'url') {
      if (isImageUrl(segment.href)) marks.photo = true;
      else if (isVideoUrl(segment.href)) marks.video = true;
      else marks.link = true;
    } else words.push(wordOf(segment, nameFor));
  }
  return { text: words.join('').replace(/\s+/g, ' ').trim().slice(0, max), ...marks };
}
