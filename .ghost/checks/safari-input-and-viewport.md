---
name: safari-input-and-viewport
description: iPhoneのSafariで、入力時の自動拡大、拡大の禁止、100vh、セーフエリアの問題がない。
severity: medium
references:
  - platform.safari
  - foundation.type
---

入力欄の文字が16px相当以上か、ビューポートに `user-scalable=no` や `maximum-scale` がないか、
`100vh` を使っていないか、下に固定した要素が `env(safe-area-inset-bottom)` を考慮しているか、
`alert`／`confirm`／`prompt` を使っていないかを確認する。
