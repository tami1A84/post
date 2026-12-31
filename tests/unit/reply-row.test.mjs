// 一覧の返信の行：誰への返信でも「返信先：○○」を出し、ふつうの投稿・引用・メンションには出さない（pattern.inbox）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, CAROL, keyFrom, signed } from './helpers.mjs';

class FakeNode {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attributes: {}, className: '', style: {}, dataset: {}, own: '' });
  }
  get textContent() {
    return this.own + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    this.own = String(value);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
    if (name === 'class') this.className = value;
  }
  addEventListener() {}
}
const make = (tag) => new FakeNode(tag);
globalThis.Node ??= FakeNode;
globalThis.document ??= {
  createElement: make,
  createElementNS: (_, tag) => make(tag),
  createTextNode: (value) => Object.assign(make('#text'), { own: value }),
};
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const { boxRows, filterRows, repliesOf } = await import('../../app/model.js');
const { noteRow } = await import('../../app/screens/rows.js');

const DAVE = keyFrom('4'.repeat(64));
const TIME = 1_700_000_000;
const UNKNOWN = 'f'.repeat(64); // 手元にない投稿
const named = (key, name) => [key.pubkey, signed(key, { kind: 0, content: JSON.stringify({ name }) })];

function stateWith(notes, { bookmarks = [], vip = [] } = {}) {
  return {
    me: { pubkey: ALICE.pubkey },
    profile: null,
    follows: new Set([BOB.pubkey]),
    mutesEvent: null,
    bookmarksEvent: { tags: bookmarks.map((id) => ['e', id]) },
    notes: new Map(notes.map((event) => [event.id, event])),
    articles: new Map(),
    reactions: new Map(),
    profiles: new Map([named(BOB, 'ボブ'), named(CAROL, 'キャロル')]),
    pending: new Map(),
    local: { read: new Set(), baseline: 0, vip, drafts: [], scheduled: [] },
  };
}

const all = (node) => [node, ...(node.children ?? []).flatMap(all)];
const lineIn = (node) => all(node).find((child) => child.className === 'row__reply')?.textContent ?? null;
const stampIn = (node) => all(node).find((child) => child.className === 'row__stamp')?.attributes['aria-label'] ?? null;
const show = (event, others = []) => {
  const state = stateWith([event, ...others]);
  const node = noteRow(state, boxRows(state, 'inbox').find((row) => row.id === event.id));
  return { line: lineIn(node), stamp: stampIn(node) };
};
const byBob = (tags, content = '本文') => signed(BOB, { content, tags, created_at: TIME });
const p = (...keys) => keys.map((key) => ['p', key.pubkey]);

test('ほかの人への返信にも「返信先」が出る。「あなた宛て」の印は付けない', () => {
  assert.deepEqual(show(byBob([['e', UNKNOWN, '', 'root'], ...p(CAROL)])), { line: '返信先：キャロル', stamp: null });
  assert.deepEqual(show(byBob([['e', UNKNOWN], ...p(CAROL)])), { line: '返信先：キャロル', stamp: null });
});

test('自分への返信と、自分がした返信', () => {
  assert.deepEqual(show(byBob([['e', UNKNOWN, '', 'root'], ...p(ALICE)])), { line: '返信先：自分', stamp: '返信' });
  const mine = signed(ALICE, { content: 'はい', tags: [['e', UNKNOWN, '', 'root'], ...p(BOB)], created_at: TIME });
  assert.deepEqual(show(mine), { line: '返信先：ボブ', stamp: null });
});

test('ふつうの投稿・メンション・引用には出さない', () => {
  assert.deepEqual(show(byBob([])), { line: null, stamp: null });
  assert.deepEqual(show(byBob(p(CAROL))), { line: null, stamp: null });
  assert.deepEqual(show(byBob(p(ALICE))), { line: null, stamp: 'メンション' });
  assert.deepEqual(show(byBob([['q', UNKNOWN, '', CAROL.pubkey], ...p(CAROL)])), { line: null, stamp: null });
  assert.deepEqual(show(byBob([['e', UNKNOWN, '', 'mention'], ...p(CAROL)])), { line: null, stamp: null });
});

test('会話に何人もいるとき：手元の返信先か、e タグの人で決める。決められなければ「返信」だけ', () => {
  const parent = signed(CAROL, { content: '返信先', created_at: TIME - 1 });
  const crowd = p(DAVE, CAROL);
  assert.equal(show(byBob([['e', UNKNOWN, '', 'root'], ['e', parent.id, '', 'reply'], ...crowd]), [parent]).line, '返信先：キャロル');
  assert.equal(show(byBob([['e', UNKNOWN, '', 'reply', CAROL.pubkey], ...crowd])).line, '返信先：キャロル');
  assert.equal(show(byBob([['e', UNKNOWN, '', 'root'], ...crowd])).line, '返信');
});

test('自分の投稿に続けた返信：p タグがなくても、投稿が手元にあれば名前、なければ「返信」', () => {
  const first = signed(BOB, { content: 'ひとつめ', created_at: TIME - 1 });
  assert.equal(show(byBob([['e', first.id, '', 'root']]), [first]).line, '返信先：ボブ');
  assert.equal(show(byBob([['e', UNKNOWN, '', 'root']])).line, '返信');
});

test('名前をまだ読めていない人は、省略した Nostr ID で出す', () => {
  assert.match(show(byBob([['e', UNKNOWN, '', 'root'], ...p(DAVE)])).line, /^返信先：npub1/);
});

test('VIP・送信済み・ブックマーク・人の投稿の一覧でも出る。「フォロー」には、返信は入らず、引用は入る', () => {
  const reply = byBob([['e', UNKNOWN, '', 'root'], ...p(CAROL)]);
  const mine = signed(ALICE, { content: 'はい', tags: reply.tags, created_at: TIME });
  const state = stateWith([reply, mine], { bookmarks: [reply.id], vip: [BOB.pubkey] });
  for (const box of ['vip', 'sent', 'bookmarks', `person:${BOB.pubkey}`]) {
    assert.deepEqual(boxRows(state, box).map((row) => lineIn(noteRow(state, row))), ['返信先：キャロル'], box);
  }
  const quote = byBob([['e', UNKNOWN, '', 'mention']], '引用');
  const inbox = stateWith([reply, quote]);
  assert.deepEqual(filterRows(inbox, boxRows(inbox, 'inbox'), { filter: 'follow' }).map((row) => row.id), [quote.id]);
});

test('読む画面の「返信 N件」では、どれも同じ投稿への返信なので出さない', () => {
  const parent = signed(CAROL, { content: '投稿', created_at: TIME - 1 });
  const reply = byBob([['e', parent.id, '', 'root'], ...p(CAROL)]);
  const state = stateWith([parent, reply]);
  const [row] = repliesOf(state, parent.id);
  assert.equal(lineIn(noteRow(state, row, { parent: false })), null);
});
