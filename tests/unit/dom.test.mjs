// 画面の組み直し：残す節点（再生中の動画など）を、文書から一度も外さない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replaceAround } from '../../app/dom.js';

// 子の並びと、外された回数だけを持つ、小さな代わりの節点
class FakeNode {
  constructor(name) {
    this.name = name;
    this.childNodes = [];
    this.parentNode = null;
    this.removed = 0;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
    this.removed += 1;
  }
  insert(nodes, offset) {
    const parent = this.parentNode;
    for (const node of nodes) node.remove();
    parent.childNodes.splice(parent.childNodes.indexOf(this) + offset, 0, ...nodes);
    for (const node of nodes) node.parentNode = parent;
  }
  before(...nodes) {
    this.insert(nodes, 0);
  }
  after(...nodes) {
    this.insert(nodes, 1);
  }
  replaceChildren(...nodes) {
    for (const node of [...this.childNodes]) node.remove();
    this.childNodes = nodes;
    for (const node of nodes) node.parentNode = this;
  }
}
const make = (...names) => names.map((name) => new FakeNode(name));
const namesOf = (parent) => parent.childNodes.map((node) => node.name);

test('残す節点は外さず、前後だけを新しい並びに替える（null は飛ばす）', () => {
  const [parent, video] = make('parent', 'video');
  replaceAround(parent, [...make('a'), video, ...make('b')], video);
  assert.deepEqual(namesOf(parent), ['a', 'video', 'b']);
  replaceAround(parent, [null, ...make('c', 'd'), video, null, ...make('e')], video);
  assert.deepEqual(namesOf(parent), ['c', 'd', 'video', 'e']);
  replaceAround(parent, [video], video);
  assert.deepEqual(namesOf(parent), ['video']);
  assert.equal(video.removed, 0);
});

test('残す節点がないとき、まだ中にないときは、ふつうに入れ替える', () => {
  const [parent, video] = make('parent', 'video');
  replaceAround(parent, make('a', 'b'), null);
  assert.deepEqual(namesOf(parent), ['a', 'b']);
  replaceAround(parent, [...make('c'), video], video);
  assert.deepEqual(namesOf(parent), ['c', 'video']);
});
