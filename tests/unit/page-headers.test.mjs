import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HERE_HEADERS, PAGE_HEADERS } from '../../server/lib/page-headers.js';

const PAGE = PAGE_HEADERS['content-security-policy'];
const directives = (csp) => Object.fromEntries(csp.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

test('ヘッダー：スクリプトは自分のものだけ。リレー・写真・動画・送り先・選んだファイルは、いままでどおり使える', () => {
  const csp = directives(PAGE);
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  for (const [name, value] of [['connect-src', 'wss:'], ['connect-src', 'https:'], ['img-src', 'https:'], ['img-src', 'blob:'], ['img-src', 'data:'], ['media-src', 'https:'], ['media-src', 'blob:'], ['style-src', "'unsafe-inline'"]]) {
    assert.ok(csp[name].includes(value), `${name} ${value}`);
  }
});

test('ヘッダー：index.html に、その場に書いたスクリプトがない（CSP で動かなくなるため）', async () => {
  const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  for (const [tag] of html.matchAll(/<script[^>]*>/g)) assert.match(tag, / src="/);
  assert.doesNotMatch(html, /\son[a-z]+="/);
});

test('ヘッダー：記事のプレビューの枠（srcdoc）を止めない', () => {
  assert.ok(directives(PAGE)['frame-src'].includes('about:'));
});

test('ヘッダー：here.html を枠に入れられるのは、ゴーストだけ', () => {
  const csp = directives(HERE_HEADERS['content-security-policy']);
  assert.deepEqual(csp['frame-ancestors'], ['https://ghost.atwig.xyz']);
  assert.deepEqual(csp['script-src'], ["'self'"]);
});

test('ヘッダー：外のサイトには referrer を渡さず、予約の窓口には送り元（Origin）が届く（no-referrer だと、Origin が null になるブラウザがある）', () => {
  assert.equal(PAGE_HEADERS['referrer-policy'], 'same-origin');
});
