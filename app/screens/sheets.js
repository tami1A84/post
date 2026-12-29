// シート（下から出る一枚の<dialog>）。開いている種類は三つ：鍵の画面（取り込み・バックアップ）、
// 初回のサインイン（既存のキー）、画面から開くシート（ui.sheet）。どれも、やめる（Esc はない）で閉じられる。
// 中身は状態から組み直す。入力の途中の値（秘密鍵の貼り付け）は、組み直しても残す（importDraft）。
import { el, icon } from '../dom.js';
import { avatar } from '../components.js';
import { getState, update } from '../store.js';
import { BOXES, HEART, boxRows, context, customEmojiOf, customEmojisOf, inboxRows, nameOf, pictureOf, profileOf, rankCustomEmojis, reactionKeyOf, reactionsTo, scheduledCount, symbolOf } from '../model.js';
import { draftHead, glyphNode, headOf, mediaOnlyText } from './rows.js';
import { scheduleLabel, shortNpub, timeLabel } from '../format.js';
import { cardState, invitationLink } from '../article.js';
import { editArticle, editDraftOf } from '../article-flow.js';
import { tagValues } from '../events.js';
import { KIND } from '../write.js';
import { personHref } from './rows.js';
import * as keys from '../keys.js';
import * as passkey from '../passkey.js';
import * as signin from '../signin.js';
import { connectWallet, copyZapInvoice, disconnectWallet, prepareZap, sendZapNow, setZapAmount, setZapUri, walletViewOf, zapTargetOf, zapUriDraftText, zapViewOf } from '../zap-flow.js';
import { editScheduled, sendScheduledNow } from '../schedule-flow.js';
import { lockScroll, unlockScroll } from '../scroll-lock.js';
import {
  changeList,
  closeCompose,
  copyText,
  deleteNote,
  discardDraft,
  discardDrafts,
  keepDraft,
  markAllRead,
  newArticle,
  placeBox,
  nostrRefOf,
  openCompose,
  react,
  refresh,
  setBoxVisible,
  setBlocked,
  setNarrow,
  setUnreadOnly,
  setView,
  shareNote,
  toggleVip,
  isBlocked,
} from '../actions.js';

const EMOJI = Object.freeze([HEART, '👍', '😂', '🎉', '🙏', '😮', '😢', '👀']);
const ROOT_ID = 'sheet-root';

let open = null; // { id, dialog, dismiss }
let importDraft = ''; // 秘密鍵の貼り付け。組み直しても残すが、取り込んだら捨てる

// ログアウトと削除で、端末の予約の記録も消えるため（取り消しの札は、この端末にしかない）
export const SCHEDULED_LEAVE_NOTE = '予約した投稿はそのまま送られ、取り消せなくなります。';

const token = () => Math.random().toString(36).slice(2, 10);

// 画面から開く（同じ種類のシートは、後から開いたものに替わる）
export function openSheet(value) {
  const s = getState();
  update({ ui: { ...s.ui, sheet: { ...value, token: token() } } });
}

export function dismissSheet() {
  const s = getState();
  if (s.ui.sheet) update({ ui: { ...s.ui, sheet: null } });
}

const dismissCurrent = () => open?.dismiss?.();

// 今開くべきシートと、その閉じ方
function activeSheet(s) {
  if (s.keys.sheet) {
    return { id: `keys:${s.keys.sheet}`, dismiss: () => keys.closeSheet(), build: () => keysBody(s.keys) };
  }
  if (s.signin.choice) {
    const { choice } = s.signin;
    return { id: `signin:${choice.kind}:${choice.step ?? ''}`, dismiss: () => signin.dismiss(), build: () => signinBody(s, choice) };
  }
  if (s.ui.sheet) {
    // ZAP は、送っている間は閉じない（払いの結果を、このシートで見届けるため）
    const sending = s.ui.sheet.kind === 'zap' && s.ui.zap?.status === 'busy';
    return { id: `ui:${s.ui.sheet.token}`, dismiss: sending ? () => {} : dismissSheet, build: () => uiBody(s, s.ui.sheet), popover: { 'inbox-view': 'sheet sheet--popover', 'compose-menu': 'sheet sheet--popover sheet--compose-menu' }[s.ui.sheet.kind] };
  }
  return null;
}

// 状態からシートを描く（main.js が、状態が変わるたびに呼ぶ）
export function renderSheets(s) {
  const active = activeSheet(s);
  if (!active) {
    if (open) {
      open.dialog.close();
      open.dialog.remove();
      open = null;
      unlockScroll('sheet');
    }
    return;
  }
  if (!open || open.id !== active.id) {
    if (open) {
      open.dialog.close();
      open.dialog.remove();
      unlockScroll('sheet');
    }
    const dialog = el('dialog', { class: active.popover ?? 'sheet' });
    dialog.addEventListener('cancel', (event) => {
      // ファイル選びをやめたときの cancel も、ここまで上がってくる。シートは閉じない
      if (event.target !== dialog) return;
      event.preventDefault();
      dismissCurrent();
    });
    // ポップオーバーは、外を押すと閉じる（シートは、やめるで閉じる）
    if (active.popover) {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dismissCurrent();
      });
    }
    document.getElementById(ROOT_ID).append(dialog);
    open = { id: active.id, dialog, dismiss: active.dismiss };
    lockScroll('sheet');
    dialog.showModal();
  }
  open.dismiss = active.dismiss;
  const { title, nodes, aside = null } = active.build();
  open.dialog.setAttribute('aria-label', title);
  // 見出しの右に、いつも見えている操作（リアクションを選ぶシートの「やめる」）。見出しと一緒に上に留まる（.sheet__head）
  const heading = el('h2', { class: 'sheet__title', text: title });
  const head = aside ? el('div', { class: 'sheet__head' }, heading, aside) : heading;
  open.dialog.replaceChildren(el('div', { class: 'sheet__inner' }, el('span', { class: 'grabber', 'aria-hidden': 'true' }), head, ...nodes));
}

