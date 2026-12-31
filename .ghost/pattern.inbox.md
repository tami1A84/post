---
for: 受信の画面（起動したときの画面）と、VIP・送信済み・ブックマークなど箱の中身の一覧。投稿の行、通知の行、未読、フィルター、検索。
materials:
  - .ghost/materials/tokens.css
  - locator: .ghost/materials/example.screens.html
    note: 4画面の見本。
---

## Usage

起動して最初に見る画面。フォローしている人の投稿と、あなた宛ての返信・メンション・リアクションが、
新しい順に1本の列に並ぶ。ユーザーはここで「何が届いたか」を数秒でつかみ、気になった1件を開く。

行には2種類ある：

- **投稿の行**：フォローしている人の投稿。
- **あなた宛ての行**：返信、メンション、リアクション。右上に `--stamp` の印（返信は ↩、メンションは @、リアクションは ♡ の線）が付く。

## Rules

- 上部：左にガラスの円の戻る（`aria-label="受信ボックス"`）、右にガラスの円の「…」（`aria-label="その他"`）。「…」は「表示オプション」のポップオーバーを開く（オーナーの指示、2026-12-20。送られた画像と同じく、「…」の真下に右寄せで出す。外を押すと閉じる。閉じるボタンはない）：✓「カテゴリを表示」（オフのとき、カテゴリの段を隠し、フィルターのカテゴリでは絞らず「すべてのイベント」で並べる）、✓「連絡先の写真を表示」（オフのとき、どの人の写真も出さず、頭文字の丸も出さない。行は左に詰める）、「カテゴリについて」（四つの説明のシート）、「すべて既読にする」。「受信ボックスを編集」は置かない（受信ボックスの一覧の「編集」から開く。オーナーの指示、2026-12-20 09:33）。この二つの設定は端末に残す。
- スクロールして大きなタイトルが上へ行ったら、上部の真ん中に、ガラスのカプセルの「受信」（`aria-label="受信の先頭へ戻る"`）を出す。押すと先頭へ戻る（オーナーの依頼、2026-12-29）。VIP などの箱も同じ。
- 大きなタイトル「受信」、その下に「アップデート：たった今」。先頭から下へ引っ張ると、読み直す（`foundation.motion`）。
- フィルター（横に並ぶカプセル、横にスクロール）：「フォロー」「あなた宛て」「リアクション」「すべてのイベント」。選んだ項目だけ文字を出し、ほかはアイコンだけ（名前は `aria-label`）。最初は「すべてのイベント」（オーナーの指示、2026-12-20）。「フォロー」は、フォローしている人の投稿だけで、返信は入れない。「すべてのイベント」には、投稿・返信・リアクションと、自分の投稿が入る（オーナーの指示、2026-12-20）。「フォロー」と「あなた宛て」には、自分の投稿は入らない。
  選んだフィルターは端末に保存する。
- 投稿の行：左に未読の点（`--seal`、未読のときだけ）、アバター（`--avatar-row`。「連絡先の写真を表示」がオンのときだけ。オフのときは欄ごとなくし、文字を左に詰める）、
  1行目に名前（未読なら太字）と右に時刻（`--label-secondary`）と「›」、
  2〜3行目に本文の頭（`--label-secondary`、2行で省略、`-webkit-line-clamp: 2`）。本文の中のカスタム絵文字も、読む画面と同じく画像で出す（オーナーの決定、2026-12-20）。
  本文の中の人の参照（`nostr:npub…`・`nostr:nprofile…`）は「@名前」で出す（色は本文と同じ。オーナーの依頼、2026-12-27）。
  本文の頭には、写真・動画・リンク・記事・予定・引用の印（予定と記事のほかの naddr は、リンクの印）を先に、同じ灰色（`--label-secondary`）の線のアイコンで出し、そのあとに文字を続ける。写真は `i-image`、動画は `i-video`、URL のリンクは `i-link`、nostr: の記事（kind:30023 の naddr）の参照は `i-article`、nostr: の投稿の参照は `i-quote`。印は文字の大きさに合わせ（`1em`）、`aria-label` で「写真」「動画」「リンク」「記事」「引用」と伝える。URL と投稿の参照は、文字では出さない（2行で切れても印が見えるように、頭に置く。オーナーの指示、2026-12-20）。
  返信なら、誰への返信でも、1行目の下に「返信先：○○」を `--text-label` で1行（長い名前は省略。オーナーの依頼、2027-01-01）。ふつうの投稿と見分けられるように、VIP・送信済み・ブックマーク・人の投稿の一覧でも同じに出す。
  自分への返信は「返信先：自分」。誰への返信か決められないときは「返信」とだけ出し、推測の名前を出さない。引用とメンションには出さない。
