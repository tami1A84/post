# AGENTS.md

「ポスト」は、iPhoneのSafari（ホーム画面Webアプリ）向けのNostrクライアントです。kind:1（投稿）が中心で、
画面の組み立てはiPhoneの「メール」を手本にしています（受信ボックス → 受信 → 読む画面、新規ポストのシート）。

## デザインとブランド

UI、コピー、鍵や署名、送る流れを作る前に、必ず ghost のガイドを読んでください。

```sh
npx @design-intelligence/ghost gather "<これからやること>"
npx @design-intelligence/ghost pull <当てはまるID…>
```

- トークンの出どころは `.ghost/materials/tokens.css` だけです。色・角丸・余白・時間を直接書かないでください。
- 4画面の見本は `.ghost/materials/example.screens.html` にあります（ブラウザで開けます）。
- アプリアイコンの元の絵は `.ghost/materials/app-icon-source.jpg` です。描き直さないでください。ホーム画面のアイコンは白い地を残さず、`.ghost/materials/app-icon-square.jpg`・`app-icon-maskable.jpg` から `npm run icons` で書き出します。
- 変更したら `npx @design-intelligence/ghost validate` と `npx @design-intelligence/ghost review` を実行してください。
- 色は白と黒が基本です。橙（`--seal`）は未読と自分のリアクション、紺（`--stamp`）は本文のリンクと「あなた宛て」の印にだけ使います。
- 通知（返信・メンション・リアクション）は、別の画面を作らず受信に混ぜます。
- ガイドに書かれていない、鍵・署名・公開する書き込み・送り先のリレー・新しい画面に関わる判断は、実装する前に人間に確認してください。
- atwig.xyz への引っ越し（オーナーの決定、2026-12-21、連絡先 issue #20）：4つのアプリを contact・message・post・relay の .atwig.xyz にまとめる。`post.atwig.xyz` で動くときだけ、パスキーの rpId を `atwig.xyz`（4つで共通）にし、パスキーを作ってよい場所にも入れる（`app/origin.js`）。www.npost.xyz での動きは変えない。
- 人の投稿の一覧の新規ポストは、その人へのメンション（本文「@名前 」）を入れて開く。連絡先のカードからは `#/person/<公開鍵>/compose` で開く（その人の一覧に置き換えてから新規ポストを開く。オーナーの依頼、連絡先 issue #20。`app/actions.js` の `openMention`）。
- 初回の画面とサインインは、@twig の4つのアプリ（連絡先・メッセージ・ポスト・リレー）で同じ形・順・言葉にする（オーナーの依頼、2026-12-22）。決まりは `.ghost/flow.signin.md` の「4つのアプリで共通」。1つを変えるときは、4つを一緒に変える。
- 4つのアプリ（連絡先・メッセージ・ポスト・リレー）で共通にする部品と決まり（鍵とパスキー、人の表し方、時刻、言葉、コピー、リレー、シート、アイコン、トークン）は `.ghost/foundation.family.md` にある。4つに同じ文で置くので、1つを変えるときは4つを一緒に変える（オーナーの依頼、2026-12-22）。共通部品のコピー（同じ名前のファイル）を直すときは、同じ部品を持つアプリのコピーも同じに直す。
- パソコン（マウスとキーボード）での画面は `.ghost/foundation.desktop.md`。iCloud メールの Web 版の置き方を手本に、行き先・一覧・読む画面の列に分ける（`app/panes.js`・`app/main.js`・`app/screens/desk.js`）、キーは `app/shortcuts.js`。スタイルは `app/desktop.css` だけに書き、マウスの画面にだけ読む。iPhone の画面は変えない（オーナーの依頼、2026-12-26）。
- 隅のゴーストに、いま開いている投稿を答える部品（`here.html`・`here.js`・`app/here.js`）は、メッセージと同じ形。答えの形は ghost.atwig.xyz の `src/lib/here.ts` と揃える。`here.html` と `here.js` は、どのアプリでも同じファイル。
- 予約投稿は Vercel から送る（オーナーの決定、2026-12-23、issue #57）。画面は今までどおりの静的なファイルで、`server/`（窓口 `/api/schedule` と、記事のページ `/a/<naddr>`）と `workflows/`（時刻まで待って送る）だけがサーバーで動く。記事のページはアプリと同じオリジンなので、CSP でスクリプトを止めたままにする。
  本番は `npm run build`（Nitro と Vercel Workflows）で組み立て、配るのは `scripts/build-public.mjs` に書いたファイルだけ。本番では、`app/` の JS を1つにまとめ、CSS と一緒に名前へハッシュを付けて `assets/` で配る（`scripts/bundle.mjs`。連絡先と同じ中身）。まとめるのは `index.html` が読むものだけなので、新しい CSS は `index.html` に書く。手元（`npm run serve`）とテストは、`app/` のまま動く。手元で窓口まで動かすときは `npm run dev`。
  `app/schedule-rules.js` は、画面とサーバーの両方が使う。待っている予約は、予約したときの配置（デプロイ）で動くので、札の形と `sendLater` の引数を変えるときは、前の形も読めるようにする。
- 記事（kind:30023）は、新規ポストの長押しから書く。そのためのボタンは足さない（オーナーの依頼、2026-12-29。`app/screens/compose-button.js`、`app/actions.js` の `sendArticle`）。公開した記事は、送信済みの行の長押しから直す（`app/article-flow.js`）。書けるものは、記事のページで読めるものに合わせる。ページと、書いているときのプレビュー（`app/screens/article-preview.js`）は、同じ HTML（`app/article-html.js`・`app/markdown.js`）と同じスタイル（`app/article.css`）を使い、片方だけを変えない。
- 検索欄のマイクは `app/dictate.js`（決まりは `.ghost/platform.safari.md` の「検索のマイク」）。連絡先・ポストは `app/dictate.js`、メッセージ・リレー・カレンダーは `src/lib/dictate.ts` で、中身は同じ。直すときは、5つとも同じに直す（オーナーの依頼、2026-12-29）。
