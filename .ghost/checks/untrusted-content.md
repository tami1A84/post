---
name: untrusted-content
description: 投稿とプロフィールを、HTMLとしてではなくテキストとして描画している。
severity: high
references:
  - foundation.identity
---

kind:1 の本文、kind:0 の名前・自己紹介・画像URL、リアクションの絵文字を画面に出す箇所をすべて確認する。
`innerHTML`、`insertAdjacentHTML`、`outerHTML`、テンプレート文字列でHTMLを組み立てて差し込んでいれば指摘する。
リンクにする部分が `http:`／`https:`／`nostr:` 以外のスキーム（`javascript:` など）を通していれば指摘する。
受け取ったイベントの id と署名を確かめずに使っていれば指摘する。
