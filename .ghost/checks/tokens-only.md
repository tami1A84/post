---
name: tokens-only
description: 色、角丸、余白、時間は、tokens.cssのカスタムプロパティだけで指定されている。
severity: medium
references:
  - foundation.color
  - foundation.layout
  - foundation.motion
---

変更されたスタイルの中から、16進数・`rgb()`・`hsl()` の色の直書き、
トークンにない `border-radius`、5段の余白にない `margin`／`padding`／`gap`、トークンにないアニメーションの時間や
イージングを探して指摘する。フォントサイズの `px` 指定（境界線とアイコンを除く）も指摘する。
