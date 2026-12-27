import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND,
  buildDeletionTemplate,
  buildNoteTemplate,
  buildReactionTemplate,
  planListChange,
  reasonText,
  writeList,
  writeSigned,
} from '../../app/write.js';
import { decodeEntity, neventFromHex, npubFromHex } from '../../app/bech32.js';
import { noteIdsOf, previewOf } from '../../app/content.js';
import { ALICE, BOB, CAROL, signed } from './helpers.mjs';

const NOW = 1_700_000_100;
const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const ID_C = 'c'.repeat(64);

test('投稿の下書き：本文が空なら作らない。@名前 は nostr:npub と p タグに変える', () => {
  assert.equal(buildNoteTemplate({ text: '   ', now: NOW }), null);
  const template = buildNoteTemplate({ text: 'やあ @けんた、元気？', mentions: [{ name: 'けんた', pubkey: BOB.pubkey }], now: NOW });
  assert.equal(template.kind, KIND.note);
  assert.equal(template.content, `やあ nostr:${npubFromHex(BOB.pubkey)}、元気？`);
  assert.deepEqual(template.tags, [['p', BOB.pubkey]]);
});

test('名前が本文に無いメンションは、タグを付けない', () => {
  const template = buildNoteTemplate({ text: '本文だけ', mentions: [{ name: 'だれか', pubkey: BOB.pubkey }], now: NOW });
  assert.deepEqual(template.tags, []);
});

test('「@npub1…」は、候補から選んでいなくても（フォローしていない人でも）nostr:npub と p タグに変える', () => {
  const bob = npubFromHex(BOB.pubkey);
  const carol = npubFromHex(CAROL.pubkey);
  const build = (text, rest = {}) => buildNoteTemplate({ text, now: NOW, ...rest });

  const one = build(`こんにちは@${bob}さん、元気？`);
  assert.equal(one.content, `こんにちはnostr:${bob}さん、元気？`);
  assert.deepEqual(one.tags, [['p', BOB.pubkey]]);

  const two = build(`@${bob} @${carol}\n@${bob.toUpperCase()}`);
  assert.equal(two.content, `nostr:${bob} nostr:${carol}\nnostr:${bob}`);
  assert.deepEqual(two.tags, [['p', BOB.pubkey], ['p', CAROL.pubkey]], '同じ人の p タグは一つ');

  // 候補から選んだ短い名前（n）が、「@npub1…」の頭に当たらない
  const mixed = build(`@${bob} と @n へ`, { mentions: [{ name: 'n', pubkey: CAROL.pubkey }] });
  assert.equal(mixed.content, `nostr:${bob} と nostr:${carol} へ`);
  assert.deepEqual(mixed.tags.map((tag) => tag[1]).sort(), [BOB.pubkey, CAROL.pubkey].sort());
});

test('はじめから nostr:npub… と書かれている人にも、p タグを付ける（本文は変えない）', () => {
  const text = `これは nostr:${npubFromHex(BOB.pubkey)} の話`;
  const template = buildNoteTemplate({ text, now: NOW });
  assert.equal(template.content, text);
  assert.deepEqual(template.tags, [['p', BOB.pubkey]]);
});

test('リンクの中の npub、メールアドレスの形、形の合わない npub、@ のない npub は、文字のまま（p タグも付けない）', () => {
  const bob = npubFromHex(BOB.pubkey);
  const broken = `${bob.slice(0, -1)}${bob.endsWith('q') ? 'p' : 'q'}`;
  for (const text of [
    `https://example.com/${bob}`,
    `https://example.com/@${bob}`,
    `https://example.com/?to=@${bob}&x=1`,
    `example.com/@${bob}`,
    `name@${bob}`,
    `@${bob}@example.com`,
    `@${bob}x`,
    `@${broken}`,
    `@${bob.slice(0, 40)}`,
    bob,
  ]) {
    const template = buildNoteTemplate({ text, now: NOW });
    assert.equal(template.content, text);
    assert.deepEqual(template.tags, [], text);
  }
  const link = `https://example.com/@${bob}`;
  assert.equal(buildNoteTemplate({ text: `${link} @${bob}`, now: NOW }).content, `${link} nostr:${bob}`, 'リンクのあとのメンションだけを替える');
});

