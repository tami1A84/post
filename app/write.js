// 書き込み（flow.publish）：投稿と返信（kind:1）、記事（kind:30023）、リアクション（kind:7）とその取り消し（kind:5）、削除（kind:5）、
// ブックマーク（kind:10003）、ブロック（kind:10000。@twig のアプリで共通。blocks.js）、フォロー（kind:3）。
// 頼まれたものだけを、頼まれたとおりに送る。リストは、送る直前に最新を取り直し、差分だけを当てる（最新が丸ごと置き換わるため）。
// 送る先は、ご自身の書き込み用リレーと yabu.me（インデクサーには送らない）。
// 署名は deps.sign（鍵の操作）で行い、署名の結果が作った下書きと同じかを確かめてから送る。
// このファイルは、鍵にもネットワークにも直接は触れない（テストでは deps を差し替える）。
import { SHORTCODE_NAME, isHex64, isNewer, isValidEvent, newest, tagValues } from './events.js';
import { cleanLine, httpsUrl } from './format.js';
import { neventFromHex, npubFromHex } from './bech32.js';
import { ARTICLE_KIND, isVideoUrl, mentionsOf, noteIdsOf, segmentsOf, typedMentionsOf } from './content.js';
import { replyTagsFor } from './nip10.js';
import { BLOCKS_KIND, changeBlocks, parsePrivate } from './blocks.js';

export const KIND = Object.freeze({ note: 1, reaction: 7, deletion: 5, follows: 3, blocks: BLOCKS_KIND, bookmarks: 10003, article: ARTICLE_KIND });
export const HEART = '+';

export const TEXT = Object.freeze({
  'no-account': 'アカウントに入ってから、もう一度お試しください',
  'no-read': 'リレーから最新を読めなかったので、書き込みませんでした。少し待ってから、もう一度お試しください',
  'no-latest': 'リレーに今の一覧が見つからなかったので、書き込みませんでした。開き直してから、もう一度お試しください',
  'no-open': '一覧の、自分だけに見える部分を開けなかったので、書き込みませんでした',
  'bad-template': '送る内容の形が合わなかったので、送りませんでした',
  'bad-signature': '送る内容を確かめられなかったので、送りませんでした',
  'sign-cancelled': 'Face IDの確認が取り消されました',
  'sign-failed': 'Face IDで確認できませんでした。もう一度お試しください',
  rejected: 'どのリレーも受け付けませんでした。少し待ってから、もう一度お試しください',
  empty: '本文を入れてから送ってください',
  'empty-article': 'タイトルと本文を入れてから送ってください',
  'no-article': '公開されている今の記事が見つからなかったので、直しませんでした。少し待ってから、もう一度お試しください',
  failed: '送れませんでした。もう一度お試しください',
  'nothing-to-change': '変わるところがありません',
});

export const reasonText = (result) => (result?.reason === 'signer' ? result.text : (TEXT[result?.reason] ?? TEXT.failed));

const isCancel = (error) => error?.name === 'NotAllowedError' || error?.name === 'AbortError';
// 鍵の操作の失敗を、理由にする。拡張機能か署名アプリが理由を持っているとき（signer.js）は、その文を出す（文の終わりの「。」は、呼ぶ側が付ける）
function keyFailure(error, reason) {
  if (error?.name === 'SignerError') return { ok: false, reason: 'signer', text: error.message.replace(/。$/, '') };
  return { ok: false, reason: isCancel(error) ? 'sign-cancelled' : reason };
}
const unique = (values) => [...new Set(values)];

