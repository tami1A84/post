// 見本（マージしない）：作りものの人と投稿で、サインインせずに画面を見る。本物のリレーにはつながない。
import { schnorr, sha256, bytesToHex } from './app/vendor/nostr.js';
const enc = new TextEncoder();
const person = (n, name) => { const sk = new Uint8Array(32).fill(n); return { sk, name, pubkey: bytesToHex(schnorr.getPublicKey(sk)) }; };
const sign = (who, kind, content, tags, ago) => {
  const created_at = Math.floor(Date.now() / 1000) - ago;
  const id = bytesToHex(sha256(enc.encode(JSON.stringify([0, who.pubkey, created_at, kind, tags, content]))));
  const raw = Uint8Array.from(id.match(/../g), (h) => parseInt(h, 16));
  return { id, pubkey: who.pubkey, created_at, kind, tags, content, sig: bytesToHex(schnorr.sign(raw, who.sk)) };
};
const me = person(21, 'わたし'), a = person(22, 'あおい'), b = person(23, 'つばめ文具店'), c = person(24, 'はる'), d = person(25, 'みなと'), e = person(26, 'こよみ');
const all = [me, a, b, c, d, e];
const ev = all.map((p) => sign(p, 0, JSON.stringify({ name: p.name }), [], 900000));
ev.push(sign(me, 3, '', all.slice(1).map((p) => ['p', p.pubkey]), 900000));
const mine = sign(me, 1, '年賀状、今年は粘土で作ってみることにしました。', [], 20000);
const long = sign(a, 1, `冬の朝、駅までの道を少しだけ遠回りしました。\n\nいつもは急いで通りすぎる川沿いに、鳥が何羽か集まっていて、しばらく橋の上から見ていました。水面に光が当たって、そこだけ春みたいでした。\n\n手紙を書くときも、こういう遠回りがいちばん書きたいことだったりします。用件はすぐ終わるのに、余白のほうが長くなる。\n\n年内にあと何通か書けたらいいなと思っています。`, [], 1500);
const reply = sign(c, 1, 'いいですね。できたら写真を見せてください。', [['e', mine.id, '', 'root'], ['p', me.pubkey]], 2600);
ev.push(mine, long, reply,
  sign(d, 1, '港の夕焼け。今日はここまで。', [], 400),
  sign(c, 1, 'わかります。私も遠回りの日に書いた手紙のほうが、あとで読み返したくなります。', [['e', long.id, '', 'root'], ['p', a.pubkey]], 1000),
  sign(e, 1, '橋の名前、よかったら教えてください。', [['e', long.id, '', 'root'], ['p', a.pubkey]], 700),
  sign(b, 1, '年末は28日まで開けています。便箋の新しい柄が入りました。冬の星座です。', [], 5200),
  sign(e, 1, '来年の手帳に、もう3つ予定が入っている。早い。', [], 8200),
  sign(d, 7, '+', [['e', mine.id], ['p', me.pubkey], ['k', '1']], 3300),
  sign(b, 7, '+', [['e', long.id], ['p', a.pubkey], ['k', '1']], 1200),
  sign(d, 7, '🌅', [['e', long.id], ['p', a.pubkey], ['k', '1']], 1100));
['本屋で30分だけ、と決めて入って2時間。', '豆を挽く音で起きるのが好きです。', '古い万年筆を洗ったら、まだ青いインクが出てきた。', '今日の空は、切手の色。', '編み物、袖のところでまた止まっています。', '図書館の返却期限が明日。まだ半分。', '雨の音を録音して、作業用に流している。', '駅前のたい焼き屋さん、尻尾まであんこ。', '机の上を片づけたら、去年の手紙が出てきた。返事を書きます。', '冬至のゆず、まだいい香り。'].forEach((t, i) => ev.push(sign(all[1 + (i % 5)], 1, t, [], 12000 + i * 5400)));
const match = (f, x) => (!f.kinds || f.kinds.includes(x.kind)) && (!f.authors || f.authors.includes(x.pubkey)) && (!f.ids || f.ids.includes(x.id)) && (!f.since || x.created_at >= f.since) && Object.entries(f).every(([k, v]) => k[0] !== '#' || x.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1])));
class DemoSocket extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) { super(); this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.#emit('open', new Event('open')); }, 30); }
  #emit(type, event) { this[`on${type}`]?.(event); this.dispatchEvent(event); }
  #say(x) { setTimeout(() => this.#emit('message', new MessageEvent('message', { data: JSON.stringify(x) })), 10); }
  send(raw) {
    const [type, sub, ...filters] = JSON.parse(raw);
    if (type === 'EVENT') this.#say(['OK', sub.id, false, 'blocked: demo']);
    if (type !== 'REQ') return;
    for (const x of ev) if (filters.some((f) => match(f, x))) this.#say(['EVENT', sub, x]);
    this.#say(['EOSE', sub]);
  }
  close() { this.readyState = 3; this.#emit('close', new CloseEvent('close')); }
}
window.WebSocket = DemoSocket;
export const pubkey = me.pubkey;
delete Navigator.prototype.serviceWorker;
localStorage.setItem('nosskey_keyinfo', JSON.stringify({ credentialId: '00', pubkey: me.pubkey, salt: '6e6f7374722d6b6579' }));
