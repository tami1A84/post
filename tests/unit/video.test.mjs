// 動画の情報を消す部分。MP4 の箱を、ここで小さく組み立てて確かめる（絵としては再生できない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isVideoFile, stripVideo } from '../../app/video.js';

const PLACE = '+35.6812+139.7671/';
const u32 = (...values) => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => out.writeUInt32BE(value, index * 4));
  return out;
};
const box = (type, ...parts) => {
  const body = Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : part)));
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

// 1つの列。samples は中身の長さ、chunks は [場所, サンプルの数] の並び
function track(id, kind, { samples, chunks, extra = [] }) {
  const runs = chunks.map(([, count], index) => u32(index + 1, count, 1));
  return box(
    'trak',
    box('tkhd', u32(0, 111, 222, id, 0)),
    ...extra,
    box(
      'mdia',
      box('mdhd', u32(0, 111, 222, 600, 600)),
      box('hdlr', u32(0, 0), kind, u32(0, 0, 0)),
      box(
        'minf',
        box(
          'stbl',
          box('stsz', u32(0, 0, samples.length, ...samples)),
          box('stsc', u32(0, runs.length), ...runs),
          box('stco', u32(0, chunks.length, ...chunks.map(([at]) => at))),
        ),
      ),
    ),
  );
}

const FTYP = box('ftyp', 'qt  ', u32(0), 'qt  ');
const MDAT = FTYP.length + 8; // 絵と音の本体の始まり
const BODY = ['VIDEO-1', 'GPS-A', 'GPS-BB', 'VIDEO-22', 'GPS-CCC'].join('');
const video = (extra) => track(1, 'vide', { samples: [7, 8], chunks: [[MDAT, 1], [MDAT + 18, 1]], extra });
const places = () => track(2, 'meta', { samples: [5, 6, 7], chunks: [[MDAT + 7, 2], [MDAT + 26, 1]] });
const movie = (...moov) => Buffer.concat([FTYP, box('mdat', BODY), box('moov', box('mvhd', u32(0, 111, 222, 600, 600)), ...moov)]);
const fileOf = (bytes, name = 'IMG_0001.MOV', type = 'video/quicktime') => new File([bytes], name, { type });
const strip = async (bytes) => {
  const { blob, type } = await stripVideo(fileOf(bytes));
  return { out: Buffer.from(await blob.arrayBuffer()), type };
};

test('撮影場所と機種の情報は消え、ファイルの長さと絵の中身は変わらない', async () => {
  const source = Buffer.concat([
    movie(video([box('udta', box('\u00a9xyz', PLACE))]), box('udta', box('\u00a9xyz', PLACE)), box('meta', `com.apple.quicktime.make Apple ${PLACE}`)),
    box('uuid', PLACE),
  ]);
  assert.ok(source.includes(PLACE));
  const { out, type } = await strip(source);
  assert.equal(type, 'video/quicktime');
  assert.equal(out.length, source.length);
  assert.equal(out.includes(PLACE), false);
  assert.equal(out.includes('Apple'), false);
  assert.ok(out.includes(BODY), '絵と音の本体はそのまま');
});

test('撮影した日時は 0 になる（列の番号や長さは残る）', async () => {
  const source = movie(video());
  const { out } = await strip(source);
  for (const name of ['mvhd', 'tkhd', 'mdhd']) {
    const at = out.indexOf(name) + 8;
    assert.deepEqual([out.readUInt32BE(at), out.readUInt32BE(at + 4)], [0, 0], name);
    assert.equal(out.readUInt32BE(at + 8), source.readUInt32BE(at + 8), name);
  }
});

test('時刻つきの記録の列（場所の軌跡など）は、列も中身も消え、絵の中身とそこへの参照だけが整う', async () => {
  const refs = box('tref', box('cdsc', u32(2)), box('hint', u32(1)));
  const { out } = await strip(movie(video([refs]), places()));
  assert.equal(out.includes('GPS'), false);
  assert.ok(out.includes('VIDEO-1') && out.includes('VIDEO-22'));
  assert.equal(out.indexOf('VIDEO-22'), MDAT + 18, '絵の場所は動かない');
  assert.equal(out.toString('latin1').split('trak').length - 1, 1);
  assert.equal(out.includes('cdsc'), false);
  assert.ok(out.includes('hint'));
});

test('情報を消せない形は、送らずに止める（圧縮された目次、小分けの動画に入った記録の列）', async () => {
  await assert.rejects(strip(movie(video(), box('cmov', 'x'))), { code: 'private' });
  await assert.rejects(strip(movie(video(), places(), box('mvex', 'x'))), { code: 'private' });
  const outside = track(2, 'meta', { samples: [5], chunks: [[1_000_000, 1]] });
  await assert.rejects(strip(movie(video(), outside)), { code: 'private' });
});

test('動画でないもの、途中で切れたもの、絵のないものは read にする', async () => {
  await assert.rejects(strip(Buffer.from('ただのメモ')), { code: 'read' });
  await assert.rejects(strip(movie(video()).subarray(0, -20)), { code: 'read' });
  await assert.rejects(strip(movie(track(1, 'soun', { samples: [7], chunks: [[MDAT, 1]] }))), { code: 'read' });
  await assert.rejects(strip(Buffer.concat([FTYP, box('mdat', BODY)])), { code: 'read' });
});

test('動画かどうかは種類で見る。種類がわからないときは、名前の終わりで見る', () => {
  assert.equal(isVideoFile({ type: 'video/mp4', name: 'a' }), true);
  assert.equal(isVideoFile({ type: 'image/jpeg', name: 'a.mov' }), false);
  assert.equal(isVideoFile({ type: '', name: 'IMG_1.MOV' }), true);
  assert.equal(isVideoFile({ type: '', name: 'memo.txt' }), false);
});