// 本文の「@名前」（候補から選んだ人）と「@npub1…」（フォローしていない人も）を nostr:npub… にし、その人の p タグを付ける（flow.publish）。
// 本文にはじめから nostr:npub… と書かれている人にも、p タグを付ける。名前が本文に無いときは何もしない。戻り値は { content, pubkeys }。
// code のあるものは、公開した記事の中にあった参照（editableArticle）。その「@名前」は、すべて元の書き方に戻す。
// before は、直す前の本文。そこに「@npub1…」のまま書かれていたものは、触らない
function resolveMentions(text, mentions, before = '') {
  let content = text;
  // 後ろから替える（前の位置がずれないように）。名前より先に替える（「@n」のような短い名前が、「@npub1…」の頭に当たらないように）
  for (const { start, end, pubkey } of typedMentionsOf(text).reverse()) {
    if (before.includes(text.slice(start, end))) continue;
    content = `${content.slice(0, start)}nostr:${npubFromHex(pubkey)}${content.slice(end)}`;
  }
  // 長い名前から（「@ボブ」が「@ボブ2」の頭に当たらないように）
  for (const { name, code } of mentions.filter((mention) => mention?.code && mention.name).sort((a, b) => b.name.length - a.name.length)) {
    content = content.split(`@${name}`).join(code);
  }
  const pubkeys = [];
  for (const mention of mentions) {
    if (mention?.code || !isHex64(mention?.pubkey) || typeof mention.name !== 'string' || mention.name === '') continue;
    const token = `@${mention.name}`;
    if (!content.includes(token)) continue;
    content = content.replace(token, `nostr:${npubFromHex(mention.pubkey)}`);
    pubkeys.push(mention.pubkey);
  }
  return { content, pubkeys: unique([...pubkeys, ...mentionsOf(content)]) };
}

// 本文の :名前: のうち、一覧（emojis。ご自身のカスタム絵文字）にあって https の画像があるものを、emoji タグ（NIP-30）にする。同じ名前は一つ。
// 一覧にない :名前: は、文字のまま（タグを付けない）
const SHORTCODE_IN_TEXT = /:([A-Za-z0-9_-]{1,64}):/g;
function emojiTagsOf(content, emojis) {
  const known = new Map();
  for (const emoji of emojis ?? []) {
    const url = httpsUrl(emoji?.url);
    if (SHORTCODE_NAME.test(String(emoji?.shortcode ?? '')) && url) known.set(emoji.shortcode, url);
  }
  const tags = [];
  const seen = new Set();
  for (const match of String(content).matchAll(SHORTCODE_IN_TEXT)) {
    const name = match[1];
    if (seen.has(name) || !known.has(name)) continue;
    seen.add(name);
    tags.push(['emoji', name, known.get(name)]);
  }
  return tags;
}

// 引用（NIP-18）：本文の末尾に nostr:nevent を一行で付ける。引用は本文の参照から出すので、q タグだけでは、このアプリでもほかのアプリでも引用に見えない。
// 同じ投稿を本文がもう指しているときは、足さない
function withQuote(content, quote) {
  if (noteIdsOf(content).includes(quote.id)) return content;
  const author = isHex64(quote.pubkey) ? quote.pubkey : undefined;
  return `${content.trimEnd()}\nnostr:${neventFromHex(quote.id, { author, kind: quote.kind ?? KIND.note })}`;
}

// 投稿（kind:1）の下書き。返信なら NIP-10 のタグ、引用なら本文の nostr:nevent と q タグ。本文が空なら null
export function buildNoteTemplate({ text, replyTo = null, quote = null, mentions = [], emojis = [], now }) {
  const raw = String(text ?? '');
  if (raw.trim() === '') return null;
  const { content: body, pubkeys } = resolveMentions(raw, mentions);
  const quoted = quote && isHex64(quote.id) ? quote : null;
  const content = quoted ? withQuote(body, quoted) : body;
  const tags = [];
  if (replyTo) tags.push(...replyTagsFor(replyTo));
  if (quoted) tags.push(isHex64(quoted.pubkey) ? ['q', quoted.id, '', quoted.pubkey] : ['q', quoted.id]);
  for (const pubkey of pubkeys) tags.push(['p', pubkey]);
  tags.push(...emojiTagsOf(content, emojis));
  return { kind: KIND.note, created_at: now, tags: dedupe(tags), content };
}

