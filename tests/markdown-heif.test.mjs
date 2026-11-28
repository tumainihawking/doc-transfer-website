import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createClient, ROOT } from './helpers.mjs';
import { mediaEngine } from '../server/media-engine.mjs';
import { acceptForCategory, formatFromName, targetsFor, defaultTarget, maxInputSize } from '../shared/formats.js';

const execute = promisify(execFile), report = [];
const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const markdown = '# HanTrans 中文标题\n\n这是 **加粗内容** 和 *斜体*，支持 `行内代码`。\n\n## 功能\n\n- 第一项\n- 第二项\n\n> 引用内容\n\n| 格式 | 用途 |\n| --- | --- |\n| PDF | 分享 |\n| Word | 编辑 |\n\n```python\nprint("你好，HanTrans")\n```\n';
let client, directory, image, wav, video, sourceMd, sourceTxt, pdf;
before(async () => {
  client = await createClient(3317);
  const credentials = client.credentials, data = client.directory; await client.stop();
  await execute(process.execPath, ['scripts/manage-admin.mjs', credentials.username], { cwd: ROOT, env: { ...process.env, PORT: '3317', HANTRANS_DATA_DIR: data } });
  client = await createClient(3317, { directory: data, authenticate: false });
  assert.equal((await client.json('/api/auth/login', credentials)).status, 200);
  directory = path.join(data, 'more-format-fixtures'); await mkdir(directory);
  image = path.join(directory, 'alpha.png');
  await sharp({ create: { width: 160, height: 96, channels: 4, background: '#00bcda80' } }).png().toFile(image);
  wav = path.join(directory, 'tone.wav'); video = path.join(directory, 'clip.mp4');
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-ar', '44100', wav]);
  await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10:duration=0.4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4', '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-shortest', video]);
  sourceMd = path.join(directory, 'source.markdown'); await writeFile(sourceMd, markdown);
  sourceTxt = path.join(directory, 'source.txt'); await writeFile(sourceTxt, '你好，HanTrans。\n保留中文段落。\n\n# 这只是纯文本，不是标题。');
  const document = await PDFDocument.create(), font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage([240, 160]).drawText('First page *literal*', { x: 20, y: 80, font, size: 14 });
  document.addPage([240, 160]).drawText('Second page', { x: 20, y: 80, font, size: 14 });
  pdf = path.join(directory, 'source.pdf'); await writeFile(pdf, await document.save());
});
after(async () => {
  try {
    await mkdir(path.join(ROOT, '.runtime/verification'), { recursive: true });
    await writeFile(path.join(ROOT, '.runtime/verification/markdown-heif-report.json'), JSON.stringify({ testedAt: new Date().toISOString(), conversions: report.length, cases: report }, null, 2));
  } finally { await client?.stop(); }
});
async function convert(file, target, options = {}) {
  const started = await client.upload(file, path.basename(file), target, options); assert.equal(started.status, 202, await started.clone().text());
  const job = await client.wait((await started.json()).id); assert.equal(job.status, 'done', `${path.basename(file)} -> ${target}: ${job.error}`);
  const response = await client.request(`/api/jobs/${job.id}/download`); assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer()), output = path.join(directory, `${job.id}-${job.resultName}`);
  await writeFile(output, bytes);
  assert.deepEqual(await readdir(path.join(client.directory, 'jobs', job.id)), [job.resultName]);
  report.push({ source: path.extname(file).slice(1), target, size: bytes.length, status: 'passed' });
  return { file: output, bytes, job };
}
async function inspect(file) {
  const { stdout } = await execute(mediaEngine.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]); return JSON.parse(stdout);
}
async function pdfText(file) {
  const { stdout } = await execute(python, ['-c', 'import pymupdf,sys,json; d=pymupdf.open(sys.argv[1]); print(json.dumps({"pages":len(d),"text":"".join(p.get_text() for p in d)},ensure_ascii=False))', file]); return JSON.parse(stdout);
}
async function purged(job) {
  const row = JSON.parse(await readFile(path.join(client.directory, 'jobs.json'), 'utf8')).find(item => item.id === job.id);
  await assert.rejects(access(path.join(client.directory, 'uploads', row.inputFileName)));
  await assert.rejects(access(path.join(client.directory, 'jobs', job.id)));
}

test('routes Markdown and text only to document targets and handles new extension aliases', () => {
  for (const [extension, expected] of [['markdown', 'md'], ['mdown', 'md'], ['mpeg', 'mpg'], ['m2ts', 'ts'], ['mts', 'ts']]) assert.equal(formatFromName(`file.${extension.toUpperCase()}`).id, expected);
  for (const source of ['md', 'txt']) {
    assert.deepEqual(targetsFor(source).map(format => format.id).sort(), ['docx', 'md', 'pdf', 'txt']);
    assert.equal(defaultTarget(formatFromName(`source.${source}`)), 'pdf');
    assert.equal(maxInputSize(source), 5 * 1024 ** 2);
  }
  assert.ok(acceptForCategory('document').includes('.markdown')); assert.ok(!acceptForCategory('image').includes('.md,'));
  for (const source of ['png', 'mp3', 'mp4']) assert.ok(!targetsFor(source).some(format => ['md', 'txt', 'docx'].includes(format.id)));
});

