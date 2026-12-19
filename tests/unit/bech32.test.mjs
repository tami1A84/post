import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeEntity,
  hexFromNpub,
  hexFromNsec,
  neventFromHex,
  noteFromHex,
  npubFromHex,
  nprofileFromHex,
  nsecFromHex,
} from '../../app/bech32.js';

const HEX = 'a'.repeat(64);
const OTHER = '0123456789abcdef'.repeat(4);

test('npub と nsec は、16進と行き来できる', () => {
  const npub = npubFromHex(HEX);
  assert.match(npub, /^npub1/);
  assert.equal(hexFromNpub(npub), HEX);
  const nsec = nsecFromHex(OTHER);
  assert.match(nsec, /^nsec1/);
  assert.equal(hexFromNsec(nsec), OTHER);
});

test('nevent は、投稿の id・作者・種類を持ち、decodeEntity で取り出せる', () => {
  const nevent = neventFromHex(OTHER, { author: HEX, kind: 1, relays: ['wss://relay.example'] });
  assert.match(nevent, /^nevent1/);
  const entity = decodeEntity(nevent);
  assert.equal(entity.type, 'nevent');
  assert.equal(entity.hex, OTHER);
  assert.equal(entity.author, HEX);
  assert.equal(entity.kind, 1);
  assert.deepEqual(entity.relays, ['wss://relay.example']);
});

test('note と nprofile も読める', () => {
  assert.equal(decodeEntity(noteFromHex(OTHER)).hex, OTHER);
  const profile = decodeEntity(nprofileFromHex(HEX, { relays: ['wss://r.example'] }));
  assert.equal(profile.type, 'nprofile');
  assert.equal(profile.hex, HEX);
});

test('形の違うもの、壊れたものは例外にする', () => {
  assert.throws(() => decodeEntity('npub1invalid'));
  assert.throws(() => hexFromNpub('nsec1' + 'q'.repeat(10)));
  assert.throws(() => npubFromHex('xyz'));
});
