// 受信の種類・フィルター・検索を替えたら、一覧を先頭から見せる（platform.safari）。
// 位置を動かすのは、その切り替えのときだけ。最初に描くときと、読んでいる途中の更新では動かさない
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALICE, BOB, signed } from './helpers.mjs';

// 一覧を組み立てるのに要る分だけの、小さな代わりの文書
class FakeNode {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attributes: {}, listeners: {}, className: '', style: { setProperty() {} }, dataset: {}, own: '' });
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
  removeAttribute(name) {
    delete this.attributes[name];
  }
  addEventListener(name, run) {
    this.listeners[name] = run;
  }
  contains() {
    return false;
  }
  querySelectorAll() {
    return [];
  }
}
const make = (tag) => new FakeNode(tag);
let pane = null; // 3列のときの、スクロールする一覧
let scrollEvents = 0;
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: make,
  createElementNS: (_, tag) => make(tag),
  createTextNode: (value) => Object.assign(make('#text'), { own: value }),
  querySelector: () => pane,
  documentElement: make('html'),
  body: make('body'),
  activeElement: null,
};
globalThis.location = { hash: '#/box/inbox', href: 'https://post.atwig.xyz/', origin: 'https://post.atwig.xyz', hostname: 'post.atwig.xyz', protocol: 'https:' };
globalThis.window = {
  scrollY: 0,
  innerHeight: 800,
  scrollTo(first, y) {
    this.scrollY = typeof first === 'object' ? first.top : y;
  },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent(event) {
    if (event.type === 'scroll') scrollEvents += 1;
  },
  matchMedia: () => ({ matches: pane !== null }),
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { getState, resetAccount, update } = await import('../../app/store.js');
const { boxView } = await import('../../app/screens/box.js');
const { lockScroll, pageScrollY, unlockScroll } = await import('../../app/scroll-lock.js');

const all = (node) => [node, ...node.children.flatMap(all)];
const rowsIn = (view) => all(view.node).filter((node) => /(^| )row( |$)/.test(node.className)).length;
const note = (index) => signed(BOB, { content: `投稿${index}`, created_at: 1_700_000_000 + index });
const addNotes = (...events) => update({ notes: new Map([...getState().notes, ...events.map((event) => [event.id, event])]) });
const pick = (filter) => update({ local: { ...getState().local, filter } });
const narrow = (more) => update({ ui: { ...getState().ui, ...more } });
const newPane = () => ({
  scrollTop: 0,
  scrollTo({ top }) {
    this.scrollTop = top;
  },
  querySelectorAll: () => [],
});

beforeEach(() => {
  pane = null;
  scrollEvents = 0;
  window.scrollY = 0;
  resetAccount();
  update({ me: { pubkey: ALICE.pubkey }, follows: new Set([BOB.pubkey]) });
  addNotes(note(1), note(2), note(3));
});

test('種類を替えたら先頭から（3列）：動くのは一覧だけで、右に開いた投稿の位置は残る', () => {
  pane = newPane();
  pick('reactions');
  const view = boxView(getState(), 'inbox');
  pane.scrollTop = 900;
  window.scrollY = 300; // 右の読む画面
  pick('all');
  view.update(getState());
  assert.equal(pane.scrollTop, 0);
  assert.equal(window.scrollY, 300);
  assert.equal(rowsIn(view), 3);
});

test('種類を替えたら先頭から（iPhone と2列）', () => {
  const view = boxView(getState(), 'inbox');
  for (const filter of ['reactions', 'addressed', 'follow', 'all']) {
    window.scrollY = 900;
    pick(filter);
    view.update(getState());
    assert.equal(window.scrollY, 0, filter);
  }
});

test('「未読のみ」・条件・検索を替えても先頭から', () => {
  const view = boxView(getState(), 'inbox');
  const input = all(view.node).find((node) => node.tag === 'input');
  const changes = [
    () => narrow({ unreadOnly: true }),
    () => narrow({ narrow: { ...getState().ui.narrow, image: true } }),
    () => Object.assign(input, { value: '投稿' }).listeners.input(),
  ];
  for (const change of changes) {
    window.scrollY = 900;
    change();
    view.update(getState());
    assert.equal(window.scrollY, 0);
  }
});

test('シートを開いたまま絞り込んだら、閉じたあとも先頭。上のバーにも知らせる', () => {
  const view = boxView(getState(), 'inbox');
  window.scrollY = 900;
  lockScroll('sheet');
  window.scrollY = 0; // body を固定すると、文書の位置は 0 になる
  assert.equal(document.body.style.top, '-900px');
  narrow({ unreadOnly: true });
  view.update(getState());
  assert.equal(pageScrollY(), 0);
  assert.equal(document.body.style.top, '0px');
  assert.equal(scrollEvents, 1);
  unlockScroll('sheet');
  assert.equal(window.scrollY, 0);
});

test('読んでいる途中の更新と、最初に描くとき（投稿から戻ったとき）は、位置を動かさない', () => {
  window.scrollY = 900;
  const view = boxView(getState(), 'inbox');
  assert.equal(window.scrollY, 900);
  addNotes(note(4));
  view.update(getState());
  assert.equal(window.scrollY, 900);
  assert.equal(rowsIn(view), 3);
});

test('上のバーの小さなタイトルは、名前のあるボタン。押すと、滑らかに先頭へ戻る', async () => {
  const { nav } = await import('../../app/components.js');
  const titleIn = (node) => all(node).find((item) => /(^| )nav__title( |$)/.test(item.className));
  for (const [box, name] of [['inbox', '受信'], ['vip', 'VIP'], ['drafts', '下書き']]) {
    const title = titleIn(boxView(getState(), box).node);
    assert.equal(title.tag, 'button', box);
    assert.equal(title.textContent, name);
    assert.equal(title.attributes['aria-label'], `${name}の先頭へ戻る`);
    assert.equal(title.attributes['aria-hidden'], undefined);
    assert.match(title.className, /(^| )glass( |$)/);
    window.scrollY = 900;
    title.listeners.click();
    assert.equal(window.scrollY, 0, box);
  }
  // 並べているとき（3列）は、左の一覧だけが動く
  pane = newPane();
  pane.scrollTop = 900;
  window.scrollY = 300;
  titleIn(nav({ title: '鍵とセキュリティ' })).listeners.click();
  assert.equal(pane.scrollTop, 0);
  assert.equal(window.scrollY, 300);
  // 題のない画面（読む画面など）には、ボタンを作らない
  assert.equal(titleIn(nav()), undefined);
});

test('先頭へ戻すときは滑らかに。動きを減らす設定のときは、滑らせない', async () => {
  const { glideListToTop } = await import('../../app/panes.js');
  const { scrollTo, matchMedia } = window;
  const seen = [];
  window.scrollTo = ({ behavior }) => seen.push(behavior);
  glideListToTop();
  window.matchMedia = (query) => ({ matches: query.includes('prefers-reduced-motion') });
  glideListToTop();
  Object.assign(window, { scrollTo, matchMedia });
  assert.deepEqual(seen, ['smooth', 'auto']);
});

test('先頭から下へ引っ張ると読み直し、題の下の一行が替わる。下書き・予約・ブロックの箱では働かない（pull.js）', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: { standalone: true }, configurable: true });
  window.navigator = navigator;
  // つながらないリレー（ここで見るのは、読み始めたことだけ）
  globalThis.WebSocket = class {
    constructor() {
      setTimeout(() => this.onclose?.(), 0);
    }
    close() {}
  };
  const { leaveAccount } = await import('../../app/actions.js');
  const { personView } = await import('../../app/screens/box.js');
  const { mailboxesView } = await import('../../app/screens/mailboxes.js');
  const statusOf = (view) => all(view.node).find((node) => node.className === 'status').textContent;
  const pull = (view) => {
    const row = make('a');
    row.removeEventListener = () => {};
    view.node.listeners.touchstart({ target: row, touches: [{ screenX: 100, screenY: 200 }] });
    row.listeners.touchmove({ touches: [{ screenX: 100, screenY: 330 }] });
  };
  const views = [...['inbox', 'vip', 'sent', 'bookmarks'].map((box) => () => boxView(getState(), box)), () => mailboxesView(getState())];
  for (const open of views) {
    await leaveAccount(); // 前の読み直しをやめる
    update({ me: { pubkey: ALICE.pubkey }, sync: { status: 'done', at: Math.floor(Date.now() / 1000) } });
    const view = open();
    assert.equal(statusOf(view), 'アップデート：たった今');
    pull(view);
    view.update(getState());
    assert.equal(statusOf(view), 'リレーから読んでいます…');
  }
  await leaveAccount();
  for (const box of ['drafts', 'scheduled', 'mutes']) assert.equal(boxView(getState(), box).node.listeners.touchstart, undefined);
  assert.ok(personView(getState(), BOB.pubkey).node.listeners.touchstart);
});