test('encodes real HEIC and HEIF, preserves alpha, reads the primary image and previews it for administrators', async () => {
  for (const target of ['heic', 'heif']) {
    const encoded = await convert(image, target);
    assert.equal(encoded.bytes.toString('ascii', 4, 8), 'ftyp');
    const decoded = await convert(encoded.file, 'png');
    const metadata = await sharp(decoded.bytes).metadata();
    assert.equal(metadata.width, 160); assert.equal(metadata.height, 96); assert.equal(metadata.hasAlpha, true);
    const { data } = await sharp(decoded.bytes).raw().toBuffer({ resolveWithObject: true }); assert.ok(Math.abs(data[3] - 128) <= 2);
    const details = await (await client.request(`/api/admin/files/${decoded.job.id}`)).json(); assert.equal(details.assets[0].preview, 'image');
    const preview = await client.request(details.assets[0].previewUrl); assert.equal(preview.status, 200);
    assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width, 160);
    await convert(encoded.file, target === 'heic' ? 'heif' : 'pdf');
  }
});

test('decodes tiled HEIF photos as a whole and honors container rotation without a second EXIF rotation', async () => {
  const grid = path.join(directory, 'grid.heic'), rotated = path.join(directory, 'rotated.heic');
  // Low-level encoding leaves the pixels unrotated and writes a real container transform.
  await execute(python, ['-c', 'from PIL import Image,ImageDraw; import pillow_heif,sys; pillow_heif.register_heif_opener(); im=Image.new("RGB",(640,480)); d=ImageDraw.Draw(im); d.rectangle((0,0,319,479),fill="red"); d.rectangle((320,0,639,479),fill="blue"); p={"preset":"fast","x265:pools":"1"}; im.save(sys.argv[1],format="HEIF",tile_size=256,enc_params=p); e=Image.Exif();e[274]=6;pillow_heif.from_bytes("RGB",im.size,im.tobytes()).save(sys.argv[2],exif=e.tobytes(),enc_params=p)', grid, rotated]);
  const whole = await convert(grid, 'png'); const metadata = await sharp(whole.bytes).metadata(); assert.equal(metadata.width, 640); assert.equal(metadata.height, 480);
  const left = await sharp(whole.bytes).extract({ left: 40, top: 40, width: 1, height: 1 }).raw().toBuffer();
  const right = await sharp(whole.bytes).extract({ left: 600, top: 40, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(left[0] > 200 && left[2] < 40); assert.ok(right[2] > 200 && right[0] < 40);
  const oriented = await convert(rotated, 'png'); const bounds = await sharp(oriented.bytes).metadata(); assert.equal(bounds.width, 480); assert.equal(bounds.height, 640);
});

test('round-trips M4B, CAF, AC3 and WavPack with correct codecs and lossless PCM where promised', async () => {
  const codecs = { m4b: 'aac', caf: 'alac', ac3: 'ac3', wv: 'wavpack' };
  const pcm = async file => (await execute(mediaEngine.ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 's16le', 'pipe:1'], { encoding: 'buffer' })).stdout;
  for (const [target, codec] of Object.entries(codecs)) {
    const encoded = await convert(wav, target); const info = await inspect(encoded.file); assert.equal(info.streams[0].codec_name, codec);
    const decoded = await convert(encoded.file, 'wav');
    if (['caf', 'wv'].includes(target)) assert.deepEqual(await pcm(decoded.file), await pcm(wav));
    if (target === 'ac3') for (const audioBitrate of ['128', '256', '320']) await convert(wav, target, { audioBitrate });
  }
});

test('writes valid WMV, FLV, MPEG, TS and 3GP video containers, then extracts audio and converts back', async () => {
  const codecs = { wmv: 'wmv2', flv: 'h264', mpg: 'mpeg2video', ts: 'h264', '3gp': 'h264' };
  for (const [target, codec] of Object.entries(codecs)) {
    const encoded = await convert(video, target); const info = await inspect(encoded.file);
    assert.equal(info.streams.find(stream => stream.codec_type === 'video').codec_name, codec);
    if (target === 'mpg') assert.equal(info.streams.find(stream => stream.codec_type === 'video').r_frame_rate, '25/1');
    const back = await convert(encoded.file, 'mp4'); await execute(mediaEngine.ffmpeg, ['-v', 'error', '-i', back.file, '-f', 'null', '-']);
    await convert(encoded.file, 'm4b');
  }
});

test('renders Chinese Markdown to PDF, native Word headings and tables, and plain text', async () => {
  const rendered = await convert(sourceMd, 'pdf'); const pdf = await pdfText(rendered.file);
  assert.match(pdf.text, /HanTrans 中文标题/); assert.match(pdf.text, /引用内容/); assert.match(pdf.text, /你好，HanTrans/); assert.equal(pdf.pages, 1);
  const word = await convert(sourceMd, 'docx');
  const { stdout } = await execute(python, ['-c', 'from docx import Document;import sys,json;d=Document(sys.argv[1]); print(json.dumps({"headings":[p.text for p in d.paragraphs if p.style.name.startswith("Heading")],"tables":[[[c.text for c in r.cells] for r in t.rows] for t in d.tables],"bold":any(r.bold for p in d.paragraphs for r in p.runs)},ensure_ascii=False))', word.file]);
  const document = JSON.parse(stdout); assert.ok(document.headings.includes('HanTrans 中文标题')); assert.equal(document.tables[0][1][0], 'PDF'); assert.equal(document.bold, true);
  const plain = await convert(sourceMd, 'txt'); assert.match(plain.bytes.toString(), /HanTrans 中文标题/); assert.doesNotMatch(plain.bytes.toString(), /\*\*|```/);
});

test('converts TXT into PDF, Word and escaped Markdown, supports UTF-16 and GB18030, and exports PDF text as Markdown', async () => {
  for (const target of ['pdf', 'docx', 'md']) {
    const result = await convert(sourceTxt, target);
    if (target === 'pdf') assert.match((await pdfText(result.file)).text, /你好，HanTrans/);
    if (target === 'md') {
      assert.match(result.bytes.toString(), /\\#/);
      const plain = await convert(result.file, 'txt'); assert.match(plain.bytes.toString(), /# 这只是纯文本/);
    }
  }
  for (const encoding of ['utf-16', 'gb18030']) {
    const file = path.join(directory, `${encoding}.txt`);
    await execute(python, ['-c', 'import sys;from pathlib import Path;Path(sys.argv[1]).write_bytes("编码测试：你好，世界。".encode(sys.argv[2]))', file, encoding]);
    const result = await convert(file, 'pdf'); assert.match((await pdfText(result.file)).text, /编码测试/);
  }
  const extracted = await convert(pdf, 'md'); assert.match(extracted.bytes.toString(), /First page \\\*literal\\\*[\s\S]*Second page/);
  const first = await convert(pdf, 'md', { pdfPages: 'first' }); assert.doesNotMatch(first.bytes.toString(), /Second page/);
});

test('lets administrators preview uploaded Markdown and TXT through rendered page images', async () => {
  for (const file of [sourceMd, sourceTxt]) {
    const result = await convert(file, 'pdf'); const details = await (await client.request(`/api/admin/files/${result.job.id}`)).json();
    assert.equal(details.assets[0].preview, 'pdf');
    const response = await client.request(details.assets[0].previewUrl); assert.equal(response.status, 200);
    assert.equal(Number(response.headers.get('X-Preview-Page-Count')), 1);
    assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).format, 'png');
  }
});

test('Markdown HTML and image references never read local files or request network assets', async () => {
  let requests = 0;
  const server = createServer((req, res) => { requests++; res.end('private-network-marker'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const secret = path.join(directory, 'private.txt'); await writeFile(secret, 'PRIVATE-FILE-CONTENT-7b98');
    const source = path.join(directory, 'untrusted.md'); const url = `http://127.0.0.1:${server.address().port}/asset`;
    await writeFile(source, `# Safe title\n\n![remote](${url})\n\n![local](file://${secret})\n\n<script src="${url}"></script>\n\n<img src="file://${secret}">`);
    for (const target of ['pdf', 'docx', 'txt']) {
      const result = await convert(source, target);
      const content = target === 'pdf' ? (await pdfText(result.file)).text : target === 'docx'
        ? (await execute(python, ['-c', 'from docx import Document;import sys;print("\\n".join(p.text for p in Document(sys.argv[1]).paragraphs))', result.file])).stdout : result.bytes.toString();
      assert.doesNotMatch(content, /PRIVATE-FILE-CONTENT|private-network-marker/);
    }
    assert.equal(requests, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('rejects oversized or binary text, excessive pagination and disguised new formats, and purges uploads immediately', async () => {
  const before = await readdir(path.join(client.directory, 'uploads'));
  assert.equal((await client.upload(Buffer.alloc(5 * 1024 ** 2 + 1, 65), 'oversized.md', 'pdf')).status, 400);
  assert.deepEqual(await readdir(path.join(client.directory, 'uploads')), before);
  const cases = [
    ['binary.md', await readFile(image), 'pdf'],
    ['too-many-pages.txt', Buffer.from('A paragraph with content.\n\n'.repeat(15000)), 'pdf'],
    ...['heic', 'heif', 'm4b', 'caf', 'ac3', 'wv', 'wmv', 'flv', 'mpg', 'ts', '3gp'].map(extension => [
      `fake.${extension}`, Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n'), ['heic', 'heif'].includes(extension) ? 'png' : 'mp3']),
  ];
  for (const [name, bytes, target] of cases) {
    const started = await client.upload(bytes, name, target); assert.equal(started.status, 202);
    const job = await client.wait((await started.json()).id); assert.equal(job.status, 'error', name); await purged(job);
    if (name === 'too-many-pages.txt') assert.match(job.error, /200 页/);
  }
});