- リアクションの行：同じ投稿へのリアクションは1行にまとめる。名前の位置に「○○さん、△△さんほか2人」、
  本文の位置に、届いたリアクション（♡ や絵文字、最大3つ）と、あなたの投稿の頭を `--surface-quote` の上に1行。あなたの投稿の頭の印（写真・リンク・引用）も、投稿の行と同じに出す。
  時刻は最新のリアクションの時刻。
- 未読と既読は端末に保存する（Nostrには送らない）。読む画面を開いたら既読。右へのスワイプで切り替えられる。
- ブロックした人の投稿、返信、リアクションは出さない。
- ブックマークした投稿は、受信（どのフィルターでも）に出さず、ブックマークの箱だけに出す。外すと、受信に戻る（オーナーの依頼、2026-12-29）。VIP・送信済み・人の投稿の一覧には、今までどおり出す。読んでいる投稿をブックマークしても、画面は閉じず、前後の投稿へも移れる。
- 下部：左にガラスの円のフィルター（`aria-label="フィルター"`）は「フィルター」のシートを開く（オーナーの指示、2026-12-20。Apple Mail のフィルタと同じ組）：「含める」に ✓「未読」、「宛先」に ✓「宛先：自分（返信）」「Cc：自分（メンション）」（どちらかに合うもの）、切り替えの「画像付きのみ」「VIPからのみ」「今日の投稿のみ」。条件は投稿の行だけを絞る（未読は、リアクションの行も絞る）。条件は、画面を離れても残る。端末には残さず、アプリを開き直すと消える（オーナーの決定、2026-12-20）。条件に合うものがないときは「条件に合う投稿はなく、フィルターを外すと、ここに出ます。」（空の状態は、何ができるかを1文で伝える）。
  中央にガラスのカプセルの検索（プレースホルダー「検索」、iPhone では右端にマイク）、右にガラスの円の新規ポスト。
- 検索は、端末に保存した投稿の本文と名前から絞り込む。
- 新しく届いた投稿は、読んでいる位置を動かさずに、上部の「新しい投稿 N件」のカプセルで知らせる（`foundation.motion`）。
- 受信が0件のとき：「フォローしている人の投稿と、あなた宛ての返信がここに届きます」。
- VIP・送信済み・ブックマークも同じ行の形で出す（送信済みでは未読の点を出さない）。
- 送信済みには、ご自身の記事も並べる：頭に記事の印（`i-article`）、そのあとにタイトル。押すと、記事のページ（`/a/<naddr>`）を Safari で開く（オーナーの依頼、2026-12-29）。長く押すと（パソコンでは右クリックでも）、「記事を直す」のシートを出す。直すためのボタンは足さない（オーナーの依頼、2026-12-29）。直しかけの下書きがあれば「直しかけの続きを書く」にする。
- 下書きの箱の「…」には、下書きの削除だけを置く（オーナーの依頼、2026-12-28）：「下書きを選んで削除」（一覧から一件を選ぶ。残っていれば、続けて選べる）と「すべての下書きを削除」。1件だけなら「下書きを削除」の一つ。ないときは「下書きはありません。」。下書きは端末にしかなく、消すと戻せないので、必ず確かめてから消す。「受信ボックスを編集」は置かない（受信ボックスの一覧と、パソコンの行き先の列の「編集」から開く）。
- 予約の箱は、送る時刻の早い順。1行目に「明日 09:00」、2行目に本文の頭。時刻を過ぎて確かめているあいだは「送信中」、出ていなければ「送れませんでした」。押すと、取り消し（または今すぐ送る）のシート。

