// atwig.xyz への引っ越し（app/origin.js）。post.atwig.xyz のときだけ rpId が atwig.xyz になり、今のドメインでは変わらない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { canCreatePasskey, onFamilyDomain, rpIdFor } from '../../app/origin.js';

test('post.atwig.xyz では、パスキーの rpId は atwig.xyz（4つのアプリで共通）', () => {
  assert.equal(onFamilyDomain('post.atwig.xyz'), true);
  assert.equal(rpIdFor('post.atwig.xyz'), 'atwig.xyz');
});

test('今のドメインと localhost では、rpId はホスト名のまま', () => {
  assert.equal(rpIdFor('www.npost.xyz'), 'www.npost.xyz');
  assert.equal(rpIdFor('localhost'), 'localhost');
  assert.equal(onFamilyDomain('contact.atwig.xyz'), false);
  assert.equal(onFamilyDomain('www.atwig.xyz'), false);
});

test('パスキーを作ってよいのは、今の本番・post.atwig.xyz・localhost だけ', () => {
  assert.equal(canCreatePasskey('www.npost.xyz'), true);
  assert.equal(canCreatePasskey('post.atwig.xyz'), true);
  assert.equal(canCreatePasskey('localhost'), true);
  assert.equal(canCreatePasskey('contact.atwig.xyz'), false);
  assert.equal(canCreatePasskey('npost.xyz'), false);
});
