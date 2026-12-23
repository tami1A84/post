import test from 'node:test';
import assert from 'node:assert/strict';
import { articlePage } from '../../server/lib/article-page.js';
import { renderMarkdown } from '../../server/lib/markdown.js';
import { npubFromHex } from '../../app/bech32.js';
import { naddr } from './naddr.mjs';

const AUTHOR = 'ab'.repeat(32);

test('見出し・段落・強調・箇条書き・引用・コード・表', () => {
  const html = renderMarkdown('## 見出し\n\nこれは**大事**で*斜め*\n次の行\n\n- 一\n- 二\n  - 中\n\n3. 三\n\n> 引用\n\n```\n<a> **x**\n```\n\n|甲|乙|\n|---|---|\n|1|2|\n\n---');
  assert.equal(
    html,
    [
      '<h2>見出し</h2>',
      '<p>これは<strong>大事</strong>で<em>斜め</em><br>次の行</p>',
      '<ul><li>一</li><li>二\n<ul><li>中</li></ul></li></ul>',
      '<ol start="3"><li>三</li></ol>',
      '<blockquote><p>引用</p></blockquote>',
      '<pre><code>&lt;a&gt; **x**</code></pre>',
      '<table><thead><tr><th>甲</th><th>乙</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
      '<hr>',
    ].join('\n'),
  );
});

test('リンクと画像は http(s) だけ。書かれた HTML はタグにしない', () => {
  assert.equal(renderMarkdown('[開く](https://example.com/a_b) と https://example.com/c。'), '<p><a href="https://example.com/a_b" rel="noopener noreferrer nofollow">開く</a> と <a href="https://example.com/c" rel="noopener noreferrer nofollow">https://example.com/c</a>。</p>');
  assert.match(renderMarkdown('![図](https://img.example/a.png)'), /<img src="https:\/\/img\.example\/a\.png" alt="図"/);
  assert.match(renderMarkdown('https://img.example/b.jpg'), /^<p><img src="https:\/\/img\.example\/b\.jpg"/);
  const attack = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>\n[x](javascript:alert(1)) ![y](data:text/html,z) [z](https://a.example/"onmouseover="1) \u00000\u0000');
  assert.equal(/<script|<img|href="javascript|src="data|"onmouseover="/.test(attack), false, attack);
});

test('nostr: の参照：人は @名前、長文記事はこのサイトのページ、投稿は引用とだけ出す', () => {
  const ref = naddr('next', { author: AUTHOR });
  const html = renderMarkdown(`nostr:${npubFromHex(AUTHOR)} の nostr:${ref}`, new Map([[AUTHOR, '<ボブ>']]));
  assert.equal(html, `<p><span class="story__ref">@&lt;ボブ&gt;</span> の <a href="/a/${ref}" rel="noopener noreferrer nofollow">長文記事</a></p>`);
});

test('記号の長い並びでも、すぐに終わる', () => {
  const started = Date.now();
  for (const text of ['['.repeat(100_000), '`'.repeat(100_000), '*a'.repeat(50_000), '> '.repeat(50_000), '- '.repeat(50_000), '![['.repeat(30_000), `${' '.repeat(100_000)}x`, '\n'.repeat(100_000)]) renderMarkdown(text);
  assert.ok(Date.now() - started < 10_000);
});

const event = (kind, tags, content, created_at = 1798000000) => ({ id: 'cd'.repeat(32), sig: 'ef'.repeat(64), kind, pubkey: AUTHOR, tags, content, created_at });

test('記事のページ：題・本文が HTML に入り、スクリプトは動かさず、内側のリレーには読みに行かない', async () => {
  const ref = naddr('harvest', { author: AUTHOR, relays: ['wss://hint.example', 'wss://127.0.0.1', 'wss://box.local', 'wss://hint.example:8443'] });
  let asked;
  const query = async (urls) => {
    asked = urls;
    return { events: [event(30023, [['d', 'harvest'], ['title', '<秋>の畑'], ['image', 'https://img.example/c.png']], '## 収穫\n\n本文です')] };
  };
  const response = await articlePage(ref, { query, relayLists: async () => new Map([[AUTHOR, { write: ['wss://author.example', 'wss://192.168.0.1'] }]]) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /^default-src 'none'; style-src 'self';/);
  assert.deepEqual(asked, ['wss://hint.example/', 'wss://author.example/', 'wss://yabu.me/']);
  const html = await response.text();
  assert.match(html, /<title>&lt;秋&gt;の畑<\/title>/);
  assert.match(html, /<article>\n<h1>&lt;秋&gt;の畑<\/h1>/);
  assert.match(html, /<h2>収穫<\/h2>\n<p>本文です<\/p>/);
  assert.equal(/<script/.test(html), false);
});

test('記事のページ：場所が読めないもの、見つからないものは 404', async () => {
  const none = { query: async () => ({ events: [] }), relayLists: async () => new Map() };
  assert.equal((await articlePage('naddr1broken', none)).status, 404);
  assert.equal((await articlePage(naddr('set', { author: AUTHOR, kind: 30030 }), none)).status, 404);
  assert.equal((await articlePage(naddr('gone', { author: AUTHOR }), none)).status, 404);
});
