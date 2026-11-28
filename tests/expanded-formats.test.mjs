import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { FORMATS, ACCEPT, acceptForCategory, formatFromName, targetsFor } from '../shared/formats.js';
import { mediaEngine } from '../server/media-engine.mjs';
import { createClient, ROOT } from './helpers.mjs';

const execute = promisify(execFile);
const report = [];
let client, fixtures, image, wav, video, pdf;
const audioFixtures = new Map(), videoFixtures = new Map(), imageFixtures = new Map();

before(async () => {
  assert.ok(mediaEngine.ready);
  client = await createClient(3316);
  const credentials = client.credentials, directory = client.directory;
  await client.stop();
  await execute(process.execPath, ['scripts/manage-admin.mjs', credentials.username], { cwd: ROOT, env: { ...process.env, PORT: '3316', HANTRANS_DATA_DIR: directory } });
  client = await createClient(3316, { directory, authenticate: false });
  assert.equal((await client.json('/api/auth/login', credentials)).status, 200);
  fixtures = path.join(directory, 'format-fixtures'); await mkdir(fixtures);
  image = path.join(fixtures, 'transparent.png');
  await sharp({ create: { width: 160, height: 96, channels: 4, background: '#00bcda80' } }).png().toFile(image);
  wav = path.join(fixtures, 'tone.wav');
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-ar', '22050', wav]);
  video = path.join(fixtures, 'clip.mp4');
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10:duration=0.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  const document = await PDFDocument.create(), font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage([240, 160]).drawText('First page text', { font, x: 20, y: 80, size: 16 });
  document.addPage([240, 160]).drawText('Second page text', { font, x: 20, y: 80, size: 16 });
  pdf = path.join(fixtures, 'two-pages.pdf'); await writeFile(pdf, await document.save());
});
after(async () => {
  try {
    await mkdir(path.join(ROOT, '.runtime/verification'), { recursive: true });
    await writeFile(path.join(ROOT, '.runtime/verification/expanded-formats-report.json'), JSON.stringify({ testedAt: new Date().toISOString(), conversions: report.length, cases: report }, null, 2));
  } finally { await client?.stop(); }
});

