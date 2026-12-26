// 隅のゴースト（ghost.atwig.xyz/corner）の中に、見えない枠として置かれるページ（here.html）の中身。画面は出さない。
// ゴーストの「いま、どこを開いている？」を、このアプリの開いている画面に渡し、答えをゴーストだけに返す。
// 答えるのは画面のほう（lib の here）。ここは取り次ぐだけで、何も読まず、覚えない。サーバーやリレーには送らない。
// @twig のアプリで、同じファイルを置く。
;(() => {
  const GHOST = 'https://ghost.atwig.xyz'
  if (window.parent === window) return
  // 同じブラウザの、同じアプリのページにだけ届く
  const channel = new BroadcastChannel('twig:here')
  window.addEventListener('message', (e) => {
    if (e.origin !== GHOST || e.source !== window.parent) return
    if (typeof e.data?.ask === 'string') channel.postMessage({ ask: e.data.ask.slice(0, 64) })
  })
  // 宛先を書いて渡すので、ほかのサイトがこのページを枠に入れても、何も届かない
  channel.addEventListener('message', (e) => {
    if (e.data?.here) window.parent.postMessage({ here: e.data.here }, GHOST)
  })
  window.parent.postMessage({ ready: true }, GHOST)
})()
