---
for: HTMLのhead、Webアプリマニフェスト、アプリアイコン、ビューポート、スクロール、キーボード、ストレージ、オフライン、通知とバッジ、共有など、iPhoneのSafariで動かすための実装。
materials:
  - .ghost/materials/app-icon-source.jpg
---

## Usage

前提とする環境は、**iOS 18以降のSafariで、ホーム画面に追加したWebアプリ**（見本のスクリーンショットはiOS 26）。
Safariのタブで開いても動くようにするが、体験の基準はホーム画面から起動した状態に置く。

ネイティブらしさは、真似た見た目からではなく、OSの仕組みにそのまま乗ることで生まれる。
文書そのものをスクロールさせる、システムフォントを使う、OSのキーボードと共有シートを使う、
ホーム画面のバッジと通知を使う、といったことを優先する。

## Rules

### head とマニフェスト

- ビューポートは `width=device-width, initial-scale=1, viewport-fit=cover`。
  ピンチによる拡大を禁止しない（`user-scalable=no` と `maximum-scale` は使わない。Obligation）。
- `theme-color` はライトとダークで2つ書く（`media="(prefers-color-scheme: dark)"`）。値は、画面の地と同じ `--bg-plain`（ライト `#FFFFFF`、ダーク `#000000`）。画面はすべて `--bg-plain` の地にするので、起動したあとに書き換えない（オーナーの決定、2026-12-20。灰色の地にしたとき、帯が白のまま残ったため）。
- 文書の地（`html`）も `--bg-plain` にする。端を引っ張ったときや、下の安全域に、画面と違う色が出ないように。
- `manifest.webmanifest`：`"display": "standalone"`、`"lang": "ja"`、`"name": "ポスト"`、`"short_name": "ポスト"`、
  `id` と `start_url`（`/#/inbox`）を指定する。あわせて `<meta name="apple-mobile-web-app-title" content="ポスト">`。

### アプリアイコン

- 元の絵は `.ghost/materials/app-icon-source.jpg`（1024×1024、白い地に粘土の封筒）。描き直さず、色も変えない。アプリの中の画面で見せる絵（`art-*.png`）は、元の絵を縮めるだけ。
- ホーム画面とタブのアイコンは、白い地を残さず、粘土の色を端まで（オーナーの依頼、2026-12-23）。元の絵の粘土の地を端まで延ばした
  `.ghost/materials/app-icon-square.jpg` と、引きにして被写体を安全な円に収めた `app-icon-maskable.jpg` から書き出す。被写体は描き直さない。
- `npm run icons` で書き出す：`apple-touch-icon` 180px、192px・512px（`any`）、512px の maskable。
- 角丸は付けない（OSが付ける）。地は透過にしない。
- 起動画面（standalone の最初の描画）は `--bg-plain` の無地。スプラッシュ画像は作らない。

### 画面とスクロール

- 高さは `100dvh` と `env(safe-area-inset-*)` で決める。`100vh` は使わない。
- スクロールするのは文書そのもの（`body`）にする。内側の要素に `overflow: auto` で画面全体のスクロールを作らない（例外は、パソコンで並べたときの左の一覧だけ。`foundation.desktop`）。
  こうすると、ステータスバーをタップして先頭へ戻る動きと、ゴムのように伸びる慣性スクロールがそのまま使える。
- 画面を移るときは、前の画面のスクロール位置を覚えておき、戻ったら同じ位置に戻す（受信で特に大切）。
- 受信の種類（フォロー、リアクションなど）、フィルター、検索の言葉を替えたら、一覧を先頭から見せる。前の一覧の位置は引き継がない（オーナーの依頼、2026-12-28）。
- 新規ポストやシート（`<dialog>` の `showModal()`）を開いているあいだは、後ろの一覧を動かさない。`showModal()` だけでは、iPhone の Safari は後ろを動かすので、`app/scroll-lock.js` で文書（`body`）を固定し、閉じたら元の位置に戻す（オーナーの指示、2026-12-20）。固定しているあいだの位置は `pageScrollY()` で読む。
- 押せる要素には `-webkit-tap-highlight-color: transparent` と `touch-action: manipulation`。
- 新規ポストのシートでは、`visualViewport` の `resize` に合わせて、下部の要素をキーボードのすぐ上に置く。

### データ

- 受信（投稿、プロフィール、リアクション）、既読、下書き、VIP、箱の並びはIndexedDBに保存する。
  起動したらまず保存した受信を出し（500ms以内）、それからリレーに新着を取りに行く。
  新着は届いた分から出し、遅いリレーや、名前・絵文字・ブックマークの読みに、投稿を待たせない。全部のリレーが終わるまでは「リレーから読んでいます…」のまま（オーナーの依頼、2026-12-27）。
- 初回の同期のあとで `navigator.storage.persist()` を呼ぶ。
- Safariのタブで開いている場合（`navigator.standalone !== true`）は、受信の最下部に一度だけ
  「ホーム画面に追加すると、通知が届き、データが消えにくくなります」と案内する（閉じたら二度と出さない）。
- Service Workerで画面の骨組み（HTML、CSS、JS、アイコン）をキャッシュし、オフラインでも起動できるようにする。
  つながるときは新しい骨組みを使い（3秒待っても届かなければ保存したもの）、更新の直後に古い JS が動かないようにする。
  オフラインで送った投稿は下書きに残し、つながったら送るかどうかを確かめる（勝手に送らない）。
- リレーとのWebSocketは、`visibilitychange` と `pageshow` で再接続する（バックグラウンドに回ると、iOSが接続を切るため）。

### 通知とバッジ（ホーム画面のWebアプリだけ）

- ホーム画面のアイコンのバッジは `navigator.setAppBadge(あなた宛ての未読の数)`。0なら `clearAppBadge()`。
  フォローしている人の投稿は数えない（`pattern.mailboxes` と同じ数）。
- Web Pushの許可は、ユーザーが自分から「通知を受け取る」を押したときに求める。起動時には求めない。
  （プッシュを送るサーバーが要るため、作るかどうかは人間に確認する。）

### 共有とコピー

- 共有は `navigator.share()`（`njump.me` などのURLを付けるかは人間に確認。初期値は `nostr:nevent…` の文字だけ）。
- コピーは `navigator.clipboard.writeText()`。コピーしたら、その場所に「コピーしました」と短く出す（トーストは使わない）。
- シートは `<dialog>` と `showModal()`、メニューは `popover` 属性で作る。

## Never

- 検索欄の中に独自のマイクボタンを置かない（メールの検索にはあるが）。代わりに、iOSのキーボードにある音声入力に任せる。
- `alert()`、`confirm()`、`prompt()` を使わない。代わりに、`<dialog>` で作ったアクションシートを使う。
- Chrome向けの手当て（独自のインストールボタン、`beforeinstallprompt`）を前提にしない。代わりに、iOSの共有メニューから「ホーム画面に追加」する手順を案内する。