test('「@npub1…」は、返信と引用でも同じに働く。返信先の人なら、p タグは増えない', () => {
  const bob = npubFromHex(BOB.pubkey);
  const parent = { id: ID_A, pubkey: BOB.pubkey, tags: [] };
  const template = buildNoteTemplate({ text: `@${bob} @${npubFromHex(CAROL.pubkey)}`, replyTo: parent, quote: { id: ID_C, pubkey: ALICE.pubkey }, now: NOW });
  assert.deepEqual(template.tags.filter((tag) => tag[0] === 'p'), [['p', BOB.pubkey], ['p', CAROL.pubkey]]);
  assert.ok(template.content.startsWith(`nostr:${bob} nostr:npub1`));
  assert.deepEqual(noteIdsOf(template.content), [ID_C]);
});

test('返信は NIP-10 のタグ（root と reply）、引用は q タグ', () => {
  const parent = { id: ID_A, pubkey: BOB.pubkey, tags: [] };
  const template = buildNoteTemplate({ text: '返信', replyTo: parent, quote: { id: ID_C }, now: NOW });
  // 親にタグが無いときは、親そのものが root（reply は同じなので、一つだけ付ける）
  assert.deepEqual(template.tags.filter((tag) => tag[0] === 'e'), [['e', ID_A, '', 'root']]);
  assert.ok(template.tags.some((tag) => tag[0] === 'p' && tag[1] === BOB.pubkey));
  assert.ok(template.tags.some((tag) => tag[0] === 'q' && tag[1] === ID_C));
});

test('引用は、本文の末尾の nostr:nevent と q タグ（NIP-18）。本文が同じ投稿を指していれば足さない', () => {
  const quote = { id: ID_C, pubkey: BOB.pubkey, kind: 1 };
  const template = buildNoteTemplate({ text: 'これ、いいね\n', quote, now: NOW });
  const [body, ref] = template.content.split('\n');
  assert.equal(body, 'これ、いいね');
  const entity = decodeEntity(ref.slice('nostr:'.length));
  assert.deepEqual([entity.type, entity.hex, entity.author, entity.kind], ['nevent', ID_C, BOB.pubkey, 1]);
  assert.deepEqual(noteIdsOf(template.content), [ID_C], '読む画面は、本文の参照から引用を出す');
  assert.equal(previewOf(template.content), 'これ、いいね', '一覧や引用の頭には、参照の文字を出さない');
  assert.deepEqual(template.tags, [['q', ID_C, '', BOB.pubkey]]);

  const written = `見て nostr:${neventFromHex(ID_C)}`;
  assert.equal(buildNoteTemplate({ text: written, quote, now: NOW }).content, written);
  assert.equal(buildNoteTemplate({ text: '   ', quote, now: NOW }), null, '引用だけでは送らない');
});

test('リアクション：対象の投稿（e）、投稿者（p）、種類（k）。既定はハート（+）', () => {
  const template = buildReactionTemplate({ target: { id: ID_A, pubkey: BOB.pubkey, kind: 1 }, now: NOW });
  assert.equal(template.kind, KIND.reaction);
  assert.equal(template.content, '+');
  assert.deepEqual(template.tags, [['e', ID_A], ['p', BOB.pubkey], ['k', '1']]);
  assert.equal(buildReactionTemplate({ target: { id: 'bad', pubkey: BOB.pubkey }, now: NOW }), null);
});

