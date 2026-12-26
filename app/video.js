// 動画の添付：送る前に、撮影した場所・日時・機種などの情報を消す。絵と音は描き直さず、そのまま送る。
// MP4 と MOV は、[長さ 4 バイト][種類 4 バイト][中身] の箱（ISO BMFF）の入れ子でできている。
// 絵と音の置き場所（stco・co64）はファイルの先頭からの距離なので、箱は取り除かず、同じ長さの空き（free）に替えて 0 で埋める。
// 消し方のわからない形のときは、情報を残したまま送らずに止める。

// 選べる動画。iPhone は、写真のアプリの動画を、広く再生できる形に換えて渡す
export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/x-m4v';

// 止めた理由。read は読めない・動画でない、private は情報を消せない形
export class VideoError extends Error {
  constructor(code) {
    super(code);
    this.name = 'VideoError';
    this.code = code;
  }
}

// ファイルの種類がわからない端末では、名前の終わりで決める
export function isVideoFile(file) {
  const type = file?.type ?? '';
  return type ? type.startsWith('video/') : /\.(?:mp4|m4v|mov)$/i.test(file?.name ?? '');
}

const TOP_KEEP = new Set(['ftyp', 'styp', 'sidx', 'moov', 'moof', 'mdat', 'mfra']); // ほかの箱は、一番外では要らないので空ける
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf']);
const PRIVATE = new Set(['udta', 'meta', 'uuid', 'free', 'skip']); // 場所・機種・編集の記録など。free と skip は、前の中身が残っていることがある
const DATED = new Set(['mvhd', 'tkhd', 'mdhd']); // 作った日時と直した日時を持つ箱
const TRACKS = new Set(['vide', 'soun']); // 残すのは絵と音だけ。ほかの列（時刻つきの記録や字幕）は、場所の軌跡を持つことがある
const MAX_INDEX = 256 * 1024 * 1024; // 目次（moov）として読み込む大きさの限り
const ZEROS = new Uint8Array(1024 * 1024);

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u32 = (bytes, at) => viewOf(bytes).getUint32(at);
const u64 = (bytes, at) => Number(viewOf(bytes).getBigUint64(at));
const typeAt = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));

// 箱の頭を読む。start は bytes の中の位置、room は箱が入れる残りの長さ
function headAt(bytes, start, room) {
  if (room < 8 || start + 8 > bytes.length) throw new VideoError('read');
  const short = u32(bytes, start);
  const type = typeAt(bytes, start + 4);
  if (short === 1 && start + 16 > bytes.length) throw new VideoError('read');
  const head = short === 1 ? 16 : 8;
  const size = short === 0 ? room : short === 1 ? u64(bytes, start + 8) : short;
  if (size < head || size > room) throw new VideoError('read');
  return { type, head, size };
}

// bytes の from から to までに並ぶ箱
function boxesIn(bytes, from, to) {
  const boxes = [];
  for (let at = from; at < to; ) {
    if (to - at < 8) break; // QuickTime の udta などは、終わりに 4 バイトの 0 を置くことがある
    const box = headAt(bytes, at, to - at);
    boxes.push({ type: box.type, start: at, body: at + box.head, end: at + box.size });
    at += box.size;
  }
  return boxes;
}

const childOf = (bytes, box, ...path) =>
  path.reduce((parent, type) => parent && boxesIn(bytes, parent.body, parent.end).find((child) => child.type === type), box);

function blank(bytes, box) {
  bytes.set([0x66, 0x72, 0x65, 0x65], box.start + 4); // "free"
  bytes.fill(0, box.body, box.end);
}

// 情報の箱を空け、日時を 0 にする。箱の長さは変えない
function clean(bytes, box) {
  for (const child of boxesIn(bytes, box.body, box.end)) {
    if (PRIVATE.has(child.type)) blank(bytes, child);
    else if (DATED.has(child.type)) bytes.fill(0, child.body + 4, child.body + (bytes[child.body] === 1 ? 20 : 12));
    else if (CONTAINERS.has(child.type)) clean(bytes, child);
  }
}

// 列の中身（サンプル）が、ファイルのどこに置かれているか（[始まり, 終わり] の並び）
function sampleRanges(bytes, trak) {
  const table = childOf(bytes, trak, 'mdia', 'minf', 'stbl');
  const find = (type) => table && childOf(bytes, table, type);
  const sizes = find('stsz');
  const runs = find('stsc');
  const offsets = find('stco') ?? find('co64');
  if (!sizes || !runs || !offsets) throw new VideoError('private');
  const wide = offsets.type === 'co64';
  const same = u32(bytes, sizes.body + 4);
  const samples = u32(bytes, sizes.body + 8);
  const runCount = u32(bytes, runs.body + 4);
  const chunks = u32(bytes, offsets.body + 4);
  const ranges = [];
  let sample = 0;
  let run = 0;
  for (let chunk = 0; chunk < chunks && sample < samples; chunk += 1) {
    // stsc の1行：この番号（1 から）のかたまりから先は、ひとかたまりに何サンプルか
    while (run + 1 < runCount && u32(bytes, runs.body + 8 + (run + 1) * 12) <= chunk + 1) run += 1;
    const count = Math.min(u32(bytes, runs.body + 8 + run * 12 + 4), samples - sample);
    let length = same * count;
    if (!same) for (let i = 0; i < count; i += 1) length += u32(bytes, sizes.body + 12 + (sample + i) * 4);
    sample += count;
    const start = wide ? u64(bytes, offsets.body + 8 + chunk * 8) : u32(bytes, offsets.body + 8 + chunk * 4);
    if (length > 0) ranges.push([start, start + length]);
  }
  if (sample < samples) throw new VideoError('private'); // 置き場所のわからない中身が残る
  return ranges;
}

