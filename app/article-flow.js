// 公開した記事を直す流れ（flow.publish の「記事」）。
// 開くときと保存する直前に、リレーのいまの版を読む。開いた版より新しいものが出ていたら、確かめてからでないと置き換えない。
// 直しかけは、保存する前に端末の下書きに残す。どの記事のどの版を直しているか（article.edit）も一緒に残すので、
// 送れなくても、途中でアプリが閉じても、公開した記事は前のままで、続きから直せる。
import { getState, update } from './store.js';
import { closeCompose, deps, discardDraft, keepDraft, loadNames, openCompose, saveNow, unlockNow } from './actions.js';
import { patchCompose } from './schedule-flow.js';
import { articleEvent, articleImageOf, buildArticleEdit, editableArticle, latestArticle, reasonText, writeArticleEdit } from './write.js';
import { addressOf, tagValues } from './events.js';
import { mentionsOf, publishedAtOf } from './content.js';
import { cleanLine } from './format.js';
import { nameOf } from './model.js';
import { forgetCard } from './article.js';
import { readUrlsOf, writeUrlsOf } from './relay-list.js';
import { threadUrls } from './sync.js';

export const TEXT = Object.freeze({
  reading: '今の記事を読んでいます…',
  gone: '公開されている記事が見つかりませんでした。消したばかりのときは、しばらくして一覧から消えます',
  saving: '保存しています…',
  offline: 'オフラインのため、保存できませんでした。下書きに残してあります。',
  saved: '記事を直しました。場所によっては、前の内容が残ることがあります。',
});

const dOf = (event) => tagValues(event, 'd')[0] ?? '';
const readFrom = (relays) => [...new Set([...writeUrlsOf(relays), ...readUrlsOf(relays)])];

// この記事の、直しかけの下書き（あれば、新しく開かずに、その続きを書く）
export const editDraftOf = (s, event) => s.local.drafts.find((draft) => draft.article?.edit && draft.article.d === dOf(event)) ?? null;

function patchSheet(address, patch) {
  const { ui } = getState();
  if (ui.sheet?.kind !== 'article' || ui.sheet.address !== address) return false;
  update({ ui: { ...ui, sheet: { ...ui.sheet, ...patch } } });
  return true;
}

// 記事を、直す欄に開く
export async function editArticle(address) {
  const s = getState();
  const me = s.me?.pubkey;
  const known = s.articles.get(address);
  if (!me || !known || s.ui.sheet?.busy) return;
  const draft = editDraftOf(s, known);
  if (draft) {
    openCompose({ ...draft, draftId: draft.id });
    return;
  }
  patchSheet(address, { busy: true, message: TEXT.reading });
  const { latest, reached } = await latestArticle({ author: me, identifier: dOf(known), urls: readFrom(s.relays), known }, deps()).catch(() => ({ latest: null, reached: 0 }));
  if (reached > 0 && !latest) {
    patchSheet(address, { busy: false, message: TEXT.gone });
    return;
  }
  // どこからも読めなければ、端末が知っている版で開く（保存する前に、もう一度読む）
  const event = latest ?? known;
  const unnamed = mentionsOf(event.content).filter((pubkey) => pubkey !== me && !getState().profiles.has(pubkey));
  await loadNames(unnamed, threadUrls(s.relays, null)).catch(() => {});
  // 読んでいるあいだにシートを閉じたか、別の鍵に替わったら、開かない
  if (getState().me?.pubkey !== me || !patchSheet(address, { busy: false, message: '' })) return;
  getState().articles.set(address, event);
  const image = articleImageOf(event);
  openCompose({
    ...editableArticle(event.content, (pubkey) => nameOf(getState(), pubkey)),
    photoUrl: image,
    article: { title: cleanLine(tagValues(event, 'title')[0] ?? '', 200), d: dOf(event), edit: { id: event.id, created_at: event.created_at, image } },
  });
}

const addressFor = (me, d) => addressOf({ kind: 30023, pubkey: me, tags: [['d', d]] });