// 記事（NIP-23、kind:30023）の下書き。text は Markdown のまま。タイトル・本文・住所（d タグ）のどれかがなければ null。
// 同じ住所で送ると、前の記事に置き換わる。住所は書きはじめたときに決めて下書きに残すので、送り直しても二つにならない（actions.js の newArticle）
export function buildArticleTemplate({ title, text, image = null, identifier, mentions = [], now }) {
  if (!cleanLine(title, 200) || String(text ?? '').trim() === '' || !identifier) return null;
  return articleEvent({ title, text, image, identifier, mentions, now });
}

// 記事の形。足りないところがあっても組み立てる（書いている途中のプレビュー。送るときは buildArticleTemplate を通す）
export function articleEvent({ title, text, image = null, identifier, mentions = [], now }) {
  const { content, pubkeys } = resolveMentions(String(text ?? ''), mentions);
  const picture = httpsUrl(image);
  const tags = [['d', identifier], ['title', cleanLine(title, 200)]];
  if (picture) tags.push(['image', picture]);
  tags.push(['published_at', String(now)]);
  for (const pubkey of pubkeys) tags.push(['p', pubkey]);
  return { kind: KIND.article, created_at: now, tags, content };
}

const MAX_NAMED = 50;
const unixLines = (text) => String(text).replace(/\r\n?/g, '\n');

// 公開した記事の本文を、直す欄に入れる形にする：人の参照（nostr:npub… など）を「@名前」にする。改行は、欄と同じ \n に揃える。
// 何も直さずに戻したとき、元の本文とまったく同じになる参照だけを「@名前」にし、ほかは文字のまま残す（同じ名前の人が二人いるときなど）
export function editableArticle(content, nameFor) {
  const source = unixLines(content);
  const segments = segmentsOf(source);
  const found = new Map(segments.filter((segment) => segment.type === 'mention').map((segment) => [segment.value, segment.pubkey]));
  let best = { text: source, mentions: [] };
  for (const [code, pubkey] of [...found].slice(0, MAX_NAMED)) {
    const mentions = [...best.mentions, { name: nameFor(pubkey), pubkey, code }];
    const names = new Map(mentions.map((mention) => [mention.code, mention.name]));
    const text = segments.map((segment) => (names.has(segment.value) ? `@${names.get(segment.value)}` : segment.value)).join('');
    if (resolveMentions(text, mentions, source).content === source) best = { text, mentions };
  }
  return best;
}

// 公開した記事の、直す欄に出す見出しの写真。出せないもの（https でないものなど）は null で、直しても元のタグのまま残す
export function articleImageOf(event) {
  const url = httpsUrl(tagValues(event, 'image')[0]);
  return url && !isVideoUrl(url) ? url : null;
}

// 公開した記事（latest）を直した版。同じ d で置き換わる。変えるのは、タイトル・本文・見出しの写真と、本文で足した人・消した人の p タグだけ。
// ほかのタグ（要約、ハッシュタグ、ほかのアプリの印など）と、最初に公開した時刻は残す。変わっていなければ、元のタグと本文をそのまま使う。
// image は、直しはじめたときに欄に出した写真（articleImageOf）。photoUrl が同じなら、写真のタグには触らない
export function buildArticleEdit({ latest, title, text, photoUrl = null, image = null, mentions = [], now }) {
  const name = cleanLine(title, 200);
  const raw = unixLines(text ?? '');
  if (!name || raw.trim() === '') return null;
  let { content } = resolveMentions(raw, mentions, latest.content);
  if (/\r\n/.test(latest.content) && !/(^|[^\r])\n/.test(latest.content)) content = content.replace(/\n/g, '\r\n');

  let tags = latest.tags.map((tag) => [...tag]);
  const oldTitle = tags.find((tag) => tag[0] === 'title');
  if (!oldTitle) tags.push(['title', name]);
  else if (cleanLine(oldTitle[1], 200) !== name) oldTitle.splice(1, oldTitle.length, name);
  if (photoUrl !== image) {
    tags = tags.filter((tag) => tag[0] !== 'image');
    if (httpsUrl(photoUrl)) tags.push(['image', httpsUrl(photoUrl)]);
  }
  if (tagValues({ tags }, 'published_at').length === 0) tags.push(['published_at', String(latest.created_at)]);
  const before = mentionsOf(latest.content);
  const after = mentionsOf(content);
  tags = tags.filter((tag) => tag[0] !== 'p' || !before.includes(tag[1]) || after.includes(tag[1]));
  const tagged = tagValues({ tags }, 'p');
  for (const pubkey of after) if (!before.includes(pubkey) && !tagged.includes(pubkey)) tags.push(['p', pubkey]);
  // 前の版より必ず新しくする（端末の時計が遅れていても、置き換わるように）
  return { kind: KIND.article, created_at: Math.max(now, latest.created_at + 1), tags, content };
}