// 目次（moov）を直す。戻り値は、外した列の中身の場所
function cleanIndex(bytes) {
  const [moov] = boxesIn(bytes, 0, bytes.length);
  const children = boxesIn(bytes, moov.body, moov.end);
  if (children.some(({ type }) => type === 'cmov')) throw new VideoError('private'); // 目次が圧縮されていて、中を確かめられない
  const kindOf = (trak) => {
    const handler = childOf(bytes, trak, 'mdia', 'hdlr');
    return handler ? typeAt(bytes, handler.body + 8) : '';
  };
  const tracks = children.filter(({ type }) => type === 'trak').map((box) => ({ box, kind: kindOf(box) }));
  if (!tracks.some(({ kind }) => kind === 'vide')) throw new VideoError('read');
  const extra = tracks.filter(({ kind }) => !TRACKS.has(kind)).map(({ box }) => box);
  // 小分けの動画（moof）は、外す列の中身の場所を目次から引けない
  if (extra.length && children.some(({ type }) => type === 'mvex')) throw new VideoError('private');
  const gone = new Set();
  const ranges = [];
  for (const trak of extra) {
    const head = childOf(bytes, trak, 'tkhd');
    if (head) gone.add(u32(bytes, head.body + (bytes[head.body] === 1 ? 20 : 12)));
    ranges.push(...sampleRanges(bytes, trak));
    blank(bytes, trak);
  }
  // 残した列から、外した列への参照も空ける
  for (const { box, kind } of tracks) {
    const refs = TRACKS.has(kind) && gone.size ? childOf(bytes, box, 'tref') : null;
    if (!refs) continue;
    for (const ref of boxesIn(bytes, refs.body, refs.end)) {
      for (let at = ref.body; at + 4 <= ref.end; at += 4) {
        if (!gone.has(u32(bytes, at))) continue;
        blank(bytes, ref);
        break;
      }
    }
  }
  clean(bytes, moov);
  return ranges;
}

const zeroParts = (length) => {
  const parts = [];
  for (let left = length; left > 0; left -= ZEROS.length) parts.push(left >= ZEROS.length ? ZEROS : ZEROS.subarray(0, left));
  return parts;
};

// 情報を消した動画と、その種類（video/mp4 か video/quicktime）。動画の本体は読み込まず、元のファイルの切れ端をつなぐ
export async function stripVideo(file) {
  try {
    return await strip(file);
  } catch (error) {
    throw error instanceof VideoError ? error : new VideoError('read');
  }
}

async function strip(file) {
  const read = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const patches = []; // { start, end, parts }：元のファイルの start から end を parts に替える
  let hidden = [];
  let type = 'video/quicktime'; // ftyp のない古い MOV もある
  let found = false;
  for (let at = 0; at < file.size; ) {
    const box = headAt(await read(at, at + 16), 0, file.size - at);
    const end = at + box.size;
    if (box.type === 'ftyp') {
      type = typeAt(await read(at + box.head, at + box.head + 4), 0) === 'qt  ' ? 'video/quicktime' : 'video/mp4';
    } else if (box.type === 'moov' || box.type === 'moof') {
      if (box.size > MAX_INDEX) throw new VideoError('read');
      const bytes = await read(at, end);
      if (box.type === 'moov') {
        if (found) throw new VideoError('read');
        found = true;
        hidden = cleanIndex(bytes);
      } else {
        clean(bytes, boxesIn(bytes, 0, bytes.length)[0]);
      }
      patches.push({ start: at, end, parts: [bytes] });
    } else if (!TOP_KEEP.has(box.type)) {
      const head = await read(at, at + box.head);
      head.set([0x66, 0x72, 0x65, 0x65], 4); // "free"
      patches.push({ start: at, end, parts: [head, ...zeroParts(box.size - box.head)] });
    }
    at = end;
  }
  if (!found) throw new VideoError('read');

  for (const [start, end] of hidden) {
    if (end > file.size) throw new VideoError('private');
    patches.push({ start, end, parts: zeroParts(end - start) });
  }
  patches.sort((a, b) => a.start - b.start);
  const parts = [];
  let at = 0;
  for (const patch of patches) {
    if (patch.start < at) throw new VideoError('private'); // 重なっていて、消した所を確かめられない
    if (patch.start > at) parts.push(file.slice(at, patch.start));
    parts.push(...patch.parts);
    at = patch.end;
  }
  if (at < file.size) parts.push(file.slice(at));
  return { blob: new Blob(parts, { type }), type };
}
