// ウォレット（NWC、NIP-47）の代わり。接続文字列のリレーで、案内（kind 13194）と依頼（kind 23194）を受け、返事（kind 23195）を返す。
// schemes は読める暗号（['nip04']、['nip44_v2']、['nip44_v2', 'nip04'] など）。読めない暗号の依頼には返事をしない（本物のウォレットと同じ）。
// info: true のとき、案内（kind 13194、encryption タグに schemes を並べたもの）を出す。false のときは出さない（NIP-04 として扱われる）。
// 届いた依頼（requests）、読めた依頼の種類（methods：get_info や pay_invoice）、払った請求書（paid）、払いに使った暗号（schemesUsed）を記録する。
// 払いの依頼が、ウォレットのリレーにだけ届いたことを確かめるため。
// get_info（接続の確認）には、ウォレットの名前などを返す。払いはしない。
// error を渡すと、払いの返事に error を入れて断る（ウォレットが断ったときの画面を確かめるため）。
// delayMs で、払いの返事を遅らせる（送信中の画面を確かめるため）。
import { publicKeyOf, signWithSecret } from '../../app/local-sign.js';
import { nip04Decrypt, nip04Encrypt } from '../../app/nip04.js';
import { nip44Decrypt, nip44Encrypt } from '../../app/nip44.js';

export function nwcWallet({ walletSecret, preimage, error = null, delayMs = 0, schemes = ['nip04'], info = false }) {
  const wallet = {
    walletPubkey: publicKeyOf(walletSecret),
    requests: [],
    methods: [],
    paid: [],
    schemesUsed: [],
    subs: [],
  };
  const infoEvent = info
    ? signWithSecret(
        {
          kind: 13194,
          created_at: Math.floor(Date.now() / 1000),
          tags: [['encryption', schemes.join(' ')]],
          content: 'pay_invoice',
        },
        walletSecret,
      )
    : null;
  wallet.handler = (ws) => {
    ws.onMessage(async (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message[0] === 'REQ') {
        const [, subId, ...filters] = message;
        wallet.subs.push({ ws, subId, filters });
        if (infoEvent && filters.some((filter) => filter.kinds?.includes(13194))) {
          ws.send(JSON.stringify(['EVENT', subId, infoEvent]));
        }
        ws.send(JSON.stringify(['EOSE', subId]));
        return;
      }
      if (message[0] === 'CLOSE') {
        wallet.subs = wallet.subs.filter((sub) => !(sub.ws === ws && sub.subId === message[1]));
        return;
      }
      if (message[0] !== 'EVENT') return;
      const request = message[1];
      wallet.requests.push(request);
      ws.send(JSON.stringify(['OK', request.id, true, '']));
      const scheme = request.tags.some((tag) => tag[0] === 'encryption' && tag[1] === 'nip44_v2') ? 'nip44_v2' : 'nip04';
      if (!schemes.includes(scheme)) return;
      const body = JSON.parse(
        scheme === 'nip44_v2'
          ? await nip44Decrypt(walletSecret, request.pubkey, request.content)
          : await nip04Decrypt(walletSecret, request.pubkey, request.content),
      );
      wallet.methods.push(body.method);
      let result;
      if (body.method === 'get_info') {
        // 接続の確認：ウォレットの名前などを返す（払いはしない）
        result = { result_type: 'get_info', error: null, result: { alias: 'test wallet', methods: ['pay_invoice', 'get_info'] } };
      } else {
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        wallet.paid.push(body.params.invoice);
        wallet.schemesUsed.push(scheme);
        result = error
          ? { result_type: 'pay_invoice', error: { code: error, message: 'test refusal' } }
          : { result_type: 'pay_invoice', result: { preimage, fees_paid: 0 } };
      }
      const text = JSON.stringify(result);
      const response = signWithSecret(
        {
          kind: 23195,
          created_at: Math.floor(Date.now() / 1000),
          tags: [
            ['p', request.pubkey],
            ['e', request.id],
          ],
          content:
            scheme === 'nip44_v2'
              ? await nip44Encrypt(walletSecret, request.pubkey, text)
              : await nip04Encrypt(walletSecret, request.pubkey, text),
        },
        walletSecret,
      );
      for (const sub of wallet.subs) {
        if (!sub.filters.some((filter) => filter['#e']?.includes(request.id))) continue;
        try {
          sub.ws.send(JSON.stringify(['EVENT', sub.subId, response]));
        } catch {
          // 閉じた接続には送らない
        }
      }
    });
  };
  return wallet;
}
