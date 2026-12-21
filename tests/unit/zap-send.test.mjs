import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zapFailureText } from '../../app/zap.js';
import { LnurlError } from '../../app/lnurl.js';
import { NwcError } from '../../app/nwc.js';

const DEFAULT_TEXT = 'ZAP を送れませんでした。もう一度お試しください。';

test('Face ID の確認を取り消したときは、送っていないと伝える', () => {
  const error = Object.assign(new Error('The operation was aborted'), { name: 'NotAllowedError' });
  assert.equal(zapFailureText(error), 'Face IDで確認できなかったので、送っていません。もう一度お試しください。');
});

test('理由ごとの文：金額・窓口・ウォレットの違いが分かる', () => {
  assert.match(zapFailureText(new LnurlError('amount-range', '1000-5000')), /受け取れる金額の外です/);
  assert.match(zapFailureText(new LnurlError('network')), /通信を確かめて/);
  assert.match(zapFailureText(new NwcError('wallet-error', 'INSUFFICIENT_BALANCE')), /残高/);
});

test('内訳（detail）は画面に出さない', () => {
  assert.equal(zapFailureText(new NwcError('wallet-error', 'INSUFFICIENT_BALANCE')).includes('INSUFFICIENT_BALANCE'), false);
  assert.equal(zapFailureText(new LnurlError('http', '503')).includes('503'), false);
});

test('払えたか分からないときは、ウォレットで確かめるよう伝える', () => {
  for (const code of ['timeout', 'bad-response']) {
    assert.match(zapFailureText(new NwcError(code)), /ウォレットで確かめて/, code);
  }
});

test('知っている理由はすべて、既定の文ではない文になる', () => {
  const codes = [
    'bad-amount', 'amount-range', 'bad-range', 'bad-address', 'not-pay-endpoint', 'network', 'http', 'service',
    'bad-json', 'bad-callback', 'bad-invoice', 'invalid-invoice', 'bad-zap-request', 'no-relay', 'bad-pubkey',
    'invalid-uri', 'relay-unreachable', 'save-failed', 'rejected', 'timeout', 'wallet-error', 'bad-response',
  ];
  for (const code of codes) {
    assert.notEqual(zapFailureText(Object.assign(new Error('x'), { code })), DEFAULT_TEXT, code);
  }
});

test('知らない理由・コードのないエラーは、既定の文になる', () => {
  assert.equal(zapFailureText(new Error('something unknown')), DEFAULT_TEXT);
  assert.equal(zapFailureText(Object.assign(new Error('x'), { code: 'webln-missing' })), DEFAULT_TEXT);
  assert.equal(zapFailureText(null), DEFAULT_TEXT);
});