async function convert(file, target, options = {}) {
  const started = await client.upload(file, path.basename(file), target, options);
  assert.equal(started.status, 202, await started.clone().text());
  const job = await client.wait((await started.json()).id);
  assert.equal(job.status, 'done', `${path.basename(file)} -> ${target}: ${job.error}`);
  const downloaded = await client.request(`/api/jobs/${job.id}/download`);
  assert.equal(downloaded.status, 200);
  const bytes = Buffer.from(await downloaded.arrayBuffer());
  assert.equal(bytes.length, job.resultSize); assert.ok(bytes.length > 0);
  const output = path.join(fixtures, `${job.id}-${job.resultName}`); await writeFile(output, bytes);
  const files = await readdir(path.join(client.directory, 'jobs', job.id));
  assert.deepEqual(files, [job.resultName], 'Decoded intermediates must not remain after success');
  report.push({ source: path.extname(file).slice(1), target, resultSize: bytes.length, status: 'passed' });
  return { file: output, bytes, job };
}
async function probe(file) {
  const { stdout } = await execute(mediaEngine.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  return JSON.parse(stdout);
}
async function playable(file) {
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'], { timeout: 15000 });
}
async function purged(job) {
  const row = JSON.parse(await readFile(path.join(client.directory, 'jobs.json'), 'utf8')).find(item => item.id === job.id);
  await assert.rejects(access(path.join(client.directory, 'uploads', row.inputFileName)));
  await assert.rejects(access(path.join(client.directory, 'jobs', job.id)));
}

test('accepts common extension aliases in the matching picker and restricts text output to documents', () => {
  for (const [extension, format, category] of [['aif', 'aiff', 'audio'], ['aifc', 'aiff', 'audio'], ['oga', 'ogg', 'audio'], ['wave', 'wav', 'audio'], ['jfif', 'jpg', 'image']]) {
    assert.equal(formatFromName(`example.${extension.toUpperCase()}`).id, format);
    assert.ok(acceptForCategory(category).split(',').includes(`.${extension}`));
    assert.ok(!acceptForCategory('video').split(',').includes(`.${extension}`));
  }
  assert.equal(acceptForCategory('all'), ACCEPT);
  assert.equal(formatFromName('input.txt').id, 'txt');
  assert.ok(targetsFor('pdf').some(format => format.id === 'txt'));
  for (const source of FORMATS.filter(format => !['pdf', 'md', 'txt'].includes(format.id))) assert.ok(!targetsFor(source).some(format => format.id === 'txt'));
});

test('writes real WebP, AVIF, GIF, BMP and ICO files, reads them back, and provides administrator previews', async () => {
  for (const target of ['webp', 'avif', 'gif', 'bmp', 'ico']) {
    const result = await convert(image, target); imageFixtures.set(target, result.file);
    if (target === 'bmp') assert.equal(result.bytes.toString('ascii', 0, 2), 'BM');
    else if (target === 'ico') assert.deepEqual([...result.bytes.subarray(0, 6)], [0, 0, 1, 0, 1, 0]);
    else {
      const meta = await sharp(result.bytes).metadata();
      assert.equal(meta.format, target === 'avif' ? 'heif' : target);
      assert.equal(meta.width, 160); assert.equal(meta.height, 96);
    }
    const back = await convert(result.file, 'png');
    const meta = await sharp(back.bytes).metadata();
    assert.equal(meta.width, target === 'ico' ? 256 : 160); assert.equal(meta.height, target === 'ico' ? 256 : 96);
    const details = await (await client.request(`/api/admin/files/${back.job.id}`)).json();
    assert.equal(details.assets[0].preview, 'image');
    const preview = await client.request(`${details.assets[0].previewUrl}&page=1`);
    assert.equal(preview.status, 200, await preview.clone().text());
    assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format, 'png');
    if (target === 'bmp') {
      const { data } = await sharp(back.bytes).raw().toBuffer({ resolveWithObject: true });
      assert.ok(data[0] > 100 && data[0] < 160, 'Transparent BMP pixels must be composited onto white');
    }
    if (target === 'ico') assert.equal(meta.hasAlpha, true);
  }
  await convert(imageFixtures.get('webp'), 'avif');
  await convert(imageFixtures.get('avif'), 'ico');
  await convert(imageFixtures.get('bmp'), 'pdf');
});

test('converts PDF pages to every new image type and keeps the first-page option', async () => {
  for (const target of ['webp', 'avif', 'gif', 'bmp', 'ico']) {
    const result = await convert(pdf, target, { pdfPages: 'first', pdfDpi: '72' });
    assert.equal(path.extname(result.file), `.${target}`);
    await convert(result.file, 'png');
  }
});

