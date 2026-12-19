// リレー（アカウントの一覧から開く）。読むリレー・送るリレー・問い合わせ先を出すだけで、この画面では変えられない。
// 送り先の変更は、人間に確認してから（flow.publish）。読みと送りは、sync.js と同じ決め方（readUrlsOf・writeUrlsOf）。
import { el } from '../dom.js';
import { glassCircle, nav } from '../components.js';
import { INDEXER_RELAY, readUrlsOf, writeUrlsOf } from '../relay-list.js';

const SOURCE_FOUND = 'あなたの関係リスト（kind:10002）から決めています。';
const SOURCE_MISSING = '関係リストは、まだ見つかっていません。見つからないときは、yabu.me を使います。';

// 表示では末尾の / を外す（URL の正規化で付くため）。問い合わせ先の行と見た目をそろえる
const shownUrl = (url) => url.replace(/\/$/, '');

function section(title, urls) {
  return el(
    'section',
    { class: 'relay-section' },
    el('h2', { class: 'relay-section__title', text: title }),
    el('div', { class: 'group' }, ...urls.map((url) => el('div', { class: 'cell' }, el('span', { class: 'cell__title relay-url', text: shownUrl(url) })))),
  );
}

export function relaysView(state) {
  const node = el('section', { class: 'screen screen--grouped', 'aria-label': 'リレー' });

  const build = (s) => {
    const route = { read: s.relays.read, write: s.relays.write };
    node.replaceChildren(
      nav({ start: glassCircle({ icon: 'back', label: 'メールボックス', href: '#/mailboxes' }), title: 'リレー' }),
      el(
        'main',
        { class: 'page' },
        el('h1', { class: 'large-title', text: 'リレー' }),
        el('p', { class: 'status', role: 'status', text: s.relayEvent ? SOURCE_FOUND : SOURCE_MISSING }),
        section('読むリレー', readUrlsOf(route)),
        section('送るリレー', writeUrlsOf(route)),
        section('問い合わせ先', [INDEXER_RELAY]),
        el('p', { class: 'keys-note', text: '読むリレーと送るリレーは、あなたの関係リストから決めます。この画面では変えられません。' }),
      ),
    );
  };

  build(state);
  return { node, update: build };
}
