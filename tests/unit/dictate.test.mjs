// 検索の欄のマイク（app/dictate.js）：iPhone だけに出し、話した言葉を欄に入れるだけ。黙ったら終わり、次はキーボードに任せる。
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

class FakeRecognizer extends EventTarget {
  static made = [];
  calls = [];
  constructor() {
    super();
    FakeRecognizer.made.push(this);
  }
  start() {
    this.calls.push('start');
  }
  stop() {
    this.calls.push('stop');
  }
  abort() {
    this.calls.push('abort');
  }
  say(...words) {
    this.dispatchEvent(Object.assign(new Event('result'), { results: words.map((transcript) => [{ transcript }]) }));
  }
  fail(error) {
    this.dispatchEvent(Object.assign(new Event('error'), { error }));
  }
}

class FakeElement extends EventTarget {
  attrs = {};
  isConnected = true;
  value = '';
  placeholder = '検索';
  focused = 0;
  setAttribute(name, value) {
    this.attrs[name] = value;
  }
  blur() {}
  focus() {
    this.focused += 1;
    this.dispatchEvent(new Event('focus'));
  }
}

let n = 0;
let dictate;
let canDictate;
let page;
const agent = (userAgent) => Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true });
const last = () => FakeRecognizer.made.at(-1);
// 時刻も少しずつ進める（一度に進めると、途中の知らせにも、進んだあとの時刻が見える）
function pass(ms) {
  for (let left = ms; left > 0; left -= 250) mock.timers.tick(Math.min(left, 250));
}
const listening = (field) => field.button.attrs['aria-pressed'] === 'true';

function field(key = 'list', value = '') {
  const input = Object.assign(new FakeElement(), { value });
  const button = new FakeElement();
  const typed = [];
  input.addEventListener('input', () => typed.push(input.value));
  dictate(input, button, key);
  return { input, button, typed, tap: () => button.dispatchEvent(new Event('click')) };
}

beforeEach(async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  FakeRecognizer.made = [];
  page = Object.assign(new EventTarget(), { hidden: false });
  globalThis.document = page;
  globalThis.window = { webkitSpeechRecognition: FakeRecognizer };
  agent(IPHONE);
  ({ dictate, canDictate } = await import(`../../app/dictate.js?${(n += 1)}`));
});

test('マイクを出すのは、聞き取りのある iPhone だけ', () => {
  assert.equal(canDictate(), true);
  agent(LINUX);
  assert.equal(canDictate(), false);
  agent(IPHONE);
  globalThis.window = {};
  assert.equal(canDictate(), false);
});

test('話した言葉を欄に入れて絞り込み、とだえたら終わる。終わりの句点は付けない', () => {
  const f = field();
  f.tap();
  assert.equal(last().lang, 'ja-JP');
  assert.deepEqual([listening(f), f.input.placeholder], [true, '聞いています']);
  last().dispatchEvent(new Event('start'));
  last().say('打ち');
  last().say('打ち合わせ。');
  assert.deepEqual(f.typed, ['打ち', '打ち合わせ']);
  pass(1500);
  assert.deepEqual(last().calls, ['start']);
  pass(1000);
  assert.deepEqual(last().calls, ['start', 'stop']);
  last().say('打ち合わせ', 'の予定');
  last().dispatchEvent(new Event('end'));
  assert.deepEqual([f.input.value, listening(f), f.input.placeholder], ['打ち合わせの予定', false, '検索']);
  // 終わったあとは、何が届いても変えない。ブラウザが終えたものを、もう一度やめさせない
  last().say('別の言葉');
  pass(10_000);
  assert.equal(f.input.value, '打ち合わせの予定');
  assert.deepEqual(last().calls, ['start', 'stop']);
});

test('許可を待っているあいだは、時間切れにしない', () => {
  const f = field();
  f.tap();
  pass(60_000);
  assert.deepEqual([listening(f), last().calls], [true, ['start']]);
});

test('黙ったら前の言葉に戻して知らせる。1回目はもう一度聞き、2回目からは欄を開く', () => {
  const f = field('list', '会議');
  const silence = () => {
    last().dispatchEvent(new Event('audiostart'));
    pass(9500); // 終わりの知らせも来ない
  };
  f.tap();
  assert.equal(f.input.value, '');
  silence();
  assert.deepEqual([listening(f), f.input.value, f.input.placeholder], [false, '会議', '聞き取れません']);
  assert.equal(f.button.attrs['aria-label'], '音声入力（聞き取れません）');
  pass(4000);
  assert.deepEqual([f.input.placeholder, f.button.attrs['aria-label']], ['検索', '音声入力']);
  f.tap();
  assert.equal(FakeRecognizer.made.length, 2);
  silence();
  f.tap();
  assert.deepEqual([FakeRecognizer.made.length, f.input.focused], [2, 1]);
  assert.deepEqual(f.typed, []);
});

test('マイクが許可されなければ、次からは欄を開く', () => {
  const f = field();
  f.tap();
  last().fail('not-allowed');
  last().dispatchEvent(new Event('end'));
  assert.equal(f.input.placeholder, '使えません');
  f.tap();
  assert.deepEqual([FakeRecognizer.made.length, f.input.focused], [1, 1]);
});

test('聞いているあいだに画面が組み直されたら、同じ名前の新しい欄が続きを受け取る', () => {
  const old = field('contacts');
  old.tap();
  last().say('山田');
  old.input.isConnected = false;
  const fresh = field('contacts');
  assert.deepEqual([fresh.input.value, listening(fresh)], ['山田', true]);
  pass(500);
  last().say('山田太郎');
  assert.deepEqual([fresh.typed, old.typed], [['山田太郎'], ['山田']]);
  assert.equal(listening(field('list:x')), false);
});

test('画面やアプリを離れる、欄を押す、話す前にもう一度押すと、何も言わずにやめる', () => {
  const quits = [
    (f) => {
      f.input.isConnected = false;
      pass(250);
    },
    () => {
      page.hidden = true;
      page.dispatchEvent(new Event('visibilitychange'));
    },
    (f) => f.input.focus(),
    (f) => f.tap(),
  ];
  for (const quit of quits) {
    const f = field('list', '会議');
    f.tap();
    quit(f);
    assert.deepEqual([last().calls, listening(f), f.input.value, f.input.placeholder], [['start', 'abort'], false, '会議', '検索']);
  }
  assert.equal(FakeRecognizer.made.length, quits.length);
});

test('話したあとにもう一度押すと、最後の言葉を待ってから終わる', () => {
  const f = field();
  f.tap();
  last().say('写真');
  f.tap();
  assert.deepEqual([last().calls, listening(f)], [['start', 'stop'], true]);
  pass(2000);
  assert.deepEqual([last().calls, listening(f), f.input.value], [['start', 'stop', 'abort'], false, '写真']);
});