test('round-trips new audio formats with real codecs at every advertised bitrate', async () => {
  const codecs = { ogg: 'vorbis', opus: 'opus', aiff: 'pcm_s16be', wma: 'wmav2' };
  for (const target of Object.keys(codecs)) {
    const bitrates = target === 'aiff' ? ['192'] : ['128', '192', '256', '320'];
    for (const audioBitrate of bitrates) {
      const result = await convert(wav, target, { audioBitrate });
      const info = await probe(result.file);
      assert.equal(info.streams.find(stream => stream.codec_type === 'audio').codec_name, codecs[target]);
      await playable(result.file); audioFixtures.set(target, result.file);
    }
    const decoded = await convert(audioFixtures.get(target), 'wav'); await playable(decoded.file);
    const details = await (await client.request(`/api/admin/files/${decoded.job.id}`)).json();
    assert.equal(details.assets[0].preview, 'audio');
    const content = await client.request(details.assets[0].contentUrl);
    assert.equal(content.status, 200); assert.match(content.headers.get('Content-Type'), /^audio\//); await content.arrayBuffer();
  }
  await convert(audioFixtures.get('opus'), 'ogg');
  await convert(audioFixtures.get('wma'), 'aiff');
  await convert(audioFixtures.get('aiff'), 'flac');
});

test('round-trips new video containers with compatible codecs, extracts audio and supports silent videos', async () => {
  const codecs = { mkv: ['h264', 'aac'], webm: ['vp9', 'opus'], avi: ['mpeg4', 'mp3'], m4v: ['h264', 'aac'] };
  for (const [target, [videoCodec, audioCodec]] of Object.entries(codecs)) {
    const result = await convert(video, target); videoFixtures.set(target, result.file);
    const info = await probe(result.file);
    assert.equal(info.streams.find(stream => stream.codec_type === 'video').codec_name, videoCodec);
    assert.equal(info.streams.find(stream => stream.codec_type === 'audio').codec_name, audioCodec);
    assert.match(info.format.format_name, target === 'm4v' ? /mp4/ : target === 'mkv' ? /matroska/ : new RegExp(target));
    await playable(result.file);
    const back = await convert(result.file, 'mp4'); await playable(back.file);
    const audio = await convert(result.file, 'opus'); await playable(audio.file);
    const details = await (await client.request(`/api/admin/files/${back.job.id}`)).json();
    assert.equal(details.assets[0].preview, 'video');
  }
  await convert(videoFixtures.get('avi'), 'webm');
  await convert(videoFixtures.get('webm'), 'mkv');
  await convert(videoFixtures.get('m4v'), 'avi');
  const silent = path.join(fixtures, 'silent.mp4');
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x96:d=0.2', '-c:v', 'libx264', silent]);
  for (const target of ['webm', 'avi']) {
    const result = await convert(silent, target); const info = await probe(result.file);
    assert.ok(!info.streams.some(stream => stream.codec_type === 'audio'));
  }
});

test('extracts one UTF-8 TXT from multiple PDF pages, respects page selection and preserves Chinese text', async () => {
  const all = await convert(pdf, 'txt');
  assert.match(all.bytes.toString('utf8'), /First page text[\s\S]*Second page text/);
  const first = await convert(pdf, 'txt', { pdfPages: 'first' });
  assert.match(first.bytes.toString('utf8'), /First page text/); assert.doesNotMatch(first.bytes.toString('utf8'), /Second page/);
  const rich = await convert(path.join(ROOT, 'tests/fixtures/pdf-word/rich.pdf'), 'txt');
  assert.match(rich.bytes.toString('utf8'), /中文转换示例/); assert.match(rich.bytes.toString('utf8'), /第二页中文段落/);
  assert.equal((await client.upload(image, 'image.png', 'txt')).status, 400);
});

test('rejects scanned and password-protected PDF text extraction and immediately removes their files', async () => {
  for (const name of ['scanned.pdf', 'protected.pdf']) {
    const started = await client.upload(path.join(ROOT, 'tests/fixtures/pdf-word', name), name, 'txt');
    assert.equal(started.status, 202);
    const job = await client.wait((await started.json()).id);
    assert.equal(job.status, 'error'); assert.match(job.error, name === 'scanned.pdf' ? /OCR|可提取/ : /密码/);
    await purged(job);
  }
});

test('new upload extensions reject renamed external-reference playlists and SVG payloads, then purge all files', async () => {
  const playlist = Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${video}\n#EXT-X-ENDLIST\n`);
  for (const extension of ['ogg', 'opus', 'aiff', 'wma', 'mkv', 'webm', 'avi', 'm4v', 'webp', 'avif', 'gif', 'bmp', 'ico']) {
    const target = ['ogg', 'opus', 'aiff', 'wma', 'mkv', 'webm', 'avi', 'm4v'].includes(extension) ? 'mp3' : 'png';
    const started = await client.upload(playlist, `disguised.${extension}`, target); assert.equal(started.status, 202);
    const job = await client.wait((await started.json()).id); assert.equal(job.status, 'error', extension); await purged(job);
  }
  for (const extension of ['webp', 'avif', 'gif']) {
    const started = await client.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>'), `disguised.${extension}`, 'png');
    assert.equal(started.status, 202);
    const job = await client.wait((await started.json()).id); assert.equal(job.status, 'error'); await purged(job);
  }
});