test('カスタム絵文字のリアクション（NIP-30）：content は :名前:、emoji タグに名前と https の画像。形が合わなければ作らない', () => {
  const target = { id: ID_A, pubkey: BOB.pubkey, kind: 1 };
  const emoji = { shortcode: 'party', url: 'https://img.example/party.png' };
  const template = buildReactionTemplate({ target, content: ':party:', emoji, now: NOW });
  assert.equal(template.content, ':party:');
  assert.deepEqual(template.tags, [
    ['e', ID_A],
    ['p', BOB.pubkey],
    ['k', '1'],
    ['emoji', 'party', 'https://img.example/party.png'],
  ]);
  assert.equal(buildReactionTemplate({ target, content: ':party:', emoji: { ...emoji, url: 'http://img.example/party.png' }, now: NOW }), null, 'https 以外の画像は送らない');
  assert.equal(buildReactionTemplate({ target, content: ':other:', emoji, now: NOW }), null, 'content と名前が違えば送らない');
  assert.equal(buildReactionTemplate({ target, content: ':a b:', emoji: { shortcode: 'a b', url: emoji.url }, now: NOW }), null, '名前は英数字と _ と - だけ');
  assert.equal(buildReactionTemplate({ target, content: ':blob-cat:', emoji: { shortcode: 'blob-cat', url: emoji.url }, now: NOW })?.tags.at(-1)?.[1], 'blob-cat', '- を含む名前も送れる');
});

test('投稿のカスタム絵文字（NIP-30）：本文の :名前: のうち、一覧にあって https の画像があるものだけ emoji タグを付ける。同じ名前は一つ', () => {
  const emojis = [
    { shortcode: 'party', url: 'https://img.example/party.png' },
    { shortcode: 'plain', url: 'http://img.example/plain.png' },
  ];
  const template = buildNoteTemplate({ text: ':party: と :party: と :plain: と :missing: です', emojis, now: NOW });
  assert.equal(template.content, ':party: と :party: と :plain: と :missing: です', '本文は変えない');
  assert.deepEqual(template.tags, [['emoji', 'party', 'https://img.example/party.png']]);
});

test('投稿のカスタム絵文字：一覧が無ければ、:名前: は文字のまま（タグを付けない）', () => {
  const template = buildNoteTemplate({ text: 'こんにちは :party:', now: NOW });
  assert.equal(template.content, 'こんにちは :party:');
  assert.deepEqual(template.tags, []);
});

test('削除：ご自身の id を e タグに、種類を k タグに', () => {
  const template = buildDeletionTemplate({ ids: [ID_A, 'x'], kinds: [1, 1], now: NOW });
  assert.equal(template.kind, KIND.deletion);
  assert.deepEqual(template.tags, [['e', ID_A], ['k', '1']]);
  assert.equal(buildDeletionTemplate({ ids: ['x'], now: NOW }), null);
});

test('リストの変更：差分だけを当て、知らないタグと内容は残す', () => {
  const latest = { content: 'secret-blob', tags: [['e', ID_A], ['e', ID_B], ['t', 'other']] };
  const plan = planListChange({ kind: KIND.bookmarks, latest, add: [ID_C], remove: [ID_A], now: NOW });
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, true);
  assert.equal(plan.template.content, 'secret-blob');
  assert.deepEqual(plan.template.tags, [['e', ID_B], ['t', 'other'], ['e', ID_C]]);
});

test('リストが変わらないなら、送らない', () => {
  const latest = { content: '', tags: [['p', BOB.pubkey]] };
  const plan = planListChange({ kind: KIND.follows, latest, add: [BOB.pubkey], now: NOW });
  assert.equal(plan.changed, false);
  assert.equal(plan.template, undefined);
});