// プレビューに出す記事。公開（保存）するときと同じ作り方で組み立てる。署名も送信もしない。
// タイトルか本文がまだなければ、あるものだけで組み立てる
export function previewOf(draft) {
  const s = getState();
  const me = s.me?.pubkey ?? '';
  const { text, mentions, photoUrl, article } = draft;
  const { title, edit } = article;
  const now = Math.floor(Date.now() / 1000);
  const known = edit ? s.articles.get(addressFor(me, article.d)) : null;
  const latest = known?.id === edit?.id ? known : null;
  const event = latest && buildArticleEdit({ latest, title, text, photoUrl, image: edit.image, mentions, now });
  if (event) return event;
  // 元の版が端末にないとき（オフラインで下書きを開いたとき）は、最初に公開した日が分からないので、直しはじめた版の日を出す
  return articleEvent({ title, text, image: photoUrl, identifier: article.d, mentions, now: latest ? publishedAtOf(latest) : (edit?.created_at ?? now) });
}

// 書いている記事を、端末の下書きに残す。下書きの id を返す
export function keepWork(draft) {
  const { ui } = getState();
  const { text, mentions, photoUrl, article } = draft;
  const draftId = keepDraft({ id: draft.draftId, text, mentions, photoUrl, article }, ui.notice);
  patchCompose(ui.compose?.token, { busy: false, message: ui.notice, draftId });
  void saveNow();
  return draftId;
}

// 直した記事を保存する（同じ住所で送り、前の版と置き換える）。できるまで、書いている画面は閉じない
export async function saveArticle(draft) {
  const s = getState();
  const me = s.me?.pubkey;
  const token = s.ui.compose?.token;
  if (!me || !token || s.ui.compose.busy) return;
  const { text, mentions, photoUrl, article } = draft;
  const address = addressFor(me, article.d);
  unlockNow();
  const draftId = keepDraft({ id: draft.draftId, text, mentions, photoUrl, article }, '');
  const stop = (message) => patchCompose(token, { busy: false, message });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    patchCompose(token, { busy: false, message: TEXT.offline, draftId });
    return;
  }
  patchCompose(token, { busy: true, message: TEXT.saving, draftId });
  void saveNow();

  const result = await writeArticleEdit(
    {
      author: me,
      identifier: article.d,
      base: article.edit,
      urls: writeUrlsOf(s.relays),
      readUrls: readFrom(s.relays),
      known: s.articles.get(address) ?? null,
      edit: { title: article.title, text, photoUrl, image: article.edit.image, mentions },
    },
    deps(),
  );
  if (getState().me?.pubkey !== me) return;
  if (result.ok) {
    getState().articles.set(address, result.event);
    forgetCard(address);
    discardDraft(draftId);
    if (getState().ui.compose?.token === token) closeCompose();
    update({ ui: { ...getState().ui, notice: TEXT.saved } });
    return;
  }
  if (result.reason === 'nothing-to-change' && !draft.draftId) {
    // 開いただけで、何も直していない。ここで作った下書きは残さない
    discardDraft(draftId);
    patchCompose(token, { busy: false, message: `${reasonText(result)}。`, draftId: null });
    return;
  }
  if (result.reason !== 'newer') {
    stop(`${reasonText(result)}。`);
    return;
  }
  // 開いたあとに、ほかの場所で直されていた。ご自身で決めるまで、どちらも変えない
  stop('');
  if (getState().ui.compose?.token !== token) return;
  update({
    ui: {
      ...getState().ui,
      sheet: {
        kind: 'confirm',
        token: `newer-${result.latest.id}`,
        title: 'ほかの場所で直されています',
        message: '直しているあいだに、この記事の新しい版が公開されました。この内容で置き換えると、そちらで直した分は消えます。',
        label: 'この内容で置き換える',
        run: () => replaceNewer({ ...draft, draftId }, result.latest),
      },
    },
  });
}

// 新しい版を確かめたうえで、置き換える。写真は、直す前と同じなら、新しい版のものを残す
function replaceNewer(draft, latest) {
  const { edit } = draft.article;
  const image = articleImageOf(latest);
  const photoUrl = draft.photoUrl === edit.image ? image : draft.photoUrl;
  return saveArticle({ ...draft, photoUrl, article: { ...draft.article, edit: { id: latest.id, created_at: latest.created_at, image } } });
}