## Never

- 行にリアクション数、リポスト数、返信数を出さない。代わりに、それは読む画面で控えめに出す。
- 行の中に画像のサムネイルを大きく出さない。代わりに、画像や動画があれば、本文の頭に写真の印（`i-image`）や動画の印（`i-video`）を出す。
- 行の本文に、URL や nostr: の投稿の参照の文字を出さない。代わりに、リンクの印（`i-link`）や引用の印（`i-quote`）を出す（オーナーの指示、2026-12-20）。
- 行をカードにしない、影を付けない。

## Skeleton

```html
<body class="screen screen--plain">
  <header class="nav">
    <a class="glass glass--circle" href="#/mailboxes" aria-label="受信ボックス"><svg class="icon" aria-hidden="true"><!-- chevron-left --></svg></a>
    <!-- スクロール中だけ見える -->
    <button class="glass glass--capsule nav__title" type="button" aria-label="受信の先頭へ戻る"><span class="nav__title-text">受信</span></button>
    <button class="glass glass--circle" type="button" aria-label="その他"><svg class="icon" aria-hidden="true"><!-- ellipsis --></svg></button>
  </header>

  <main>
    <h1 class="large-title">受信</h1>
    <p class="large-title__status">アップデート：たった今</p>

    <div class="chips" role="tablist" aria-label="フィルター">
      <button class="chip" role="tab" aria-selected="false" aria-label="フォロー" title="フォロー"><svg class="icon"><use href="#i-person"/></svg></button>
      <button class="chip" role="tab" aria-selected="false" aria-label="あなた宛て" title="あなた宛て"><svg class="icon"><use href="#i-at"/></svg></button>
      <button class="chip" role="tab" aria-selected="false" aria-label="リアクション" title="リアクション"><svg class="icon"><use href="#i-heart"/></svg></button>
      <button class="chip" role="tab" aria-selected="true" aria-label="すべてのイベント"><svg class="icon"><use href="#i-list"/></svg><span class="chip__text">すべてのイベント</span></button>
    </div>

    <ol class="list list--plain">
      <li><a class="row row--unread" href="#/e/{nevent}">
        <span class="dot" aria-label="未読"></span>
        <img class="avatar" src="{picture}" alt="" loading="lazy" decoding="async" style="view-transition-name: avatar-{id8}">
        <span class="row__text">
          <span class="row__top"><span class="row__name">{name}</span><time class="row__time" datetime="{iso}">{time}</time></span>
          <span class="row__body">{本文の頭}</span>
        </span>
      </a></li>

      <li><a class="row" href="#/e/{targetNevent}">
        <img class="avatar" src="{picture}" alt="" loading="lazy" decoding="async">
        <span class="row__text">
          <span class="row__top"><span class="row__name">{○○さん、△△さんほか2人}</span><time class="row__time">{time}</time><svg class="icon icon--stamp" aria-label="リアクション"><!-- heart --></svg></span>
          <span class="row__reactions">{♡ 🎉}</span>
          <span class="row__quote">{あなたの投稿の頭}</span>
        </span>
      </a></li>
    </ol>
  </main>

  <footer class="dock">
    <button class="glass glass--circle" type="button" aria-label="フィルター"><svg class="icon" aria-hidden="true"><!-- list-filter --></svg></button>
    <label class="glass glass--capsule search">
      <svg class="icon" aria-hidden="true"><!-- search --></svg>
      <input type="search" placeholder="検索" enterkeyhint="search" autocapitalize="off" autocorrect="off" aria-label="受信を検索">
    </label>
    <button class="glass glass--circle" type="button" aria-label="新規ポスト"><svg class="icon" aria-hidden="true"><!-- square-pen --></svg></button>
  </footer>
</body>
```
