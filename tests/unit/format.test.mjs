import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avatarTransitionName, displayName, httpsUrl, initialOf, parseProfile, photoCells, shortHex, shortNpub, timeLabel } from '../../app/format.js';
import { signed, ALICE } from './helpers.mjs';

test('名前は、表示名、名前、確認済みのアドレス、省略した npub の順', () => {
  const pubkey = ALICE.pubkey;
  assert.equal(displayName(pubkey, { display_name: 'みはら', name: 'mihara' }), 'みはら');
  assert.equal(displayName(pubkey, { name: 'mihara' }), 'mihara');
  assert.equal(displayName(pubkey, { nip05: 'sakura@example.jp' }), shortNpub(pubkey));
  assert.equal(displayName(pubkey, { nip05: 'sakura@example.jp' }, { verified: true }), 'sakura');
  assert.match(displayName(pubkey, {}), /^npub1.{1,}…/);
});

test('名前がないときは、指定した文字を出す（自分の見出しに npub を出さないため）', () => {
  assert.equal(displayName(ALICE.pubkey, {}, { fallback: 'ユーザー名' }), 'ユーザー名');
  assert.equal(displayName(ALICE.pubkey, { name: 'mihara' }, { fallback: 'ユーザー名' }), 'mihara');
});

test('省略した npub は、先頭7文字と末尾4文字', () => {
  const short = shortNpub(ALICE.pubkey);
  // npub1 に続く2文字を含めて先頭7文字、末尾4文字
  assert.match(short, /^npub1[a-z0-9]{2}…[a-z0-9]{4}$/);
});

test('制御文字や方向の制御は、空白に直す', () => {
  assert.equal(displayName('x'.repeat(64), { name: 'a‮b\u0007c' }), 'a b c');
});

test('頭文字は、書記素で1文字', () => {
  assert.equal(initialOf('さくら'), 'さ');
  assert.equal(initialOf('  '), '');
  assert.equal(initialOf('abc'), 'A');
});

test('画像の URL は https だけ通す', () => {
  assert.equal(httpsUrl('https://img.example/a.png'), 'https://img.example/a.png');
  assert.equal(httpsUrl('http://img.example/a.png'), null);
  assert.equal(httpsUrl('javascript:alert(1)'), null);
});

test('プロフィールは、形が違えば空の値になる', () => {
  const event = signed(ALICE, { kind: 0, content: JSON.stringify({ name: 'a', picture: 'https://p.example/x.jpg', nip05: 'a@x.example' }) });
  assert.deepEqual(parseProfile(event), { name: 'a', display_name: '', picture: 'https://p.example/x.jpg', nip05: 'a@x.example', lud16: '' });
  assert.deepEqual(parseProfile(signed(ALICE, { kind: 1, content: '{}' })).name, '');
  assert.equal(parseProfile(signed(ALICE, { kind: 0, content: 'not json' })).name, '');
});

test('プロフィールの lud16（ZAP の受け取り先）は、文字だけ読む', () => {
  const withAddress = signed(ALICE, { kind: 0, content: JSON.stringify({ lud16: ' alice@x.example ' }) });
  assert.equal(parseProfile(withAddress).lud16, 'alice@x.example');
  const notText = signed(ALICE, { kind: 0, content: JSON.stringify({ lud16: 12 }) });
  assert.equal(parseProfile(notText).lud16, '');
});

test('時刻の表示：今日は時刻、昨日は「昨日」、一週間以内は曜日、それより前は日付', () => {
  const now = new Date(2026, 11, 20, 15, 0).getTime();
  const at = (date) => Math.floor(date.getTime() / 1000);
  assert.equal(timeLabel(at(new Date(2026, 11, 20, 9, 5)), now), '09:05');
  assert.equal(timeLabel(at(new Date(2026, 11, 19, 23, 0)), now), '昨日');
  assert.equal(timeLabel(at(new Date(2026, 11, 16, 10, 0)), now), '水曜日');
  assert.equal(timeLabel(at(new Date(2026, 10, 1, 10, 0)), now), '2026/11/01');
});

test('写真の名前は、投稿の id の先頭8文字', () => {
  assert.equal(avatarTransitionName('abcdef0123456789'), 'avatar-abcdef01');
});

test('16進の省略は、先頭8文字と末尾4文字。短いものは、そのまま', () => {
  assert.equal(shortHex('0123456789abcdef'.repeat(4)), '01234567…cdef');
  assert.equal(shortHex('abc'), 'abc');
  assert.equal(shortHex(undefined), '');
});

test('2枚以上の写真の並べ方は、どの枚数でも、全部の写真を出し、行に空きを作らない', () => {
  assert.deepEqual(photoCells(2), ['half', 'half']);
  assert.deepEqual(photoCells(3), ['large', 'third', 'third']);
  assert.deepEqual(photoCells(4), ['half', 'half', 'half', 'half']);
  assert.deepEqual(photoCells(5), ['half', 'half', 'third', 'third', 'third']);
  const columns = { half: 3, third: 2, large: 8 }; // 6列のうち、使うマスの数（large は4列を2行）
  for (let count = 2; count <= 30; count += 1) {
    const cells = photoCells(count);
    assert.equal(cells.length, count);
    assert.equal(cells.reduce((sum, cell) => sum + columns[cell], 0) % 6, 0, `${count}枚`);
    assert.equal(cells.filter((cell) => cell === 'half').length % 2, 0, `${count}枚`);
  }
});
