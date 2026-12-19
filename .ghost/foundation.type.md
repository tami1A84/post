---
for: 文字を含む画面すべて。文字の大きさ、太さ、書体、Dynamic Type、大きなタイトル、読む画面の本文。
materials:
  - .ghost/materials/tokens.css
---

## Usage

このアプリは読むためのもの。文字がいちばん大切な素材になる。

書体はシステムフォントだけを使う（Webフォントは読み込まない）。iPhoneではOS標準の書体になり、
日本語はヒラギノで表示される。読み込みが速く、OSと見分けがつかないことを優先する。

文字の大きさは、ユーザーがiPhoneで設定した文字サイズ（Dynamic Type）に従う。
ルートに `font: -apple-system-body` を指定し、そのほかの大きさはすべて `rem` で決める。

画面の上には、メールと同じく**大きなタイトル**（「メールボックス」「受信」「新規ポスト」）を置き、
スクロールすると上部のナビゲーションに小さく縮む（`foundation.motion`）。

文字の階層は、大きさの前に、まず太さと色で作る。補足は小さくするのではなく、`--label-secondary` にする。

## Rules

- 文字のスタイルは8つだけ：`--text-large-title`、`--text-display`、`--text-headline`、`--text-body`、
  `--text-reading`、`--text-label`、`--text-section`、`--text-mono`。
- `html { font: -apple-system-body; }` を指定する。その前に、Safari以外に向けて
  `font-size: 17px` をフォールバックとして書く。
- フォントサイズを `px` で書かない（境界線と固定サイズのアイコンは除く）。
- 入力欄の文字は必ず16px相当以上にする（入力時にSafariが自動で拡大するのを防ぐ）。
- 読む画面の本文は `--text-reading`。140字以下で改行のない短い投稿は `--text-display` で大きく出してよい。
- 本文の改行はそのまま残す（`white-space: pre-wrap`）。長いURLは `overflow-wrap: anywhere` で折り返す。
- 日本語の本文は `line-break: strict` にし、行頭に句読点や小さい「っ」が来ないようにする。
- 未読の行は、名前を `--text-headline`（太字）、既読の行は名前の太さを `--text-body` と同じ400にする。
  メールと同じく、太さで「まだ読んでいない」を伝える（色の点と合わせて2つの手がかり）。
- npub、16進の鍵、リレーURLは `--text-mono` で書き、途中を省略して表示する（例：`npub1q3…8xk2`）。

## Never

- Webフォントや装飾的な見出し書体を足さない。代わりに、システムフォントの太さで強弱をつける。
- 本文を `--label-secondary` の灰色で書かない（受信の行の2行目以降は除く）。代わりに、読む画面の本文は必ず `--label`。
