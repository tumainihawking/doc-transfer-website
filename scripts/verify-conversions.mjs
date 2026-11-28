import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import sharp from 'sharp';
import { mediaEngine } from '../server/media-engine.mjs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { readPsd, initializeCanvas } from 'ag-psd';
import { createCanvas } from '@napi-rs/canvas';
import { createClient, ROOT } from '../tests/helpers.mjs';

const exec = promisify(execFile);
assert.ok(mediaEngine.ready, '请先运行 npm run setup:media 安装音视频安全引擎。');
const ffmpeg = mediaEngine.ffmpeg;
const DIR = path.join(ROOT, '.runtime/verification');
initializeCanvas(createCanvas, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
await mkdir(DIR, { recursive: true });
const source = path.join(DIR, 'source.png');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#baf278"/><circle cx="110" cy="100" r="54" fill="#3e694b"/><rect x="180" y="45" width="80" height="110" rx="20" fill="#f8f9ef"/></svg>';
await sharp(Buffer.from(svg)).png().toFile(source);
await writeFile(path.join(DIR, 'vector.svg'), svg);
const client = await createClient(3292);
const report = [];
const finished = [];

async function convert(file, target, options = {}, suffix = '') {
  const name = path.basename(file);
  const response = await client.upload(file, name, target, options);
  assert.equal(response.status, 202, await response.clone().text());
  const result = await client.wait((await response.json()).id);
  assert.equal(result.status, 'done', `${name} -> ${target}: ${result.error}`);
  const download = await client.request(`/api/jobs/${result.id}/download`);
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  const output = path.join(DIR, `${path.parse(name).name}${suffix}.${path.extname(result.resultName).slice(1)}`);
  await writeFile(output, bytes);
  assert.equal(bytes.length, result.resultSize);
  assert.ok(bytes.length > 20);
  if (['png', 'jpg', 'jpeg', 'tiff'].includes(target) && path.extname(output) !== '.zip') {
    const meta = await sharp(bytes).metadata(); assert.ok(meta.width > 0 && meta.height > 0);
    if (options.imageWidth === '1280') assert.ok(meta.width <= 1280);
  }
  if (target === 'pdf') { const document = await PDFDocument.load(bytes); assert.ok(document.getPageCount() > 0); }
  if (target === 'psd') { const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true }); assert.equal(psd.children.length, 1); assert.ok(psd.imageData); }
  if (target === 'svg') assert.match(bytes.toString(), /<svg[\s\S]*data:image\/png;base64/);
  report.push({ input: path.extname(name), target, resultSize: bytes.length, status: 'passed' });
  finished.push(result);
  console.log(`✓ ${name} → ${target.toUpperCase()} (${bytes.length} bytes)`);
  return output;
}

try {
  for (const target of ['jpg', 'jpeg', 'tiff', 'psd', 'svg', 'pdf']) {
    const output = await convert(source, target);
    await convert(output, 'png', {}, `-from-${target}`);
  }
  await convert(path.join(DIR, 'vector.svg'), 'png');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) pdf.addPage([320, 200]).drawText(`Forma - Page ${i}`, { x: 35, y: 95, size: 24, font, color: rgb(.2, .4, .2) });
  const multipage = path.join(DIR, 'two-pages.pdf'); await writeFile(multipage, await pdf.save());
  const zip = await convert(multipage, 'png');
  await exec(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.namelist())==2; assert z.testzip() is None', zip]);
  await convert(multipage, 'jpg', { pdfPages: 'first', pdfDpi: '72' });
  const wav = path.join(DIR, 'audio.wav');
  await exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4', wav]);
  for (const target of ['mp3', 'm4a', 'aac', 'flac']) {
    const output = await convert(wav, target);
    const decoded = await convert(output, 'wav', {}, `-from-${target}`);
    await exec(ffmpeg, ['-v', 'error', '-i', decoded, '-f', 'null', '-']);
  }
  const video = path.join(DIR, 'clip.mp4');
  await exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xA5D6A7:s=160x120:d=0.5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  const mov = await convert(video, 'mov', { resolution: '720' });
  const mp4 = await convert(mov, 'mp4', {}, '-roundtrip');
  await exec(ffmpeg, ['-v', 'error', '-i', mp4, '-f', 'null', '-']);
  await convert(video, 'mp3');
  const rawIndex = process.argv.indexOf('--raw');
  const raw = rawIndex >= 0 ? path.resolve(process.argv[rawIndex + 1]) : path.join(DIR, 'camera.raw');
  if (existsSync(raw)) await convert(raw, 'png', { imageWidth: '1280' });
  else console.log('RAW fixture absent; use --raw /absolute/path/to/camera-file to verify RAW decoding.');
  const batch = await client.request('/api/downloads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: finished.slice(0, 10).map(j => j.id) }) });
  assert.equal(batch.status, 200);
  const batchPath = path.join(DIR, 'batch.zip'); await writeFile(batchPath, Buffer.from(await batch.arrayBuffer()));
  await exec(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.namelist())==10; assert len(set(z.namelist()))==10; assert z.testzip() is None', batchPath]);
  await writeFile(path.join(DIR, 'report.json'), JSON.stringify({ testedAt: new Date().toISOString(), passed: report.length, cases: report, batchZip: 'passed' }, null, 2));
  console.log(`\n${report.length} real conversions and ZIP integrity checks passed.`);
} finally { await client.stop(); }