test('2人以上減るとき、または1人以上が0になるときは、確認を求める', () => {
  const latest = { content: '', tags: [['p', ALICE.pubkey], ['p', BOB.pubkey], ['p', CAROL.pubkey]] };
  assert.equal(planListChange({ kind: KIND.follows, latest, remove: [ALICE.pubkey, BOB.pubkey], now: NOW }).reason, 'confirm');
  assert.equal(planListChange({ kind: KIND.follows, latest: { content: '', tags: [['p', ALICE.pubkey]] }, remove: [ALICE.pubkey], now: NOW }).reason, 'confirm');
  const confirmed = planListChange({ kind: KIND.follows, latest, remove: [ALICE.pubkey, BOB.pubkey], now: NOW, confirmed: true });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.after, 1);
});

test('署名の結果が下書きと違えば、送らずに止める', async () => {
  let published = false;
  const template = buildReactionTemplate({ target: { id: ID_A, pubkey: BOB.pubkey, kind: 1 }, now: NOW });
  const result = await writeSigned(
    { template, author: ALICE.pubkey, urls: ['wss://r.example'] },
    {
      sign: async () => signed(ALICE, { kind: 7, content: '+', tags: [['e', ID_B]], created_at: NOW }),
      publish: async () => {
        published = true;
        return { accepted: ['wss://r.example'], rejected: [] };
      },
      now: () => NOW,
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bad-signature');
  assert.equal(published, false);
});

test('ユーザーが署名を取り消したときは、取り消しとして伝える', async () => {
  const template = buildReactionTemplate({ target: { id: ID_A, pubkey: BOB.pubkey, kind: 1 }, now: NOW });
  const result = await writeSigned(
    { template, author: ALICE.pubkey, urls: ['wss://r.example'] },
    {
      sign: async () => {
        throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
      },
      publish: async () => ({ accepted: [], rejected: [] }),
      now: () => NOW,
    },
  );
  assert.equal(result.reason, 'sign-cancelled');
});

test('拡張機能か署名アプリが理由を持っているときは、その文を出す（文の終わりの「。」は、呼ぶ側が付ける）', async () => {
  const template = buildReactionTemplate({ target: { id: ID_A, pubkey: BOB.pubkey, kind: 1 }, now: NOW });
  const sign = async () => {
    throw Object.assign(new Error('拡張機能が署名しませんでした。'), { name: 'SignerError' });
  };
  const publish = () => assert.fail('送ってはいけない');
  const result = await writeSigned({ template, author: ALICE.pubkey, urls: ['wss://r.example'] }, { sign, publish, now: () => NOW });
  assert.equal(reasonText(result), '拡張機能が署名しませんでした');
});

test('どのリレーも受け付けなければ、失敗として伝える', async () => {
  const template = buildReactionTemplate({ target: { id: ID_A, pubkey: BOB.pubkey, kind: 1 }, now: NOW });
  const result = await writeSigned(
    { template, author: ALICE.pubkey, urls: ['wss://r.example'] },
    {
      sign: async (t) => signed(ALICE, { kind: t.kind, content: t.content, tags: t.tags, created_at: t.created_at }),
      publish: async () => ({ accepted: [], rejected: [{ url: 'wss://r.example', message: 'blocked' }] }),
      now: () => NOW,
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'rejected');
});

test('リストの書き込み：送る直前に最新を読み、差分を当てて送る', async () => {
  const latest = signed(ALICE, { kind: KIND.bookmarks, tags: [['e', ID_A]], created_at: NOW - 5 });
  let sentTemplate = null;
  const result = await writeList(
    { kind: KIND.bookmarks, author: ALICE.pubkey, urls: ['wss://r.example'], add: [ID_B] },
    {
      query: async () => ({ events: [latest], reached: 1 }),
      sign: async (template) => {
        sentTemplate = template;
        return signed(ALICE, { kind: template.kind, content: template.content, tags: template.tags, created_at: template.created_at });
      },
      publish: async () => ({ accepted: ['wss://r.example'], rejected: [] }),
      now: () => NOW,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(sentTemplate.tags, [['e', ID_A], ['e', ID_B]]);
});

test('最新の一覧が読めなければ、書き込まない', async () => {
  const result = await writeList(
    { kind: KIND.follows, author: ALICE.pubkey, urls: ['wss://r.example'], add: [BOB.pubkey] },
    { query: async () => ({ events: [], reached: 0 }), sign: async () => null, publish: async () => ({ accepted: [], rejected: [] }), now: () => NOW },
  );
  assert.equal(result.reason, 'no-read');
});

// フォロー（kind:3）の書き込み。送ったものを sent に残す
function followDeps({ events = [], reached = 1 }, sent = []) {
  return {
    query: async () => ({ events, reached }),
    sign: async (template) => signed(ALICE, template),
    publish: async (event) => {
      sent.push(event);
      return { accepted: ['wss://r.example'], rejected: [] };
    },
    now: () => NOW,
  };
}
const follow = (extra, deps) => writeList({ kind: KIND.follows, author: ALICE.pubkey, urls: ['wss://r.example'], ...extra }, deps);

test('フォロー：最新の一覧に足し、content と、p タグの余分な項目と、ほかのタグは残す', async () => {
  const tags = [['p', CAROL.pubkey, 'wss://c.example', 'きゃろる'], ['t', 'x']];
  const latest = signed(ALICE, { kind: 3, tags, content: '{"wss://r.example":{}}', created_at: NOW + 50 });
  const sent = [];
  const result = await follow({ add: [BOB.pubkey] }, followDeps({ events: [latest] }, sent));
  assert.equal(result.ok, true);
  assert.deepEqual(sent[0].tags, [...tags, ['p', BOB.pubkey]]);
  assert.equal(sent[0].content, latest.content);
  assert.equal(sent[0].created_at, latest.created_at + 1, '端末の時計が遅れていても、元より新しくする');
});

test('フォローを外す：その人の p タグだけを消す。0人になるときは確認する', async () => {
  const two = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey], ['p', CAROL.pubkey]], created_at: NOW - 5 });
  const sent = [];
  await follow({ remove: [BOB.pubkey] }, followDeps({ events: [two] }, sent));
  assert.deepEqual(sent[0].tags, [['p', CAROL.pubkey]]);
  const one = signed(ALICE, { kind: 3, tags: [['p', BOB.pubkey]], created_at: NOW - 5 });
  const result = await follow({ remove: [BOB.pubkey] }, followDeps({ events: [one] }, sent));
  assert.equal(result.reason, 'confirm');
  assert.equal(sent.length, 1);
});

test('フォロー：あるはずの一覧が見つからない・読んだ一覧が古いときは、送らない', async () => {
  const sent = [];
  const missing = await follow({ add: [BOB.pubkey], expectExisting: true }, followDeps({}, sent));
  assert.equal(missing.reason, 'no-latest');
  const old = signed(ALICE, { kind: 3, tags: [['p', CAROL.pubkey]], created_at: NOW - 100 });
  const known = signed(ALICE, { kind: 3, tags: [['p', CAROL.pubkey], ['p', ALICE.pubkey]], created_at: NOW - 5 });
  const stale = await follow({ add: [BOB.pubkey], known }, followDeps({ events: [old] }, sent));
  assert.equal(stale.reason, 'no-read');
  assert.equal(sent.length, 0);
});

test('フォロー：読み終わって0人のときは最初の一覧を作り、もうフォローしていれば送らず一覧を返す', async () => {
  const sent = [];
  const first = await follow({ add: [BOB.pubkey] }, followDeps({}, sent));
  assert.equal(first.created, true);
  assert.deepEqual(sent[0].tags, [['p', BOB.pubkey]]);
  const same = await follow({ add: [BOB.pubkey] }, followDeps({ events: [sent[0]] }, sent));
  assert.equal(same.changed, false);
  assert.equal(same.latest.id, sent[0].id);
  assert.equal(sent.length, 1);
});
