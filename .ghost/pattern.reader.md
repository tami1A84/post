---
for: 1件の投稿を読む画面。差出人、本文、会話（返信先と返信）、リアクション、下部のツールバー、前後の投稿への移動。
materials:
  - .ghost/materials/tokens.css
  - locator: .ghost/materials/example.screens.html
    note: 4画面の見本。
---

## Usage

1通の手紙を開いて読む画面。主役は本文。差出人と時刻は上に小さくまとめ、本文を大きく、ゆったり出す。
読み終わったら、上の ⌃⌄ で前後の投稿へ移るか、戻る。

## Rules

- 上部：左にガラスの円の戻る、右にガラスのカプセルの ⌃⌄（`aria-label="前の投稿"`／`"次の投稿"`、受信の並びで前後へ）。
- 返信なら、本文の上に、返信先の投稿を `--surface-quote` の面で1件だけ（2行で省略）。押すとその投稿を読む画面へ。
  さらに前の会話があれば「会話の前の投稿 N件」の行を置き、押したら展開する。
- 差出人：アバター（`--avatar-reader`）、名前（`--text-headline`）、その下に確認済みアドレス（あれば）、右に時刻。
  アバターか名前を押すと、その人の投稿の一覧へ。一覧を開いたら、その人の投稿をリレーから読み、名前の下に「フォロー」を置く（自分の一覧には置かない）。名前の下の省略した Nostr ID を押すと、全部（npub）をコピーする。
- 本文：`--text-reading`（短い投稿は `--text-display`）、`--label`。リンク・メンション・ハッシュタグは `--stamp`。カスタム絵文字は画像で出す（emoji タグに同じ名前と https の画像があるものだけ。文字の高さに合わせる。オーナーの決定、2026-12-20）。
  画像のURLは本文の下に、幅いっぱい・角丸 `--radius-surface` で出す（押すと全画面）。本文には、その URL の文字もリンクも出さない（オーナーの指示、2026-12-20）。
  2枚以上のときは、縦に積まず、角丸 `--radius-surface` のひとつの面に、`--gap-xs` のすき間で並べる（オーナーの依頼、2026-12-26）。2枚は左右、3枚は大きい1枚と小さい2枚、4枚は2列を2行、5枚以上は3列（余る分だけ、先頭を2列にする）。行の右に空きを作らず、「+3」のように隠さず、全部を出す。
  マスは正方形で、はみ出す分は切る。2枚とも縦長のときだけ 3:4 にする。写真の全体は、押して見る。
  動画のURL（mp4・m4v・mov・webm・m3u8）も、写真と同じ枠で本文の下に出し、本文には URL を出さない（オーナーの依頼、2026-12-26）。止まった絵の真ん中に、丸い再生の印（`--surface` の地に `--label` の ▶。内容の上なのでガラスにしない）を重ね、面のどこを押しても再生する。押す前に勝手に再生しない。
  動画1本は、その場で再生し、Safari の標準の操作を出す。写真や動画と並ぶときは、本文の順に同じ面へ並べ、押すと iPhone の全画面で再生する。再生できないときは、枠の中を、元の動画へのリンクに替える。返信やリアクションが届いて画面を組み直しても、再生は止めない。
  本文の nostr: の記事（kind:30023）の参照は、本文の下にカード（`--surface-quote` の面、角丸 `--radius-surface`、影なし）で出す：サムネイル（`image` タグの https の画像）、「記事」の印、タイトル、要約（3行まで）。本文には参照の文字を出さない。カードを押すと、このサイトの記事のページ（`/a/<naddr>`）を Safari に開く。サーバーが本文まで組み立てるので、リーダー表示で読める。ページは、ほかの画面と同じ色と文字（`tokens.css`）で、上に「ポスト」、タイトル、書いた人と日付、画像、本文を出す。書かれた HTML はタグにせず、スクリプトは動かさない（オーナーの指摘で njump.me から変更、2026-12-24）。ホーム画面のアプリからは `x-safari-https:` で開く（iOS 17 以降で Safari が開く。Apple の文書にはない指定）（オーナーの依頼、2026-12-23）。
  本文の nostr: のカレンダーの予定（kind:31922・31923）の参照は、同じ面のカードで出す：「予定」の印（カレンダー）、題、日時（この端末の時刻。書き方は @twig のカレンダーと同じ）、場所。押すとシートで、題、日時、場所、説明を出す（「iPhoneのカレンダーに追加」は置かない。オーナーの指示、2026-12-24）。招待状（`L` タグが `xyz.atwig.invitation`）は「招待状」の印にし、押すと `invitation.atwig.xyz/#/i/<naddr>` を開く（開き方は記事と同じ）（オーナーの指示、2026-12-24）。
  そのほかの naddr は、種類の名前（わからなければ「このアプリで表示できない内容」）と題だけのカードにし、押せなくする。naddr の文字は、本文に出さない。
  本文の nostr: の投稿の参照は、手元にあれば、本文の下に引用（`--surface-quote` の面、押すとその投稿を読む画面へ）で出し、本文には文字のリンクを出さない。手元になければ、本文にリンクのまま出し、読み込めたら引用に替える。
