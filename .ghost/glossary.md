---
kinds:
  - name: standard
  - name: foundation
  - name: platform
  - name: flow
  - name: pattern
---

# standard

ブランドに依存しない共通の初期値。各項目は `Applies when` が合うときに使う。
**Obligation**（アクセシビリティ、安全性、誠実さ、機能の正しさ）は
ブランドの好みで外せない。**Default** は、明示的なブランドガイドがあれば
置き換えられる初期値。

# foundation

色、文字、レイアウト、ガラス素材、操作要素、モーション、言葉づかい、
人の表し方、画面の組み立てについての、ブランドの土台となる判断。タスクが触れる主題の
foundationはすべてpullする。foundationのルールはどの画面でも有効。

# platform

iPhoneのSafari（ホーム画面Webアプリ）を前提にした技術的な判断。
HTML、CSS、マニフェスト、アイコン、ストレージ、通知、ブラウザAPIを触るときはpullする。

# flow

鍵、署名、公開する書き込みなど、取り消しが難しい操作の流れ。サインイン、投稿、返信、
リアクション、削除、ミュート、ブックマークを扱うタスクでは必ずpullする。

# pattern

画面単位の構成。対象の画面を作る・直すときだけpullする。`## Skeleton` が
あれば、その構造から書き始める。

---

ノード本文の型：`## Usage` は考え方と判断の筋道。`## Rules` は完成物を見て
レビューできる要件。`## Never` は「Xしない、代わりにYする」。必要な節だけ置く。
トークンの実値は `.ghost/materials/tokens.css` が唯一の出どころ。
本文に色コードや数値を書き写さない。
