// 同じところからの頼みが多すぎるときに断る。数えるのは、動いているサーバーのメモリだけ（どこにも保存しない）。
// サーバーが入れ替わると数え直すので、大まかな歯止め。しっかり止めるのは、Vercel のファイアウォールの役目。
export function limiter({ max, windowMs, maxKeys = 5000 }) {
  const seen = new Map(); // 相手 → { start, count }
  return (key, now = Date.now()) => {
    const entry = seen.get(key);
    if (entry && now - entry.start < windowMs) return ++entry.count <= max;
    seen.delete(key);
    if (seen.size >= maxKeys) seen.delete(seen.keys().next().value); // いちばん古いものから忘れる
    seen.set(key, { start: now, count: 1 });
    return true;
  };
}

// 呼んだ人の IP アドレス。Vercel が付ける x-real-ip を使う（呼ぶ側は書き換えられない）
export const callerOf = (request) => request.headers.get('x-real-ip') ?? 'unknown';
