// 表示の整え方：名前、Nostr ID の省略、頭文字、時刻、画像の URL。どれも、相手が書いた文字列を信用しない前提で扱う。
import { isWellFormed } from './events.js';
import { npubFromHex } from './bech32.js';

// 制御文字と、表示をずらす文字（方向の制御など）は空白にする（foundation.identity）
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

export function cleanLine(value, max = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// 省略した Nostr ID（npub1q3…8xk2）
export function shortNpub(pubkey) {
  try {
    const npub = npubFromHex(pubkey);
    return `${npub.slice(0, 7)}…${npub.slice(-4)}`;
  } catch {
    return '';
  }
}

// 16進の省略（先頭8文字…末尾4文字）。出すのは「鍵とセキュリティ」の画面だけ。全部は、コピーで取る（foundation.type）
export function shortHex(hex) {
  const value = String(hex ?? '');
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

// 名前の優先順位（foundation.identity）：display_name → name → 確認済みアドレスの@より前 → 省略した Nostr ID（fallback を渡すと、それを出す）
export function displayName(pubkey, profile, { verified = false, fallback = null } = {}) {
  const name = cleanLine(profile?.display_name) || cleanLine(profile?.name);
  if (name) return name;
  if (verified) {
    const address = cleanLine(profile?.nip05, 254);
    const at = address.indexOf('@');
    if (at > 0) return address.slice(0, at);
  }
  return fallback ?? shortNpub(pubkey);
}

// 写真がないときの頭文字（書記素単位で1文字）
export function initialOf(name) {
  const text = cleanLine(name, 40);
  if (!text) return '';
  const segments = typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)] : [];
  const first = segments.length ? segments[0].segment : [...text][0];
  return (first ?? '').toUpperCase();
}

// https の URL だけを通す（写真など、相手が決める URL）
export function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value)) return null;
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}

// 相手のプロフィール（kind:0）の内容を、表示に使う形にする。形が違えば空の値
export function parseProfile(event) {
  const empty = { name: '', display_name: '', picture: '', nip05: '', lud16: '' };
  if (!event || !isWellFormed(event) || event.kind !== 0) return empty;
  let data;
  try {
    data = JSON.parse(event.content);
  } catch {
    return empty;
  }
  if (!data || typeof data !== 'object') return empty;
  return {
    name: cleanLine(data.name, 100),
    display_name: cleanLine(data.display_name, 100),
    picture: httpsUrl(data.picture) ?? '',
    nip05: cleanLine(data.nip05, 254),
    // ライトニングアドレス（ZAP の受け取り先）。形の確かめは lnurl.js の lnurlPayUrl がする
    lud16: cleanLine(data.lud16, 254),
  };
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const pad = (n) => String(n).padStart(2, '0');
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

// 一覧の時刻：今日なら「12:40」、昨日なら「昨日」、今週なら曜日、それより前は「2026/12/01」（foundation.voice）
export function timeLabel(unixSeconds, now = Date.now()) {
  const date = new Date(unixSeconds * 1000);
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(date)) / 86400000);
  if (days <= 0) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 1) return '昨日';
  if (days < 7) return `${WEEK[date.getDay()]}曜日`;
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

// 読む画面の時刻：年月日と時刻まで
export function fullTimeLabel(unixSeconds) {
  const date = new Date(unixSeconds * 1000);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 予約の時刻（これから先）：今日・明日なら「明日 9:00」の形、それより先は年月日と時刻
export function scheduleLabel(unixSeconds, now = Date.now()) {
  const date = new Date(unixSeconds * 1000);
  const days = Math.round((startOfDay(date) - startOfDay(new Date(now))) / 86400000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 0) return `今日 ${time}`;
  if (days === 1) return `明日 ${time}`;
  return fullTimeLabel(unixSeconds);
}

// <input type="datetime-local"> の値（端末の時刻。2026-12-24T09:00）と、秒の行き来。形が違えば null
export function toLocalInput(unixSeconds) {
  const date = new Date(unixSeconds * 1000);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function fromLocalInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(value ?? ''))) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : Math.floor(time / 1000);
}

// 写真の名前（avatar の view-transition-name）。イベントの id の先頭8文字（foundation.motion）
export const avatarTransitionName = (id) => `avatar-${String(id).slice(0, 8)}`;

// 2枚以上の写真の並べ方。写真ごとのマスの大きさ（half：2列、third：3列、large：2×2の大きいマス）。
// どの枚数でも、行の右に空きを作らず、写真を隠さない。3枚は、大きい1枚と小さい2枚。4枚は2列を2行。あとは3列にし、余る分だけ、先頭を2列にする
export function photoCells(count) {
  if (count === 3) return ['large', 'third', 'third'];
  const halves = [0, 4, 2][count % 3];
  return Array.from({ length: count }, (_, index) => (index < halves ? 'half' : 'third'));
}
