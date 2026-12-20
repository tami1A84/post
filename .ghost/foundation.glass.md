---
for: ガラス素材（backdrop-filter）を使う場所と使い方。ナビゲーションボタン、下部のドック、ツールバー、シート。
materials:
  - .ghost/materials/tokens.css
---

## Usage

ガラスは、内容の上に浮いて操作するものだけに使う。下にあるものを透かすことで、
「これは内容ではなく、内容を操作する道具」だと伝える。

ガラスを使う場所は4つだけ：

1. 上部のナビゲーションボタン（戻る、編集、…、前後の投稿へ ⌃⌄、新規ポストの × と ↑）
2. 下部のドック（フィルター、検索のカプセル、新規ポストの円）
3. 読む画面の下部のツールバー（ブックマーク・リアクション・返信のカプセル）
4. シートとポップオーバー（リアクションを選ぶ、…のメニュー）

## Rules

- ガラスの指定は `background: var(--glass-fill)`、
  `-webkit-backdrop-filter: var(--glass-filter)`、`backdrop-filter: var(--glass-filter)`、
  `box-shadow: var(--glass-edge), var(--glass-shadow)` の組み合わせ。
  iOSのSafariのために `-webkit-` 付きの指定を必ず併記する。
- ガラスの要素は、角丸が `--radius-control`（円またはカプセル）。例外は二つ：シートは上端だけ `--radius-surface`。ポップオーバー（「…」のメニュー）は、面の角丸を `--radius-surface`（送られた画像どおり、オーナーの指示、2026-12-20）。
- `prefers-reduced-transparency` と `prefers-contrast: more` が有効なときは、
  トークンの側で不透明な `--glass-fallback` に切り替わる。コンポーネントの側で上書きしない。
- ガラスの上の文字とアイコンは `--label`。

## Never

- 受信の行、受信ボックスの面、画面の背景をガラスにしない。代わりに、不透明な `--surface` を使う。
- ガラスの上にガラスを重ねない。代わりに、上に乗る側を不透明にするか、1枚にまとめる。
- 受信のフィルター（「すべて」など）をガラスにしない。スクロールと一緒に動く内容の一部なので、不透明な面にする。
