---
for: 新規ポストのシート。新しい投稿、返信、引用。本文の入力、メンションの候補、送信、下書き。
materials:
  - .ghost/materials/tokens.css
  - locator: .ghost/materials/example.screens.html
    note: 4画面の見本。
---

## Usage

どの画面からでも、下からせり上がる1枚のシート。後ろの画面は少し暗くなり、上端が少し見えている。
件名はない（kind:1には件名がないため）。宛先の代わりに、返信のときだけ「返信先」が出る。
開いたらすぐに本文を打てる。

## Rules

- `<dialog>` を `showModal()` で開く。上端の角丸は `--radius-surface`、中央上につまみ。下へ引くと閉じる。
- 上部：左にガラスの円の ×（`aria-label="閉じる"`）、右に円の ↑（`aria-label="送信"`）。
  本文が空のとき ↑ は `--tint-disabled`、打ち始めたら `--tint` の塗り（主ボタン）に変わる。
- 大きなタイトル「新規ポスト」（返信なら「返信」）。
- 返信のとき：タイトルの下に「返信先：○○さん」の行（ヘアラインで区切る）。押すと返信先の投稿を小さく見せる。
- 本文：`<textarea enterkeyhint="enter" autocapitalize="sentences">`、`--text-body`、プレースホルダーなし。
  高さは中身に合わせて伸ばす（`field-sizing: content` が使えればそれで、なければ入力のたびに高さを合わせる）。
  開いたら自動でフォーカスする。
- 「@」を打ったら、フォローしている人から名前の候補をキーボードの上に出す。選ぶと本文に「@名前」を入れ、
  送るときに `nostr:npub…` と `p` タグに変換する。
- 下部（キーボードのすぐ上、`visualViewport` に合わせて動かす）：写真を添える（ガラスの円のボタン。押すと写真を選ぶ）。
- 写真を選んだら、本文の下に一行の欄を出す（見本の小さな写真、説明、「写真を送る」、「取り消す」）。説明は「写真は公開され、一覧にも出ます。位置情報などは消してから送ります。」（オーナーの決定、2026-12-20）。
  「写真を送る」（主ボタン）で、写真を描き直して（位置情報などを消して）share.yabu.me に送り、受け付けられたら、写真の URL を本文の末尾に一行で入れる。
  送るまでは、送信は押せない。送っているあいだは、シートを閉じない。送れなかったときは、欄の中に理由を出す。
- × を押したとき、本文があれば、アクションシートで「下書きを保存」「下書きを削除」「キャンセル」。
- 初めて送るときだけ、送信の前に「投稿は公開されます。誰でも読むことができ、あとから完全に消すことはできません」と確認する。
- 送信は `flow.publish` に従う。シートはすぐに閉じ、送信済みに「送信中」で出す。失敗したら下書きに戻して、理由を伝える。

## Never

- 文字数のカウンターや「残り◯字」を出さない。代わりに、長さの上限は設けない（リレーが拒否したときだけ伝える）。
- 件名の欄を作らない。
- シートの上に独自のツールバーを重ねない。代わりに、上部は × と ↑ だけ。

## Skeleton

```html
<dialog class="sheet compose" aria-labelledby="compose-title">
  <form method="dialog">
    <span class="sheet__grabber" aria-hidden="true"></span>
    <header class="nav">
      <button class="glass glass--circle" value="close" aria-label="閉じる"><svg class="icon" aria-hidden="true"><!-- x --></svg></button>
      <span class="nav__spacer"></span>
      <button class="send" type="submit" aria-label="送信" disabled><svg class="icon" aria-hidden="true"><!-- arrow-up --></svg></button>
    </header>
    <h1 class="large-title" id="compose-title">新規ポスト</h1>
    <p class="field field--reply" hidden>返信先：<span>{name}</span></p>
    <textarea class="compose__body" aria-label="本文" enterkeyhint="enter" autocapitalize="sentences"></textarea>
  </form>
</dialog>
```