// ---- 部品 ----------------------------------------------------------------------

const text = (value, cls = 'sheet__text') => el('p', { class: cls, text: value });
const notice = (value) => (value ? el('p', { class: 'sheet__notice', role: 'status', text: value }) : null);
const actionsOf = (...children) => el('div', { class: 'sheet__actions' }, ...children);
const item = (label, onClick, extra = {}) => el('button', { class: 'sheet__item', type: 'button', onclick: onClick, ...extra }, label);
const cancel = (label = 'やめる') => el('button', { class: 'button button--text', type: 'button', onclick: dismissCurrent, text: label });

// ---- 鍵（取り込み・バックアップ） ----------------------------------------------------

function keysBody(k) {
  if (k.sheet === 'import') {
    const input = el('textarea', { class: 'secret-input', rows: '3', 'aria-label': '秘密鍵', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    input.value = importDraft;
    input.addEventListener('input', () => {
      importDraft = input.value;
    });
    return {
      title: '秘密鍵を取り込む',
      nodes: [
        text('nsec で始まる文字、または64文字の16進数を貼り付けてください。新しいパスキーで包んで、この端末に入れます。'),
        input,
        notice(k.notice),
        actionsOf(
          el('button', {
            class: 'button button--primary',
            type: 'button',
            disabled: k.busy,
            text: '取り込む',
            onclick: () => {
              // 読んだあとは、画面にも状態にも残さない（取り込みが始まったら捨てる）
              const started = keys.importSecret(importDraft);
              if (started) {
                importDraft = '';
                input.value = '';
              }
            },
          }),
          cancel(),
        ),
      ],
    };
  }
  if (k.sheet === 'export') return exportBody(k);
  if (k.sheet === 'delete') return deleteBody();
  return {
    title: 'バックアップを保存',
    nodes: [
      text('この鍵は、新しいパスキーで包まれています。バックアップを保存してから「完了」を押してください。保存しないと、取り込みは完了しません。'),
      k.saved ? text('バックアップを保存しました。', 'sheet__text sheet__text--strong') : null,
      notice(k.notice),
      actionsOf(
        el('button', { class: 'button button--primary', type: 'button', text: 'バックアップを保存', onclick: () => keys.saveImportBackup() }),
        el('button', { class: 'button button--quiet', type: 'button', disabled: !k.saved, text: '完了', onclick: () => keys.completeImport() }),
        cancel(),
      ),
    ],
  };
}

// 秘密鍵の書き出し：警告 → Face ID で確かめる → 等幅で表示 → コピーと閉じる（flow.signin）。表示は画面を離れると消える
function exportBody(k) {
  const secret = keys.shownSecret();
  if (k.exportStep === 'shown' && secret) {
    return {
      title: '秘密鍵',
      nodes: [
        text('この文字列が、このアカウントの秘密鍵です。安全な場所に保管してください。画面を離れると、表示は消えます。'),
        el('p', { class: 'keys-secret', text: secret }),
        notice(k.notice),
        actionsOf(
          el('button', { class: 'button button--primary', type: 'button', text: 'コピー', onclick: () => void keys.copySecret() }),
          el('button', { class: 'button button--text', type: 'button', text: '閉じる', onclick: () => keys.closeSheet() }),
        ),
      ],
    };
  }
  return {
    title: '秘密鍵を書き出しますか',
    nodes: [
      text('秘密鍵を知った人は、このアカウントを自分のものとして使えます。人に見せたり、メッセージやメモに貼ったりしないでください。'),
      text('表示する前に、Face IDで確認します。'),
      notice(k.notice),
      actionsOf(
        el('button', {
          class: 'button button--primary',
          type: 'button',
          disabled: k.busy,
          text: k.busy ? 'Face IDで確認しています…' : 'Face IDで確認して表示',
          onclick: () => void keys.revealSecret(),
        }),
        cancel(),
      ),
    ],
  };
}

// この端末からアカウントを消す。パスキーは消えない。取り込んだ鍵は、バックアップがないと戻せないので、先に保存を勧める
function deleteBody() {
  const wrapped = Boolean(passkey.currentKeyInfo()?.wrapped);
  return {
    title: 'この端末から削除しますか',
    nodes: [
      text(
        wrapped
          ? 'この鍵は、取り込んだものです。この端末から消すと、バックアップのファイルがないと戻せません。先にバックアップを保存してください。'
          : 'この端末から、このアカウントの情報を消します。パスキーは消えないので、同じパスキーでまた開けます。',
      ),
      scheduledCount(getState()) > 0 ? text(SCHEDULED_LEAVE_NOTE) : null,
      actionsOf(
        el('button', { class: 'button button--primary', type: 'button', text: 'アカウントを削除', onclick: () => void keys.confirmDelete() }),
        wrapped ? el('button', { class: 'button button--quiet', type: 'button', text: 'バックアップを保存', onclick: () => keys.saveAccountBackup() }) : null,
        cancel(),
      ),
    ],
  };
}

// ---- 初回のサインイン（既存のキー）--------------------------------------------------
// ボタンの順と言葉は、@twig の4つのアプリで共通（flow.signin の「4つのアプリで共通」）。説明文は置かない。

function signinBody(s, choice) {
  const { busy, notice: message } = s.signin;
  const title = '既存のキーではじめる';
  if (choice.kind === 'existing') {
    // バックアップのファイルで入る：ほかのアプリ（連絡先など）で取り込んだいつもの鍵に、この端末でも戻す
    const backupFile = el('input', {
      type: 'file',
      accept: 'application/json,.json',
      class: 'visually-hidden',
      'aria-label': 'バックアップのファイル',
      onchange: (event) => {
        const picked = event.currentTarget.files?.[0];
        if (picked) signin.enterWithBackup(picked);
      },
    });
    return {
      title,
      nodes: [
        notice(message),
        actionsOf(
          el('button', { class: 'button button--primary', type: 'button', disabled: busy, text: 'パスキーでサインイン', onclick: () => signin.signInWithPasskey() }),
          el('label', { class: 'button button--quiet file-button' }, 'バックアップのファイルで入る', backupFile),
          el('button', { class: 'button button--quiet', type: 'button', disabled: busy, text: '秘密鍵を取り込む', onclick: () => signin.importFromWelcome() }),
          cancel(),
        ),
      ],
    };
  }
  if (choice.kind === 'ambiguous') {
    return {
      title,
      nodes: [
        text('アカウントを選ぶ'),
        ...choice.candidates.map((candidate) => item(shortNpub(candidate.pubkey), () => signin.chooseAccount(candidate))),
        notice(message),
        actionsOf(cancel()),
      ],
    };
  }
  if (choice.kind === 'other') return otherBody(choice, message);
  // unknown：この端末にないパスキー。「このパスキーの鍵で始める」は、確認の文を出してから
  if (choice.step === 'confirm') {
    return {
      title,
      nodes: [
        text(signin.TEXT.deriveNote),
        notice(message),
        actionsOf(el('button', { class: 'button button--primary', type: 'button', disabled: busy, text: '始める', onclick: () => signin.openUnknown() }), cancel()),
      ],
    };
  }
  const file = el('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    'aria-label': 'バックアップのファイル',
    onchange: (event) => {
      const picked = event.currentTarget.files?.[0];
      if (picked) signin.restoreFromBackup(picked);
    },
  });
  return {
    title,
    nodes: [
      text(signin.TEXT.noKeyInfo),
      notice(message),
      actionsOf(
        el('label', { class: 'button button--primary file-button' }, 'バックアップのファイルを選ぶ', file),
        el('button', { class: 'button button--quiet', type: 'button', disabled: busy, text: 'このパスキーの鍵で始める', onclick: () => signin.askToOpen() }),
        cancel(),
      ),
    ],
  };
}

// 隠した入り口（flow.signin）：「Nostr Login」（署名アプリの接続先を入れる）と「拡張機能（NIP-07）」
function otherBody({ step, waiting }, message) {
  const title = 'ほかの方法ではじめる';
  if (step !== 'address') {
    return {
      title,
      nodes: [
        notice(message),
        actionsOf(
          el('button', { class: 'button button--primary', type: 'button', text: 'Nostr Login', onclick: () => signin.askAddress() }),
          el('button', { class: 'button button--quiet', type: 'button', disabled: waiting, text: '拡張機能（NIP-07）', onclick: () => signin.useExtension() }),
          cancel(),
        ),
      ],
    };
  }
  return {
    title,
    nodes: [
      el('input', {
        class: 'secret-input secret-input--line',
        type: 'text',
        inputmode: 'url',
        value: signin.addressText(),
        'aria-label': '接続先',
        placeholder: 'bunker://…',
        autocomplete: 'off',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
        enterkeyhint: 'go',
        disabled: waiting,
        oninput: (event) => signin.setAddress(event.target.value),
        onkeydown: (event) => {
          if (event.key === 'Enter' && !event.isComposing) signin.useSignerApp();
        },
      }),
      notice(message),
      actionsOf(el('button', { class: 'button button--primary', type: 'button', disabled: waiting, text: 'サインイン', onclick: () => signin.useSignerApp() }), cancel()),
    ],
  };
}

// ---- 画面から開くシート ---------------------------------------------------------

// ZAP のシート（flow.zap）。金額は空から入れる（プリセットは置かない）。金額の欄の下に説明文は置かない。
// 範囲の外のときだけ、その一文を出す。送るのは「送る」の一つだけ（送るときは Face ID で確かめる）。
// 金額の欄は、入力のたびに組み直さない（フォーカスが外れるため）。範囲の一文と「送る」の状態だけを、その場で直す。
// ウォレットの接続は、鍵とセキュリティの「ウォレット」で行う（このシートには出さない）。
const OUT_OF_RANGE_TEXT = '受け取れる金額の外です。';

// 請求書は長いので、前と後ろだけを出す（コピーは全部をコピーする）
const shortInvoice = (invoice) => `${invoice.slice(0, 28)}…${invoice.slice(-10)}`;

function zapBody(s, sheet) {
  const view = zapViewOf(s);
  const note = s.notes.get(sheet.id);
  const who = note ? nameOf(s, note.pubkey, { fallback: shortNpub(note.pubkey) }) : '';

  const amount = el('input', { class: 'zap-amount', type: 'text', inputmode: 'numeric', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': '金額（₿）' });
  amount.value = view.text;
  // 範囲の外のときだけ出す（説明文は置かない）。出したり隠したりするだけで、組み直さない
  const limit = el('p', { class: 'sheet__notice', 'aria-live': 'polite', text: OUT_OF_RANGE_TEXT });
  limit.hidden = !view.outOfRange;
  const send = el('button', { class: 'button button--primary', type: 'button', disabled: !view.canSend, text: '送る', onclick: () => sendZapNow() });
  amount.addEventListener('input', () => {
    const next = setZapAmount(amount.value);
    if (amount.value !== next.text) amount.value = next.text;
    limit.hidden = !next.outOfRange;
    send.disabled = !next.canSend;
  });

  const invoice = view.invoice
    ? el(
        'div',
        { class: 'zap-invoice' },
        text(shortInvoice(view.invoice), 'sheet__text zap-invoice__text'),
        actionsOf(el('button', { class: 'button button--quiet', type: 'button', text: '請求書をコピー', onclick: () => copyZapInvoice() })),
      )
    : null;

  return {
    title: 'ZAP',
    nodes: [
      who ? text(`宛先：${who}`) : null,
      text('金額（₿）', 'sheet__text sheet__text--strong'),
      amount,
      limit,
      invoice,
      view.status === 'busy' ? text('送っています…') : null,
      notice(view.notice),
      actionsOf(send, el('button', { class: 'button button--text', type: 'button', disabled: view.status === 'busy', text: 'やめる', onclick: dismissCurrent })),
    ].filter(Boolean),
  };
}

// ウォレット（鍵とセキュリティの「ウォレット」から開く）。接続文字列は、貼ってからウォレットに確かめて保存する。
// つながっていれば、この端末から外すだけを出す（ホストの名前は、鍵とセキュリティの行に出す。秘密は出さない）
function walletBody(s) {
  const view = walletViewOf(s);
  const title = 'ウォレット';
  if (view.connected) {
    return {
      title,
      nodes: [
        notice(view.notice),
        actionsOf(el('button', { class: 'button button--quiet', type: 'button', text: 'この端末から接続を外す', onclick: () => disconnectWallet() }), cancel()),
      ],
    };
  }
  const uri = el('textarea', { class: 'secret-input', rows: '3', 'aria-label': 'ウォレットの接続情報', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
  uri.value = zapUriDraftText();
  uri.addEventListener('input', () => setZapUri(uri.value));
  return {
    title,
    nodes: [
      text('ウォレットで出した接続情報を、貼ってください。'),
      uri,
      notice(view.notice),
      actionsOf(el('button', { class: 'button button--primary', type: 'button', disabled: view.connecting, text: '接続する', onclick: () => connectWallet() }), cancel()),
    ],
  };
}

function uiBody(s, sheet) {
  switch (sheet.kind) {
    case 'zap':
      return zapBody(s, sheet);
    case 'wallet':
      return walletBody(s);
    case 'event':
      return eventBody(sheet.ref);
    case 'compose-menu':
      // 新規ポストの長押しから（compose-button.js）
      return { title: '新規ポスト', nodes: [popoverItem('長文記事', 'article', () => openCompose({ article: newArticle() }))] };
    case 'article':
      return articleBody(s, sheet);
    case 'note-menu':
      return noteMenuBody(s, sheet.id);
    case 'react':
      return reactBody(s, sheet.id);
    case 'reactors':
      return reactorsBody(s, sheet.id);
    case 'confirm':
      return {
        title: sheet.title,
        nodes: [
          text(sheet.message),
          actionsOf(
            el('button', {
              class: sheet.tone === 'quiet' ? 'button button--quiet' : 'button button--primary',
              type: 'button',
              text: sheet.label,
              onclick: () => {
                dismissSheet();
                void sheet.run();
              },
            }),
            cancel(),
          ),
        ],
      };
    case 'confirm-list':
      return confirmListBody(sheet);
    case 'draft-choice':
      return draftChoiceBody(sheet.draft);
    case 'scheduled':
      return scheduledBody(s, sheet);
    case 'box-menu':
      return sheet.box === 'drafts' ? draftsMenuBody(s) : boxMenuBody(sheet.box);
    case 'draft-picker':
      return draftPickerBody(s);
    case 'inbox-filter':
      return inboxFilterBody(s);
    case 'inbox-view':
      return inboxViewBody(s);
    case 'categories-help':
      return categoriesHelpBody();
    case 'boxes':
      return boxesBody(s);
    case 'person-menu':
      return personMenuBody(s, sheet.pubkey);
    case 'account':
      return accountBody(s);
    default:
      return { title: '', nodes: [] };
  }
}

// 投稿の中の予定：題、日時、場所、説明（pattern.reader）
function eventBody(ref) {
  const { status, data } = cardState(ref);
  if (!data) {
    const message = status === 'loading' ? '予定を読んでいます…' : '予定を読めませんでした。';
    return { title: '予定', nodes: [text(message), actionsOf(cancel('閉じる'))] };
  }
  // 開いたあとで招待状と分かったときは、招待状のアプリへ
  const link = data.invitation ? el('a', { class: 'button button--primary', ...invitationLink(ref.naddr), text: '招待状を開く' }) : null;
  return {
    title: data.title || '予定',
    nodes: [
      data.when ? text(data.when) : null,
      data.location ? text(data.location) : null,
      data.description ? text(data.description, 'sheet__text sheet__text--lines') : null,
      actionsOf(link, cancel('閉じる')),
    ],
  };
}

// ZAP（₿）：「…」のメニューの「リアクションを選ぶ」の下（オーナーの依頼、2026-12-24）。
// 受け取る人がライトニングアドレスを設定しているときだけ押せる。ないときは薄く、押せない（flow.zap）
function zapItem(s, id) {
  const target = zapTargetOf(s, id);
  const open = () => {
    prepareZap(id);
    openSheet({ kind: 'zap', id });
  };
  return el(
    'button',
    { class: 'sheet__item sheet__item--zap', type: 'button', 'aria-label': target ? 'ZAP' : 'ZAP（受け取れません）', disabled: !target, onclick: open },
    'ZAP',
    icon('bitcoin'),
  );
}

// ご自身の長文記事のメニュー（送信済みの行の長押しから）
function articleBody(s, { address, busy = false, message = '' }) {
  const title = '長文記事';
  const event = s.articles.get(address);
  if (!event) return { title, nodes: [text('記事を読めませんでした。'), actionsOf(cancel('閉じる'))] };
  return {
    title,
    nodes: [
      text(headOf(tagValues(event, 'title')[0]) || '（題のない記事）'),
      item(editDraftOf(s, event) ? '直しかけの続きを書く' : '記事を直す', () => void editArticle(address), { disabled: busy }),
      notice(message),
      actionsOf(cancel()),
    ],
  };
}

function noteMenuBody(s, id) {
  const note = s.notes.get(id);
  if (!note) return { title: '投稿', nodes: [text('投稿を読めませんでした。'), actionsOf(cancel('閉じる'))] };
  const mine = note.pubkey === s.me?.pubkey;
  const items = [
    item('リアクションを選ぶ', () => openSheet({ kind: 'react', id })),
    zapItem(s, id),
    item('引用して投稿', () => {
      dismissSheet();
      openCompose({ quote: note });
    }),
    item('Nostr IDをコピー', () => {
      dismissSheet();
      void copyText(nostrRefOf(id, note.pubkey));
    }),
    item('共有', () => {
      dismissSheet();
      void shareNote(id, note.pubkey);
    }),
  ];
  if (!mine) {
    items.push(
      item(`${nameOf(s, note.pubkey)}さんをブロック`, () => {
        dismissSheet();
        void setBlocked(note.pubkey, true);
      }),
    );
  } else {
    items.push(
      item('この投稿を削除', () =>
        openSheet({
          kind: 'confirm',
          title: 'この投稿を削除しますか',
          message: '削除を依頼します。受け取ったリレーによっては、残ることがあります。',
          label: '削除する',
          run: () => deleteNote(id),
        }),
      ),
    );
  }
  return { title: '投稿', nodes: [...items, actionsOf(cancel())] };
}

// リアクションを選ぶ。ご自身のカスタム絵文字の一覧があれば、ハートと、その絵文字を「よく使う順」に並べる。なければ、標準の8つ。
// 一覧を読めなかったときは、その旨と「読み直す」を出す（保存した内容は、そのまま出す）。「やめる」は見出しの右に留まる（一覧が長くても、下までスクロールしなくてよい）
function reactBody(s, id) {
  const custom = rankCustomEmojis(customEmojisOf(s), s.local.emojiUse);
  const loading = s.sync.status === 'loading';
  const failed = !loading && s.sync.emoji === 'failed';
  const choices = custom.length
    ? [{ content: HEART, emoji: null }, ...custom.map((emoji) => ({ content: `:${emoji.shortcode}:`, emoji }))]
    : EMOJI.map((symbol) => ({ content: symbol, emoji: null }));
  return {
    title: 'リアクション',
    aside: cancel(),
    nodes: [
      notice(pickerNotice({ loading, failed, custom: custom.length > 0 })),
      failed ? actionsOf(el('button', { class: 'button button--quiet', type: 'button', onclick: () => void refresh(), text: '読み直す' })) : null,
      el('div', { class: 'emoji-grid' }, choices.map((choice) => reactButton(id, choice))),
    ],
  };
}

// 一覧の状態の一行（読んでいるとき・読めなかったとき）。読めたときは何も出さない
function pickerNotice({ loading, failed, custom }) {
  if (loading) return 'カスタムリアクションを読んでいます…';
  if (!failed) return '';
  return custom ? 'カスタムリアクションを読めませんでした。保存した内容を出しています。' : 'カスタムリアクションを読めませんでした。標準の絵文字を出しています。';
}

// 選ぶ一つ。カスタム絵文字は画像で出し、名前（:名前:）を aria-label にする
function reactButton(id, { content, emoji }) {
  const choose = () => {
    dismissSheet();
    void react(id, content, emoji);
  };
  if (emoji) {
    return el('button', { class: 'emoji-button', type: 'button', 'aria-label': content, onclick: choose }, glyphNode(content, emoji));
  }
  return el('button', { class: 'emoji-button', type: 'button', 'aria-label': content === HEART ? 'ハート' : content, onclick: choose, text: symbolOf(content) });
}

function reactorsBody(s, id) {
  const v = context(s);
  const people = reactionsTo(s, id).filter((event) => !v.blocks.has(event.pubkey));
  const rows = people.map((event) => {
    const name = nameOf(s, event.pubkey);
    return el(
      'a',
      { class: 'person-row', href: personHref(event.pubkey), onclick: () => dismissSheet() },
      avatar({ picture: pictureOf(s, event.pubkey), name }),
      el('span', { class: 'person-row__name', text: name }),
      el('span', { class: 'person-row__symbol' }, glyphNode(reactionKeyOf(event), customEmojiOf(event))),
    );
  });
  return {
    title: 'リアクション',
    nodes: [...(rows.length ? rows : [text('まだリアクションはありません。')]), actionsOf(cancel('閉じる'))],
  };
}

function confirmListBody(sheet) {
  const kindLabel = sheet.listKind === KIND.follows ? 'フォロー' : 'ブックマーク';
  return {
    title: `${kindLabel}を変える`,
    nodes: [
      text(`${sheet.before}件から${sheet.after}件に減ります。変えてよいですか？`),
      actionsOf(
        el('button', {
          class: 'button button--primary',
          type: 'button',
          text: '変える',
          onclick: () => {
            dismissSheet();
            void changeList({ kind: sheet.listKind, add: sheet.add, remove: sheet.remove, confirmed: true });
          },
        }),
        cancel(),
      ),
    ],
  };
}

// 書きかけの投稿を閉じるときの選択（pattern.compose）
function draftChoiceBody(draft) {
  return {
    title: '下書き',
    nodes: [
      text(draft.article?.edit ? '直しかけの長文記事があります。公開した記事は、まだ前のままです。' : draft.article ? '書きかけの長文記事があります。' : '書きかけの投稿があります。'),
      actionsOf(
        el('button', {
          class: 'button button--primary',
          type: 'button',
          text: '下書きを保存',
          onclick: () => {
            keepDraft({ id: draft.draftId, text: draft.text, replyTo: draft.replyTo, quote: draft.quote, mentions: draft.mentions, photoUrl: draft.photoUrl, article: draft.article }, '下書きに保存しました');
            closeCompose();
            dismissSheet();
          },
        }),
        el('button', {
          class: 'button button--quiet',
          type: 'button',
          text: '下書きを削除',
          onclick: () => {
            if (draft.draftId) discardDraft(draft.draftId);
            closeCompose();
            dismissSheet();
          },
        }),
        cancel('キャンセル'),
      ),
    ],
  };
}

// 予約した投稿（予約の一覧の行から）。時刻の前なら取り消して編集、時刻を過ぎて出ていなければ今すぐ送るか、下書きに戻す
function scheduledBody(s, sheet) {
  const title = '予約した投稿';
  const found = s.local.scheduled.find((value) => value.ticket === sheet.ticket);
  if (!found) return { title, nodes: [text('この予約は、もうありません。'), actionsOf(cancel('閉じる'))] };
  const { busy = false, message = '' } = sheet;
  const at = found.event.created_at;
  const missed = found.state === 'missed';
  const waiting = !missed && at <= Date.now() / 1000;
  const lead = missed ? `${scheduleLabel(at)}に送れませんでした。` : waiting ? '送信中です。リレーに出たかを確かめています。' : `${scheduleLabel(at)}に送ります。`;
  const edit = (label, primary) =>
    el('button', { class: primary ? 'button button--primary' : 'button button--quiet', type: 'button', disabled: busy, text: label, onclick: () => void editScheduled(found.ticket) });
  return {
    title,
    nodes: [
      text(lead, 'sheet__text sheet__text--strong'),
      text(headOf(found.draft.text) || mediaOnlyText(found.draft.photoUrl)),
      found.state === 'unsure' && !waiting ? text('予約できたか、まだ確かめられていません。') : null,
      notice(message),
      actionsOf(
        missed ? el('button', { class: 'button button--primary', type: 'button', disabled: busy, text: '今すぐ送る', onclick: () => void sendScheduledNow(found.ticket) }) : null,
        waiting ? null : edit(missed ? '下書きに戻して編集' : '予約を取り消して編集', !missed),
        cancel('閉じる'),
      ),
    ],
  };
}

// 下書きの「…」：下書きの削除だけを置く（pattern.inbox。オーナーの依頼、2026-12-28）。
// 1件だけなら選ぶところがないので、そのまま確かめる
function draftsMenuBody(s) {
  const drafts = draftsOf(s);
  const items =
    drafts.length === 0
      ? [text('下書きはありません。')]
      : drafts.length === 1
        ? [item('下書きを削除', () => confirmDraftDelete(drafts[0]))]
        : [item('下書きを選んで削除', () => openSheet({ kind: 'draft-picker' })), item('すべての下書きを削除', () => confirmAllDraftsDelete(drafts))];
  return { title: BOXES.drafts.title, nodes: [...items, actionsOf(cancel('閉じる'))] };
}

// 一覧と同じ順（新しい順）
const draftsOf = (s) => boxRows(s, 'drafts').map((row) => row.draft);

// 削除する下書きを選ぶ。押した一件を確かめてから消し、まだ残っていれば、続けて選べるようにここへ戻る
function draftPickerBody(s) {
  const drafts = draftsOf(s);
  const again = () => {
    if (draftsOf(getState()).length > 0) openSheet({ kind: 'draft-picker' });
  };
  const rows = drafts.map((draft) =>
    el(
      'button',
      { class: 'sheet__item sheet__item--draft', type: 'button', onclick: () => confirmDraftDelete(draft, again) },
      el('span', { class: 'sheet__item-text', text: draftHead(draft) }),
      el('time', { class: 'row__time', text: timeLabel(draft.updated) }),
    ),
  );
  return {
    title: '削除する下書きを選ぶ',
    aside: cancel('閉じる'),
    nodes: rows.length ? rows : [text('下書きはありません。')],
  };
}

// 下書きは端末にしかなく、消すと戻せないので、どちらも確かめてから消す
function confirmDraftDelete(draft, then = () => {}) {
  const head = draftHead(draft);
  openSheet({
    kind: 'confirm',
    title: 'この下書きを削除しますか',
    message: `「${head.length > 60 ? `${headOf(head, 60)}…` : head}」を削除します。元には戻せません。`,
    label: '下書きを削除',
    run: () => {
      discardDraft(draft.id);
      then();
    },
  });
}

function confirmAllDraftsDelete(drafts) {
  openSheet({
    kind: 'confirm',
    title: 'すべての下書きを削除しますか',
    message: `${drafts.length}件の下書きを削除します。元には戻せません。`,
    label: 'すべての下書きを削除',
    run: () => discardDrafts(drafts.map((draft) => draft.id)),
  });
}

function boxMenuBody(box) {
  const items = [];
  items.push(
    item('受信ボックスを編集', () => {
      openSheet({ kind: 'boxes' });
    }),
  );
  return { title: BOXES[box]?.title ?? '', nodes: [...items, actionsOf(cancel('閉じる'))] };
}

// 受信のフィルター（下のボタン）：含める、宛先、絞り込み。Apple Mail のフィルタと同じ組（オーナーの指示、2026-12-20）
function inboxFilterBody(s) {
  const narrow = s.ui.narrow ?? {};
  return {
    title: 'フィルター',
    nodes: [
      groupLabel('含める'),
      checkItem('未読', s.ui.unreadOnly, () => setUnreadOnly(!s.ui.unreadOnly)),
      groupLabel('宛先'),
      checkItem('宛先：自分（返信）', narrow.reply, () => setNarrow('reply', !narrow.reply)),
      checkItem('Cc：自分（メンション）', narrow.mention, () => setNarrow('mention', !narrow.mention)),
      switchRow('画像付きのみ', narrow.image, (on) => setNarrow('image', on)),
      switchRow('VIPからのみ', narrow.vip, (on) => setNarrow('vip', on)),
      switchRow('今日の投稿のみ', narrow.today, (on) => setNarrow('today', on)),
      actionsOf(el('button', { class: 'button button--primary', type: 'button', text: '完了', onclick: dismissSheet })),
    ],
  };
}

// 受信の表示オプション（上の「…」）：カテゴリを出すか、連絡先の写真を出すか。ほかに、カテゴリの説明と、すべて既読。箱の編集は置かない（受信ボックスの一覧の「編集」から開く）
function inboxViewBody(s) {
  const view = s.local.view ?? {};
  return {
    title: '表示オプション',
    nodes: [
      popoverCheck('カテゴリを表示', 'list', view.categories !== false, () => setView('categories', view.categories === false)),
      popoverCheck('連絡先の写真を表示', 'person', view.avatars !== false, () => setView('avatars', view.avatars === false)),
      popoverRule(),
      popoverItem('カテゴリについて', 'info', () => openSheet({ kind: 'categories-help' })),
      popoverRule(),
      popoverItem('すべて既読にする', 'check', () => {
        markAllRead(inboxRows(getState()));
        dismissSheet();
      }),
    ],
  };
}

// カテゴリの説明（ガイド pattern.inbox の言い方）
function categoriesHelpBody() {
  return {
    title: 'カテゴリについて',
    nodes: [
      text('フォロー：フォローしている人の投稿を、返信を入れずに出します。'),
      text('あなた宛て：あなたへの返信と、あなたへのメンションを出します。'),
      text('リアクション：あなたの投稿へのリアクションを出します。'),
      text('すべてのイベント：投稿、返信、リアクションのすべてを出します。'),
      actionsOf(cancel('閉じる')),
    ],
  };
}

// ポップオーバーの項目（表示オプション）。✓ は左に置き、選んでいるものだけ見せる（送られた画像どおり）
const popoverCheck = (label, iconName, checked, onClick) =>
  el(
    'button',
    { class: 'popover__item', type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(Boolean(checked)), onclick: onClick },
    el('span', { class: 'popover__check', 'aria-hidden': 'true' }, icon('check', 'check-mark')),
    icon(iconName, 'popover__icon'),
    el('span', { class: 'popover__label', text: label }),
  );
const popoverItem = (label, iconName, onClick) =>
  el(
    'button',
    { class: 'popover__item', type: 'button', onclick: onClick },
    el('span', { class: 'popover__check', 'aria-hidden': 'true' }),
    icon(iconName, 'popover__icon'),
    el('span', { class: 'popover__label', text: label }),
  );
const popoverRule = () => el('hr', { class: 'popover__rule' });

// 選ぶ項目（✓）。選んだものの右に ✓ を出す（ガイド foundation.controls）
const checkItem = (label, checked, onClick) =>
  el(
    'button',
    { class: 'sheet__item sheet__item--check', type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(Boolean(checked)), onclick: onClick },
    el('span', { text: label }),
    icon('check', 'check-mark'),
  );

// 切り替え（スイッチ）。ひとつずつ、オンとオフを切り替える
const switchRow = (label, checked, onChange) =>
  el(
    'label',
    { class: 'switch-row' },
    el('span', { text: label }),
    el('input', { type: 'checkbox', switch: true, role: 'switch', checked: Boolean(checked), onchange: (event) => onChange(event.currentTarget.checked) }),
  );

// 組の見出し（含める、宛先）
const groupLabel = (label) => el('p', { class: 'sheet__group', text: label });

function boxesBody(s) {
  const rows = s.local.boxes.map((box) => {
    const meta = BOXES[box.id];
    return el(
      'div',
      { class: 'box-row', 'data-box': box.id, 'data-group': meta.group },
      icon(meta.icon, 'box-row__icon'),
      el('span', { class: 'box-row__title', text: meta.title }),
      el('input', {
        type: 'checkbox',
        switch: true,
        role: 'switch',
        checked: box.visible,
        disabled: box.id === 'inbox',
        'aria-label': `${meta.title}を表示`,
        onchange: (event) => setBoxVisible(box.id, event.currentTarget.checked),
      }),
      box.id === 'inbox'
        ? el('span', { class: 'box-row__grip box-row__grip--none', 'aria-hidden': 'true' })
        : el(
            'button',
            {
              class: 'box-row__grip',
              type: 'button',
              'aria-label': `${meta.title}を並べ替える`,
              'data-grip': box.id,
              onpointerdown: (event) => startBoxDrag(event, box.id),
              onkeydown: (event) => boxGripKey(event, box.id),
            },
            icon('grip'),
          ),
    );
  });
  return { title: '受信ボックスを編集', nodes: [...rows, text('受信は、いつも一番上にあります。'), actionsOf(el('button', { class: 'button button--primary', type: 'button', text: '完了', onclick: dismissSheet }))] };
}

// 箱の並べ替え。同じ組の行の中で、つまみを上下にドラッグする。ドラッグの途中では並びを変えず、離したところで決める
function boxGroupRows(row) {
  return [...row.parentElement.querySelectorAll('.box-row')].filter((node) => node.dataset.group === row.dataset.group);
}

function startBoxDrag(event, id) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const handle = event.currentTarget;
  const row = handle.closest('.box-row');
  const rows = boxGroupRows(row);
  const others = rows.filter((node) => node !== row);
  const start = rows.indexOf(row);
  const middle = (node) => {
    const rect = node.getBoundingClientRect();
    return (rect.top + rect.bottom) / 2;
  };
  const startMiddle = middle(row);
  const startY = event.clientY;
  let target = start;
  handle.setPointerCapture(event.pointerId);
  row.classList.add('box-row--moving');
  const onMove = (move) => {
    const dy = move.clientY - startY;
    row.style.transform = `translateY(${dy}px)`;
    const here = startMiddle + dy;
    target = others.filter((node) => middle(node) < here).length;
  };
  const onEnd = (end) => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onEnd);
    handle.removeEventListener('pointercancel', onEnd);
    row.classList.remove('box-row--moving');
    row.style.transform = '';
    if (end.type === 'pointerup' && target !== start) placeBox(id, target);
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onEnd);
  handle.addEventListener('pointercancel', onEnd);
}

// 上下キーでも、組の中で一つずつ動かせる。並びを描き直したあとは、同じつまみにフォーカスを戻す
function boxGripKey(event, id) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const row = event.currentTarget.closest('.box-row');
  const rows = boxGroupRows(row);
  const to = rows.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1);
  if (to < 0 || to >= rows.length) return;
  placeBox(id, to);
  requestAnimationFrame(() => document.querySelector(`[data-grip="${id}"]`)?.focus());
}

function personMenuBody(s, pubkey) {
  const v = context(s);
  const vip = v.vip.has(pubkey);
  const blocked = isBlocked(pubkey);
  return {
    title: nameOf(s, pubkey),
    nodes: [
      item(vip ? 'VIPから外す' : 'VIPに入れる', () => {
        dismissSheet();
        toggleVip(pubkey);
      }),
      item(blocked ? 'ブロックを解除' : 'ブロックする', () => {
        dismissSheet();
        void setBlocked(pubkey, !blocked);
      }),
      actionsOf(cancel('閉じる')),
    ],
  };
}

// アカウントの一覧から、鍵とセキュリティの画面へ。取り込み・バックアップ・ログアウトは、鍵の画面に置く
function accountBody(s) {
  const link = (label, href) =>
    el('a', { class: 'sheet__item', href, onclick: () => dismissSheet() }, label, icon('chevron', 'chev'));
  return {
    title: nameOf(s, s.me?.pubkey ?? ''),
    nodes: [
      text(shortNpub(s.me?.pubkey ?? '')),
      link('鍵とセキュリティ', '#/keys'),
      actionsOf(cancel('閉じる')),
    ],
  };
}
