// リレーごとに1本の接続。同じリレーへの読みは、中身が違っても、この1本に別々の REQ で乗せる（オーナーの依頼、2026-12-30）。
// 使うのは読み（relay.js と stream.js）だけ。EVENT を送る publish.js、ウォレット（nwc.js）、署名アプリ（signer.js）は、別の接続のまま。
// - 一度に開いておく読みは OPEN_READS まで。残りは順番を待つ。リレーが「多すぎる」と言ったら、その数まで減らして、断られた読みを頼み直す。
// - 一つの読みが断られても（CLOSED）、時間切れでも、ほかの読みは続ける。
// - 途中で接続が切れたら、つなぎ直して、一度だけ頼み直す。はじめからつながらないリレーは、すぐに終える。
// - 読みがなくなったら、少し待って（続けて読むことが多いため）閉じる。
const OPEN_READS = 8; // リレーの上限（NIP-11 の max_subscriptions）は、10や20のことが多い
const URGENT_READS = 2; // 画面が待っている読みのために、同期の読みでは使わない分
const IDLE_MS = 5000;
const TOO_MANY = /too many|concurrent|max\w*\W+(\w+\W+)?sub|subscription limit/i;

const pools = new Map(); // WebSocket の実装（テストでは差し替える）→ (url → いまの接続)

class Line {
  constructor(url, lines, WebSocketImpl) {
    Object.assign(this, { url, lines, WebSocketImpl, socket: null, ready: false, limit: OPEN_READS, heardAt: 0, idle: null });
    this.waiting = []; // まだ送っていない読み
    this.open = new Map(); // 送った読み：subId → 読み
  }

  add(read) {
    clearTimeout(this.idle);
    if (read.urgent) this.waiting.unshift(read);
    else this.waiting.push(read);
    if (this.socket) this.pump();
    else this.connect();
  }

  connect() {
    let socket;
    try {
      socket = new this.WebSocketImpl(this.url);
    } catch {
      queueMicrotask(() => this.fail());
      return;
    }
    this.socket = socket;
    this.ready = false;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.ready = true;
      this.pump();
    };
    socket.onmessage = (message) => {
      if (this.socket === socket) this.receive(message.data);
    };
    const lost = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.ready) this.again();
      else this.fail();
    };
    socket.onerror = lost;
    socket.onclose = lost;
  }

  send(message) {
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      // 送れないときは、接続が切れた知らせか、時間切れで終わる
    }
  }

  // 読みを終えたことを伝える。開いている接続にだけ送る（閉じた接続に送ると、ブラウザがエラーを出す）
  sendClose(read) {
    if (this.socket?.readyState === 1) this.send(['CLOSE', read.subId]);
  }

  hasRoom() {
    const urgent = this.waiting[0]?.urgent && this.limit === OPEN_READS;
    return this.waiting.length > 0 && this.open.size < this.limit + (urgent ? URGENT_READS : 0);
  }

  pump() {
    while (this.ready && this.socket && this.hasRoom()) {
      const read = this.waiting.shift();
      read.subId = `read-${Math.random().toString(36).slice(2, 10)}`; // 頼み直すときは、前の返事と混ざらないように替える
      read.got = false;
      read.sentAt = Date.now();
      this.open.set(read.subId, read);
      this.send(['REQ', read.subId, ...read.filters]);
    }
    if (this.ready) for (const read of this.waiting) read.queued = true;
  }

  receive(raw) {
    this.heardAt = Date.now();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(data)) return;
    if (data[0] === 'NOTICE') {
      // どの読みかを言わずに断るリレーもある。最後に送った、まだ何も届いていない読みのこととみなす
      const read = TOO_MANY.test(data[1]) ? [...this.open.values()].filter((one) => !one.got).at(-1) : null;
      if (read && this.open.size > 1) {
        this.sendClose(read);
        this.later(read);
      }
      return;
    }
    const read = this.open.get(data[1]);
    if (!read) return;
    if (data[0] === 'EVENT') {
      read.got = true;
      read.onEvent(data[2]);
    } else if (data[0] === 'EOSE') {
      this.release(read);
      read.onEnd(true);
    } else if (data[0] === 'CLOSED') {
      if (TOO_MANY.test(data[2]) && this.open.size > 1) {
        this.later(read);
        return;
      }
      this.open.delete(read.subId);
      this.next();
      read.onEnd(false);
    }
  }

  // 多すぎて断られた読み。いま受けてもらえている数を上限にして、空いたら頼み直す（上限は減るだけなので、くり返しは終わる）
  later(read) {
    this.open.delete(read.subId);
    this.limit = Math.min(this.limit, this.open.size);
    this.waiting.unshift(read);
  }

  // 途中で切れた。多すぎると切るリレーもあるので、同時に頼む数を半分にする
  again() {
    const sent = [...this.open.values()];
    this.open.clear();
    this.limit = Math.max(1, Math.floor(this.limit / 2));
    this.waiting.unshift(...sent.filter((read) => !read.retried));
    const over = sent.filter((read) => read.retried);
    for (const read of sent) read.retried = true;
    if (this.waiting.length) this.connect();
    else this.leave();
    for (const read of over) read.onEnd(false);
  }

  fail() {
    const reads = [...this.open.values(), ...this.waiting];
    this.open.clear();
    this.waiting = [];
    this.leave();
    for (const read of reads) read.onEnd(false);
  }

  // 読みを終える。送ってあれば CLOSE を送り、空いたところで次を頼む
  release(read) {
    if (this.open.delete(read.subId)) this.sendClose(read);
    else this.waiting = this.waiting.filter((one) => one !== read);
    this.next();
  }

  next() {
    this.pump();
    if (this.open.size || this.waiting.length) return;
    clearTimeout(this.idle);
    if (this.lines.get(this.url) === this) this.idle = setTimeout(() => this.close(), IDLE_MS);
    else this.close();
  }

  // 新しい読みを、この接続に乗せない。残っている読みが終わったら閉じる
  retire() {
    this.leave();
    if (!this.open.size && !this.waiting.length) this.close();
  }

  leave() {
    clearTimeout(this.idle);
    if (this.lines.get(this.url) === this) this.lines.delete(this.url);
  }

  close() {
    this.leave();
    const { socket } = this;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // 閉じられなくても、結果は変わらない
    }
  }
}