- 本文の下に、届いたリアクションを `--text-label` で1行（「♡ 12　🎉 3」）。押すと誰がしたかのシート。数字を大きくしない。自分が払い終えた ZAP は、その行の終わりに「₿100」と出す（₿ と数字だけ。読み上げは「自分が送った ZAP ₿100」。この端末の記録。橙にはしない：1行に橙は1か所。リアクションがなくても、この行に出す）。
- その下に、この投稿への返信を、受信の行と同じ形で並べる（見出し「返信 N件」）。どれもこの投稿への返信なので、「返信先」の行は出さない。
- 下部のツールバー（ガラスのカプセル）：ブックマーク、リアクション（♡）、返信。右にガラスの円の新規ポスト。
  ZAP（₿）はツールバーに置かず、「…」のメニューの「リアクションを選ぶ」の下の行に置く（右に ₿。オーナーの依頼、2026-12-24。2026-12-21 の issue #23・#27 の「メニューに入れない」を置き換える）。受け取る人がライトニングアドレスを設定しているときだけ押せる。ないときは薄く、押せない。押すと ZAP のシート（金額の見出しは「金額（₿）」。金額の書き方は BIP 177：最小の単位を 1 ビットコインとして整数の前に ₿ を付け、sats とは書かない（オーナーの依頼、2026-12-24）。金額は空から入れる。金額の欄の下に説明文は置かず、範囲の外のときだけ一文を出す。送るときは Face ID で確かめる）。ウォレットの接続は、鍵とセキュリティの「ウォレット」で行い、ZAP のシートには出さない。
  リアクション済みなら♡は `--seal` の塗り。ブックマーク済みならブックマークのアイコンを塗る（`--label`）。
- 「…」のメニュー（上部に置かず、ツールバーのリアクションの長押しと、本文の下の「…」から）：
  リアクションを選ぶ、ZAP、引用して投稿、Nostr IDをコピー、共有、○○さんをブロック、（自分の投稿なら）この投稿を削除。
- リアクションを選ぶシート（長押し、「…」のメニュー）：ハートの次に、ご自身のカスタム絵文字を、選んだ回数の多い順に4列で出す。見出しの右の「やめる」は、一覧が長くても見えたまま（上に留まる）。一覧を読めなかったときは、その旨と「読み直す」を見出しの下に出し、保存した内容は、そのまま出す（issue #38、2026-12-21）。
- 開いたら、その投稿を既読にする。

## Never

- 本文の前に、プロフィールの自己紹介や大きなヘッダー画像を出さない。代わりに、差出人は1行で済ませる。
- リアクション数・返信数を大きな数字や棒グラフにしない。

## Skeleton

```html
<body class="screen screen--plain">
  <header class="nav">
    <a class="glass glass--circle" href="#/inbox" aria-label="受信"><svg class="icon" aria-hidden="true"><!-- chevron-left --></svg></a>
    <span class="nav__spacer"></span>
    <span class="glass glass--capsule stepper">
      <button type="button" aria-label="前の投稿"><svg class="icon" aria-hidden="true"><!-- chevron-up --></svg></button>
      <button type="button" aria-label="次の投稿"><svg class="icon" aria-hidden="true"><!-- chevron-down --></svg></button>
    </span>
  </header>

  <main class="reader">
    <a class="quote" href="#/e/{parentNevent}">{返信先の投稿の頭}</a>
    <header class="from">
      <img class="avatar avatar--reader" src="{picture}" alt="" style="view-transition-name: avatar-{id8}">
      <span class="from__text"><span class="from__name">{name}</span><span class="from__nip05">{nip05}</span></span>
      <time class="from__time" datetime="{iso}">{time}</time>
    </header>
    <article class="reader__body">{本文}</article>
    <button class="reactions" type="button">♡ 12　🎉 3</button>
    <section aria-labelledby="replies"><h2 id="replies">返信 4件</h2><ol class="list list--plain"><!-- 受信と同じ行 --></ol></section>
  </main>

  <footer class="dock">
    <span class="glass glass--capsule toolbar">
      <button type="button" aria-label="ブックマーク" aria-pressed="false"><svg class="icon" aria-hidden="true"><!-- bookmark --></svg></button>
      <button type="button" aria-label="リアクション" aria-pressed="false"><svg class="icon" aria-hidden="true"><!-- heart --></svg></button>
      <button type="button" aria-label="返信"><svg class="icon" aria-hidden="true"><!-- reply --></svg></button>
    </span>
    <button class="glass glass--circle" type="button" aria-label="新規ポスト"><svg class="icon" aria-hidden="true"><!-- square-pen --></svg></button>
  </footer>
</body>
```
