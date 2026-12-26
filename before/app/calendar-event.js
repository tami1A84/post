// カレンダーの予定（NIP-52：31922 は終日、31923 は時刻つき）を、カードに出す形にする。
// 日時は、この端末のタイムゾーンで出す（書き方は @twig のカレンダーと同じ：「2026年12月24日(木) 18:00〜20:00」）。
import { tagValues } from './events.js';
import { cleanLine } from './format.js';

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const pad = (n) => String(n).padStart(2, '0');

// 招待状のアプリ（@twig）で作った予定の目印（NIP-32 のラベルの名前空間）
const INVITATION_LABEL = 'xyz.atwig.invitation';
const BODY_MAX = 2000;

// 説明：改行は残し、行ごとに整える（制御文字と、表示をずらす文字を除く）
const bodyText = (value) =>
  String(value ?? '')
    .slice(0, BODY_MAX * 2)
    .split(/\r\n|\r|\n/)
    .map((line) => cleanLine(line, BODY_MAX))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, BODY_MAX);

// 'YYYY-MM-DD' を、この端末の日付にする。実在しない日は null
function dayOf(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

const secondsOf = (value) => (/^\d{1,11}$/.test(value) ? Number(value) : null);
const dateText = (date, withYear = true) => `${withYear ? `${date.getFullYear()}年` : ''}${date.getMonth() + 1}月${date.getDate()}日(${WEEK[date.getDay()]})`;
const timeText = (date) => `${date.getHours()}:${pad(date.getMinutes())}`;
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const lastText = (first, last) => dateText(last, first.getFullYear() !== last.getFullYear());

// 終日の終わりの日は、含まない（NIP-52）
function allDayText(start, end) {
  const first = dayOf(start);
  if (!first) return '';
  const until = dayOf(end);
  const last = until && until > first ? new Date(until.getFullYear(), until.getMonth(), until.getDate() - 1) : first;
  return sameDay(first, last) ? `${dateText(first)} 終日` : `${dateText(first)}〜${lastText(first, last)} 終日`;
}

function timedText(start, end) {
  const from = secondsOf(start);
  if (from === null) return '';
  const first = new Date(from * 1000);
  const head = `${dateText(first)} ${timeText(first)}`;
  const to = secondsOf(end);
  if (to === null || to <= from) return head;
  const last = new Date(to * 1000);
  return sameDay(first, last) ? `${head}〜${timeText(last)}` : `${head}〜${lastText(first, last)} ${timeText(last)}`;
}

export function eventOf(event) {
  const tag = (name) => tagValues(event, name)[0] ?? '';
  return {
    title: cleanLine(tag('title'), 200) || cleanLine(tag('name'), 200),
    when: event.kind === 31922 ? allDayText(tag('start'), tag('end')) : timedText(tag('start'), tag('end')),
    location: cleanLine(tag('location'), 200),
    description: bodyText([tag('summary'), event.content].filter(Boolean).join('\n\n')),
    invitation: tagValues(event, 'L').includes(INVITATION_LABEL),
  };
}