// 一つのリレーから読む。url は normalizeRelayUrl を通したもの。onEvent には届いたまま（確かめる前）のイベントを渡す。
// urgent は、画面が待っている読み：順番の先頭に入れる。
// onEnd は一度だけ呼ぶ：true は最後まで返事をした（EOSE）、false は断られた・つながらない・切れた。
// 戻り値の stop で、途中でやめる（onEnd は呼ばない）。silent は時間切れのとき：頼んでから何も聞こえていなければ、
// 切れたことに気づいていない接続かもしれないので、次の読みは新しくつなぐ。
// queued は、リレーは返事をしているのに、順番を待たされた読みか（時間切れを、もう少し延ばすため）
export function readFrom(url, filters, { onEvent, onEnd, urgent = false, WebSocketImpl = globalThis.WebSocket }) {
  if (!pools.has(WebSocketImpl)) pools.set(WebSocketImpl, new Map());
  const lines = pools.get(WebSocketImpl);
  if (!lines.has(url)) lines.set(url, new Line(url, lines, WebSocketImpl));
  const line = lines.get(url);
  const read = { filters, onEvent, urgent, subId: null, got: false, queued: false, retried: false, sentAt: Date.now(), over: false };
  read.onEnd = (answered) => {
    if (read.over) return;
    read.over = true;
    onEnd(answered);
  };
  const askedAt = read.sentAt;
  line.add(read);
  return {
    stop({ silent = false } = {}) {
      if (read.over) return;
      read.over = true;
      if (silent && line.heardAt < read.sentAt) line.leave();
      line.release(read);
    },
    queued: () => !read.over && read.queued && line.heardAt > askedAt,
  };
}

// 画面が隠れて戻ったとき：iOS は裏に回ると接続を切り、切れたことがすぐには分からないので、これからの読みは新しくつなぐ（platform.safari）
export function retireLines(WebSocketImpl = globalThis.WebSocket) {
  for (const line of [...(pools.get(WebSocketImpl)?.values() ?? [])]) line.retire();
}