// タグの重複を消す（同じ種類と値の組）
function dedupe(tags) {
  const seen = new Set();
  return tags.filter((tag) => {
    const key = JSON.stringify(tag);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// リアクション（kind:7）。対象の投稿者（p）と種類（k）を付ける（NIP-25）。
// カスタム絵文字（NIP-30）は、content を :名前: にして、emoji タグに名前と https の画像を付ける。形が合わなければ null
export function buildReactionTemplate({ target, content = HEART, emoji = null, now }) {
  if (!isHex64(target?.id) || !isHex64(target?.pubkey)) return null;
  const tags = [
    ['e', target.id],
    ['p', target.pubkey],
    ['k', String(target.kind ?? KIND.note)],
  ];
  if (emoji) {
    const shortcode = String(emoji.shortcode ?? '');
    const url = httpsUrl(emoji.url);
    if (!SHORTCODE_NAME.test(shortcode) || !url || content !== `:${shortcode}:`) return null;
    tags.push(['emoji', shortcode, url]);
  }
  return { kind: KIND.reaction, created_at: now, tags, content };
}

// 削除の依頼（kind:5）。ご自身のものだけ。リレーによっては残ることがある（画面で伝える）
export function buildDeletionTemplate({ ids, kinds = [], now }) {
  const valid = ids.filter(isHex64);
  if (valid.length === 0) return null;
  const tags = valid.map((id) => ['e', id]);
  for (const kind of unique(kinds)) tags.push(['k', String(kind)]);
  return { kind: KIND.deletion, created_at: now, tags, content: '' };
}

// ブックマーク（e）とフォロー（p）の一覧を変える。最新の一覧に差分だけを当てる。content（暗号化された項目やリレーの案内）と、知らないタグは残す。
// 2つ以上減るとき、1つ以上が0になるときは、送る前に人数を確かめる（confirmed が true なら送る）
export function planListChange({ kind, latest, add = [], remove = [], now, confirmed = false }) {
  const tag = kind === KIND.bookmarks ? 'e' : 'p';
  const base = latest?.tags ?? [];
  const before = unique(tagValues({ tags: base }, tag).filter(isHex64));
  const removeSet = new Set(remove.filter(isHex64));
  const addSet = unique(add.filter(isHex64)).filter((value) => !removeSet.has(value));
  const after = unique([...before.filter((value) => !removeSet.has(value)), ...addSet.filter((value) => !before.includes(value))]);
  const changed = after.length !== before.length || after.some((value) => !before.includes(value));
  if (!changed) return { ok: true, changed: false, before: before.length, after: after.length };
  const shrink = before.length - after.length;
  if ((shrink >= 2 || (before.length >= 1 && after.length === 0)) && !confirmed) {
    return { ok: false, reason: 'confirm', before: before.length, after: after.length };
  }
  const kept = base.filter((item) => !(item[0] === tag && removeSet.has(item[1])));
  const added = after.filter((value) => !before.includes(value)).map((value) => [tag, value]);
  return {
    ok: true,
    changed: true,
    before: before.length,
    after: after.length,
    // 元より必ず新しくする（端末の時計が遅れていても、置き換わるように）
    template: { kind, created_at: Math.max(now, (latest?.created_at ?? 0) + 1), tags: [...kept, ...added], content: latest?.content ?? '' },
  };
}

// 署名されたものが、作った下書きと同じか（作者・種類・時刻・タグ・内容）
function matchesTemplate(signed, template, author) {
  return (
    isValidEvent(signed) &&
    signed.pubkey === author &&
    signed.kind === template.kind &&
    signed.created_at === template.created_at &&
    signed.content === template.content &&
    JSON.stringify(signed.tags) === JSON.stringify(template.tags)
  );
}

// 署名して送る。1つでも受け付けたら成功（flow.publish）。
async function signAndPublish(template, { author, urls }, deps) {
  let signed;
  try {
    signed = await deps.sign(template);
  } catch (error) {
    return keyFailure(error, 'sign-failed');
  }
  if (!matchesTemplate(signed, template, author)) return { ok: false, reason: 'bad-signature' };
  const result = await deps.publish(signed, urls);
  if (result.accepted.length === 0) return { ok: false, reason: 'rejected', rejected: result.rejected };
  return { ok: true, event: signed, accepted: result.accepted, rejected: result.rejected };
}

// 書き込みは一つずつ順に行う。同じ一覧を同時に書くと、片方の変更が消えるため（新しい方が勝つ）
let queue = Promise.resolve();
function serialized(task) {
  const run = queue.then(task).catch(() => ({ ok: false, reason: 'failed' }));
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

// 1件の書き込み（投稿・リアクション・削除）。template は、作ったときの時刻で作った下書き
export function writeSigned({ template, author, urls }, deps) {
  return serialized(async () => {
    if (!isHex64(author)) return { ok: false, reason: 'no-account' };
    if (!template) return { ok: false, reason: 'bad-template' };
    if (!urls.length) return { ok: false, reason: 'rejected' };
    return signAndPublish(template, { author, urls }, deps);
  });
}

// 予約（schedule.js）のために、送らずに署名だけをする。created_at は送る時刻。署名したものを event で返す
export function signOnly({ template, author }, deps) {
  return serialized(async () => {
    if (!isHex64(author)) return { ok: false, reason: 'no-account' };
    if (!template) return { ok: false, reason: 'bad-template' };
    let signed;
    try {
      signed = await deps.sign(template);
    } catch (error) {
      return keyFailure(error, 'sign-failed');
    }
    return matchesTemplate(signed, template, author) ? { ok: true, event: signed } : { ok: false, reason: 'bad-signature' };
  });
}

// リストの変更（ブックマーク、フォロー）。送る直前に、書き込み用リレーと yabu.me から最新を取り直す。
//   readUrls：最新を読むリレー（省けば送り先と同じ）。
//   known：端末が知っている最新の一覧。読み直したものがこれより古ければ、書かない（新しい変更を消さないため）。
//   expectExisting：一覧があるはずのとき true。読み直して見つからなければ書かない。
export function writeList({ kind, author, urls, readUrls = urls, add = [], remove = [], confirmed = false, known = null, expectExisting = false }, deps) {
  return serialized(async () => {
    if (!isHex64(author)) return { ok: false, reason: 'no-account' };
    if (kind !== KIND.bookmarks && kind !== KIND.follows) return { ok: false, reason: 'bad-template' };
    if (!urls.length) return { ok: false, reason: 'rejected' };
    const { events, reached } = await deps.query(readUrls, [{ kinds: [kind], authors: [author] }]);
    if (reached === 0) return { ok: false, reason: 'no-read' };
    const latest = newest(events.filter((event) => event.kind === kind && event.pubkey === author));
    if (latest === null && expectExisting) return { ok: false, reason: 'no-latest' };
    if (known && (latest === null || isNewer(known, latest))) return { ok: false, reason: 'no-read' };
    const plan = planListChange({ kind, latest, add, remove, now: deps.now(), confirmed });
    if (!plan.ok) return plan;
    if (!plan.changed) return { ok: true, changed: false, latest };
    const sent = await signAndPublish(plan.template, { author, urls }, deps);
    return sent.ok ? { ...sent, changed: true, created: latest === null, before: plan.before, after: plan.after } : sent;
  });
}

// ご自身の記事の、いまの版を読む。known は端末が知っている版（リレーが古い版しか返さないときに使う）。
// リレーに一つもなければ、消したものかもしれないので null
export async function latestArticle({ author, identifier, urls, known = null }, deps) {
  const { events, reached } = await deps.query(urls, [{ kinds: [KIND.article], authors: [author], '#d': [identifier] }]);
  const found = newest(events.filter((event) => event.kind === KIND.article && event.pubkey === author && (tagValues(event, 'd')[0] ?? '') === identifier));
  return { reached, latest: found && known && isNewer(known, found) ? known : found };
}

// 公開した記事を直す。送る直前にいまの版を読み直し、それに直したところだけを当てる。
// base は、直しはじめた版（id）。それより新しい版が出ていたら、送らずに reason: 'newer' と、その版（latest）を返す
export function writeArticleEdit({ author, identifier, base, urls, readUrls = urls, known = null, edit }, deps) {
  return serialized(async () => {
    if (!isHex64(author)) return { ok: false, reason: 'no-account' };
    if (!urls.length) return { ok: false, reason: 'rejected' };
    const { latest, reached } = await latestArticle({ author, identifier, urls: readUrls, known }, deps);
    if (reached === 0) return { ok: false, reason: 'no-read' };
    if (!latest) return { ok: false, reason: 'no-article' };
    if (latest.id !== base.id) return isNewer(latest, base) ? { ok: false, reason: 'newer', latest } : { ok: false, reason: 'no-article' };
    const template = buildArticleEdit({ ...edit, latest, now: deps.now() });
    if (!template) return { ok: false, reason: 'empty-article' };
    const same = template.content === latest.content && JSON.stringify(template.tags) === JSON.stringify(latest.tags);
    return same ? { ok: false, reason: 'nothing-to-change' } : signAndPublish(template, { author, urls }, deps);
  });
}

// ブロックの一覧（kind:10000）の変更。ブロックした人は、暗号化して自分だけに見える部分に入れる（オーナーの決定、2026-12-25）。
// 送る直前に最新を取り直し、差分だけを当てる。どのリレーからも読めない・端末が知っている版（known）より古い版しか返らない・
// 暗号化された部分を開けないときは、書かない（ほかのアプリで入れた人を消さないため）。
// deps.open と deps.seal は、自分宛ての復号と暗号化。戻り値の plain は、暗号化した部分の中身（端末に残して、開き直さないため）。
export function writeBlocks({ author, urls, readUrls = urls, add = [], remove = [], known = null }, deps) {
  return serialized(async () => {
    if (!isHex64(author)) return { ok: false, reason: 'no-account' };
    if (!urls.length) return { ok: false, reason: 'rejected' };
    const { events, reached } = await deps.query(readUrls, [{ kinds: [KIND.blocks], authors: [author] }]);
    if (reached === 0) return { ok: false, reason: 'no-read' };
    const latest = newest(events.filter((event) => event.kind === KIND.blocks && event.pubkey === author));
    if (known && (latest === null || isNewer(known, latest))) return { ok: false, reason: 'no-read' };
    if (latest === null && reached * 2 <= readUrls.length) return { ok: false, reason: 'no-read' };
    let priv = [];
    if (latest?.content.trim()) {
      try {
        priv = parsePrivate(await deps.open(latest.content));
      } catch (error) {
        return keyFailure(error, 'no-open');
      }
    }
    const draft = changeBlocks(latest, priv, { add, remove }, deps.now());
    if (!draft) return { ok: true, changed: false, latest, plain: priv.length ? JSON.stringify(priv) : '' };
    const { plain, ...template } = draft;
    let content;
    try {
      content = plain ? await deps.seal(plain) : '';
    } catch (error) {
      return keyFailure(error, 'sign-failed');
    }
    const sent = await signAndPublish({ ...template, content }, { author, urls }, deps);
    return sent.ok ? { ...sent, changed: true, plain } : sent;
  });
}
