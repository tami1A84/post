---
name: glass-only-on-floating-chrome
description: backdrop-filterは、浮いて操作する要素にだけ使われている。
severity: high
references:
  - foundation.glass
---

変更されたCSSとマークアップの中で `backdrop-filter` か `--glass-filter` を使っている箇所を、すべて確認する。
対象が、上部のナビゲーションボタンと小さなタイトル、下部のドック（フィルター・検索・新規ポスト）、読む画面のツールバー、
シート、ポップオーバーのどれでもない場合は指摘する。受信の行、受信ボックスの面、フィルターのカプセル、
画面の背景に使っている場合と、ガラスの中にガラスを重ねている場合も指摘する。`-webkit-backdrop-filter` を併記していない場合も指摘する。
