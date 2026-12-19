// 返信の印（NIP-10）。返信先の投稿から、会話の根（root）と直前の投稿（reply）を読み、返信のタグを作る。
import { isHex64 } from './events.js';

const eventTags = (event) => event.tags.filter((tag) => tag[0] === 'e' && isHex64(tag[1]));

// 投稿のタグから、会話の根と、直前の投稿の id を読む。印がない古い形（legacy）は、最初の e を根、最後の e を直前とする
export function parentRefOf(event) {
  const refs = eventTags(event);
  const root = refs.find((tag) => tag[3] === 'root');
  const reply = refs.find((tag) => tag[3] === 'reply');
  if (root || reply) return { rootId: (root ?? reply)[1], replyId: (reply ?? root)[1] };
  if (refs.length > 0) return { rootId: refs[0][1], replyId: refs[refs.length - 1][1] };
  return { rootId: null, replyId: null };
}

export function isReply(event) {
  return parentRefOf(event).replyId !== null;
}

// 返信のタグ：根（root）と、返信先（reply）。返信先の投稿者と、その人の p タグも付ける（flow.publish）
export function replyTagsFor(parent) {
  const { rootId } = parentRefOf(parent);
  const root = rootId ?? parent.id;
  const tags = [['e', root, '', 'root']];
  if (parent.id !== root) tags.push(['e', parent.id, '', 'reply']);
  tags.push(['p', parent.pubkey]);
  for (const tag of parent.tags) {
    if (tag[0] === 'p' && isHex64(tag[1]) && tag[1] !== parent.pubkey) tags.push(['p', tag[1]]);
  }
  return tags;
}
