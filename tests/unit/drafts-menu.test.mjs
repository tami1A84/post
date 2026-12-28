// 下書きの「…」：下書きの削除だけを出し、確かめてから消す（pattern.inbox）
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

// シートを組み立てるのに要る分だけの、小さな代わりの文書
class FakeNode {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attributes: {}, listeners: {}, className: '', style: {}, own: '' });
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  get textContent() {
    return this.own + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    this.own = String(value);
    this.children = [];
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  addEventListener(name, run) {
    this.listeners[name] = run;
  }
  remove() {
    root.children = root.children.filter((child) => child !== this);
  }
  showModal() {}
  close() {}
}
const root = new FakeNode('div');
const make = (tag) => new FakeNode(tag);
globalThis.Node ??= FakeNode;
globalThis.document ??= {
  createElement: make,
  createElementNS: (_, tag) => make(tag),
  createTextNode: (value) => Object.assign(make('#text'), { own: value }),
  getElementById: () => root,
  documentElement: make('html'),
  body: make('body'),
};
globalThis.location ??= { hash: '', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollY: 0 };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const { getState, resetAccount, subscribe, update } = await import('../../app/store.js');
const { dismissSheet, openSheet, renderSheets } = await import('../../app/screens/sheets.js');
subscribe(() => renderSheets(getState()));

const all = (node) => [node, ...node.children.flatMap(all)];
const labels = () => all(root).filter((node) => node.tag === 'button').map((node) => node.textContent);
const press = (label) => {
  const button = all(root).find((node) => node.tag === 'button' && node.textContent.startsWith(label));
  assert.ok(button, `「${label}」がない：${labels().join('、')}`);
  button.listeners.click();
};
const ids = () => getState().local.drafts.map((draft) => draft.id);
const setDrafts = (...drafts) => update({ local: { ...getState().local, drafts } });
const draft = (id, updated, more = {}) => ({ id, text: `本文${id}`, replyTo: null, quote: null, mentions: [], photoUrl: null, updated, ...more });
const openMenu = (box = 'drafts') => openSheet({ kind: 'box-menu', box });

beforeEach(() => {
  dismissSheet();
  resetAccount();
});

test('下書きの「…」：1件なら「下書きを削除」だけ。確かめるまで消さない', () => {
  setDrafts(draft('a', 10));
  openMenu();
  assert.deepEqual(labels(), ['下書きを削除', '閉じる']);
  press('下書きを削除');
  assert.ok(root.textContent.includes('「本文a」を削除します。元には戻せません。'));
  assert.deepEqual(ids(), ['a']);
  press('やめる');
  assert.deepEqual(ids(), ['a']);
  assert.equal(root.children.length, 0);

  openMenu();
  press('下書きを削除');
  press('下書きを削除');
  assert.deepEqual(ids(), []);
  assert.equal(root.children.length, 0);
});

test('下書きの「…」：選んで一件ずつ消し、残っていれば続けて選べる。並びは一覧と同じ', () => {
  setDrafts(draft('a', 10), draft('b', 30), draft('c', 20, { text: '', photoUrl: 'https://example.com/a.jpg' }));
  openMenu();
  assert.deepEqual(labels(), ['下書きを選んで削除', 'すべての下書きを削除', '閉じる']);
  press('下書きを選んで削除');
  const rows = labels().slice(1); // 先頭は、見出しの右の「閉じる」
  assert.deepEqual(rows.length, 3);
  ['本文b', '（写真のみ）', '本文a'].forEach((head, index) => assert.ok(rows[index].startsWith(head)));
  press('本文b');
  press('下書きを削除');
  assert.deepEqual(ids(), ['a', 'c']);
  press('（写真のみ）');
  press('下書きを削除');
  press('本文a');
  press('下書きを削除');
  assert.deepEqual(ids(), []);
  assert.equal(root.children.length, 0);
});

test('すべての下書きを削除：件数を見せて確かめ、確かめているあいだに増えた下書きは残す', () => {
  setDrafts(draft('a', 10), draft('b', 20));
  openMenu();
  press('すべての下書きを削除');
  assert.ok(root.textContent.includes('2件の下書きを削除します。元には戻せません。'));
  setDrafts(draft('new', 30), ...getState().local.drafts);
  press('すべての下書きを削除');
  assert.deepEqual(ids(), ['new']);
});

test('下書きがないときは、その一文だけ。長い本文は、確かめる文では省く', () => {
  openMenu();
  assert.deepEqual(labels(), ['閉じる']);
  assert.ok(root.textContent.includes('下書きはありません。'));
  setDrafts(draft('a', 10, { text: 'あ'.repeat(200) }));
  press('下書きを削除');
  assert.ok(root.textContent.includes(`「${'あ'.repeat(60)}…」`));
});

test('ほかの箱の「…」は、受信ボックスの編集のまま', () => {
  for (const box of ['vip', 'sent', 'scheduled', 'bookmarks', 'mutes']) {
    openMenu(box);
    assert.deepEqual(labels(), ['受信ボックスを編集', '閉じる']);
  }
});
