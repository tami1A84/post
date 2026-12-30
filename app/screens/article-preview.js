// 書いている記事のプレビュー（pattern.compose）。記事のページ（/a/<naddr>）と同じ HTML（article-html.js）と同じスタイル（article.css）で出す。
// 出すのは、鍵をかけた枠（sandbox の iframe）の中だけ。スクリプト・フォーム・画面の移動は動かず、アプリの中身にも触れない。CSP でも止める。
// リンクは、見た目だけにして押せなくする（書きかけの画面から離れないように）。
// 書いたものは、どこにも送らない。スタイルはアプリの骨組みと一緒に保存してあるので、オフラインでも同じに出る（写真は、つながるときだけ）
import { el } from '../dom.js';
import { articleHtml } from '../article-html.js';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src https:; base-uri 'none'; form-action 'none'";
// 記事のページと同じ CSS。場所は index.html の data-article の付いたリンクから読む（本番では、名前にハッシュが付く）
const stylePaths = () => [...document.querySelectorAll('link[data-article]')].map((link) => link.href);

let styles = null; // 読み終わったスタイル。読めなければ、次に開くときに読み直す
export function loadPreviewStyles() {
  styles ??= Promise.all(
    stylePaths().map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(path);
      return response.text();
    }),
  )
    .then((texts) => texts.join('\n'))
    .catch(() => {
      styles = null;
      return '';
    });
  return styles;
}

// markdown.js の anchor が作るリンク。書かれた文字の < と " は置き換わっているので、ほかの所には当たらない
const LINK = /<a href="[^"<>]*" rel="noopener noreferrer nofollow">/g;

export function previewDocument(event, { author, names, css = '' }) {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${css}</style>
</head>
<body><main class="story">${articleHtml(event, { author, names }).replace(LINK, '<a>')}</main></body>
</html>`;
}

// プレビューの枠。スタイルが読めてから中身を入れる（読む前の、飾りのない姿を見せない）
export function previewFrame(event, { author, names }) {
  const frame = el('iframe', { class: 'compose__frame', title: '記事のプレビュー', sandbox: '', referrerpolicy: 'no-referrer' });
  void loadPreviewStyles().then((css) => frame.setAttribute('srcdoc', previewDocument(event, { author, names, css })));
  return frame;
}
