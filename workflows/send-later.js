// 予約した投稿を、時刻まで待って送る（Vercel Workflows）。待っているあいだは、何も動かない。
// 受け取るのは、端末で署名した投稿だけ。ここでは中身を変えられない（変えると署名が合わなくなる）し、鍵も持たない。
import { RetryableError, sleep } from 'workflow';
import { publishEvent } from '../app/publish.js';

export async function sendLater({ event, relays }) {
  'use workflow';
  // 時刻ちょうどより少しあとに送る（時計の進んだリレーに「未来の投稿」と断られないように）
  await sleep(new Date(event.created_at * 1000 + 1000));
  return deliver(event, relays);
}

// 1つでも受け付けたら成功（flow.publish）。どこも受け付けなければ、2分おきにやり直す（合わせて約20分）。
// 同じ投稿は id が同じなので、二度送っても、二つにはならない
async function deliver(event, relays) {
  'use step';
  const { accepted, rejected } = await publishEvent(event, relays);
  if (accepted.length === 0) {
    throw new RetryableError(`どのリレーも受け付けませんでした：${rejected.map(({ url, message }) => `${url} ${message}`).join('、')}`, { retryAfter: '2m' });
  }
  return { accepted: accepted.length };
}
deliver.maxRetries = 10;
