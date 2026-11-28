import { spawn } from 'node:child_process';
import { readFile, writeFile, appendFile, mkdir, stat, rm } from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { mediaEngine } from './media-engine.mjs';
import { RESOURCE_LIMITS, resourceError } from './resource-policy.mjs';
import { validateRasterInput } from './image-input.mjs';
import { readPsd, writePsdBuffer, initializeCanvas } from 'ag-psd';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { ZipArchive } from 'archiver';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
initializeCanvas(createCanvas, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
const MAX_PIXELS = 40_000_000;
let child;
const progress = (value, message) => process.send?.({ type: 'progress', progress: value, message });
process.on('SIGTERM', () => {
  if (!child || child.exitCode !== null) { process.exit(0); return; }
  const running = child;
  running.once('close', () => process.exit(0));
  running.kill('SIGTERM');
  setTimeout(() => { running.kill('SIGKILL'); process.exit(0); }, 1500).unref();
});

function run(binary, args, onStderr, onStdout) {
  return new Promise((resolve, reject) => {
    child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let errorText = '', callbackError;
    process.send?.({ type: 'child-process', pid: child.pid });
    function inspect(callback, data) { try { callback?.(data); } catch (error) { callbackError = error; child?.kill('SIGKILL'); } }
    child.stdout.on('data', data => inspect(onStdout, data.toString()));
    child.stderr.on('data', data => { errorText = (errorText + data.toString()).slice(-12000); inspect(onStderr, errorText); });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      child = undefined;
      process.send?.({ type: 'child-process', pid: null });
      if (callbackError) reject(callbackError);
      else if (signal === 'SIGXFSZ' || /File (?:size )?too large|File size limit exceeded/i.test(errorText)) reject(resourceError('输出文件超过 150 MB 安全上限，请降低品质或选择压缩格式。'));
      else if (code === 0) resolve(); else reject(new Error(errorText || '无法读取此文件。'));
    });
  });
}

const MEDIA_DEMUXERS = {
  mp4: 'mov', mov: 'mov', m4v: 'mov', m4a: 'mov', mp3: 'mp3', wav: 'wav', aac: 'aac', flac: 'flac',
  ogg: 'ogg', opus: 'ogg', aiff: 'aiff', wma: 'asf', mkv: 'matroska', webm: 'matroska', avi: 'avi',
  m4b: 'mov', caf: 'caf', ac3: 'ac3', wv: 'wv', wmv: 'asf', flv: 'flv', mpg: 'mpeg', ts: 'mpegts', '3gp': 'mov',
};
const RASTER_DEMUXERS = { bmp: 'bmp_pipe', ico: 'ico', png: 'png_pipe' };
const VIDEO_MUXERS = { mp4: 'mp4', mov: 'mov', m4v: 'mp4', mkv: 'matroska', webm: 'webm', avi: 'avi',
  wmv: 'asf', flv: 'flv', mpg: 'mpeg', ts: 'mpegts', '3gp': '3gp' };
function mediaInputOptions(source) {
  const format = MEDIA_DEMUXERS[source] || RASTER_DEMUXERS[source];
  if (!format) throw new Error('不支持的音视频格式。');
  return ['-protocol_whitelist', 'file', '-format_whitelist', format === 'matroska' ? 'matroska,webm' : format, '-f', format,
    '-probesize', '5000000', '-analyzeduration', '5000000', '-max_probe_packets', '1000', '-max_streams', '16',
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : [])];
}

async function inspectMedia(job) {
  let output = '';
  await run(mediaEngine.ffprobe, ['-hide_banner', '-v', 'error', '-max_alloc', String(256 * 1024 ** 2),
    ...mediaInputOptions(job.source), '-threads', '2', '-max_pixels', String(RESOURCE_LIMITS.videoPixels),
    '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,sample_rate,channels,duration', '-of', 'json', job.inputPath], undefined, data => {
    output += data; if (output.length > 65536) throw resourceError('媒体信息过大，已停止处理。');
  });
  const info = JSON.parse(output), streams = info.streams || [];
  const duration = Number(info.format?.duration) || 0;
  if (duration > RESOURCE_LIMITS.durationSeconds) throw resourceError('媒体时长超过安全上限，请先拆分文件。');
  for (const stream of streams) {
    if (stream.codec_type === 'video') {
      const [numerator, denominator] = (stream.r_frame_rate || '0/1').split('/').map(Number);
      if (stream.width * stream.height > RESOURCE_LIMITS.videoPixels || stream.width > 8192 || stream.height > 8192) throw resourceError('视频分辨率超过安全上限，请先缩小视频后重试。');
      if (denominator > 0 && numerator / denominator > 120) throw resourceError('视频帧率超过安全上限，请先降低帧率后重试。');
    }
    if (stream.codec_type === 'audio' && (stream.channels > 8 || Number(stream.sample_rate) > 192000)) throw resourceError('音频声道或采样率过高，请先降低规格后重试。');
  }
  const audio = streams.find(stream => stream.codec_type === 'audio');
  if (['wav', 'aiff'].includes(job.target) && audio && (Number(audio.duration) || duration) * Number(audio.sample_rate) * audio.channels * 2 > RESOURCE_LIMITS.outputBytes) throw resourceError(`解码为 ${job.target.toUpperCase()} 后会超过 150 MB，请选择 FLAC、MP3 或拆分文件。`);
}

async function convertMedia(job, output) {
  if (!mediaEngine.ready) throw new Error('音视频安全引擎未就绪，请运行 npm run setup:media 或联系管理员。');
  const { target, options, inputPath } = job;
  const video = Object.hasOwn(VIDEO_MUXERS, target);
  try { await inspectMedia(job); } catch (error) { if (error.code === 'RESOURCE_LIMIT') throw error; throw new Error('媒体内容与文件格式不符、已经损坏或包含外部引用，无法转换。'); }
  const args = ['-hide_banner', '-nostdin', '-y', '-max_alloc', String(256 * 1024 ** 2), '-filter_threads', '1', '-filter_complex_threads', '1',
    ...mediaInputOptions(job.source), '-threads', '2', '-max_pixels', String(RESOURCE_LIMITS.videoPixels), '-i', inputPath,
    '-map_metadata', options.keepMetadata ? '0' : '-1', '-map_chapters', '-1'];
  if (video) {
    args.push('-map', '0:v:0', '-map', '0:a:0?', '-pix_fmt', 'yuv420p', '-threads', '2');
    if (target === 'webm') args.push('-c:v', 'libvpx-vp9', '-deadline', 'good', '-cpu-used', '5', '-row-mt', '1', '-b:v', '0',
      '-crf', ({ small: '38', balanced: '31', high: '24' })[options.quality]);
    else if (target === 'avi') args.push('-c:v', 'mpeg4', '-vtag', 'XVID', '-q:v', ({ small: '8', balanced: '5', high: '2' })[options.quality]);
    else if (target === 'wmv' || target === 'mpg') args.push('-c:v', target === 'wmv' ? 'wmv2' : 'mpeg2video',
      '-q:v', ({ small: '8', balanced: '5', high: '2' })[options.quality], ...(target === 'mpg' ? ['-r', '25'] : []));
    else args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', ({ small: '28', balanced: '23', high: '18' })[options.quality]);
    const scale = options.resolution === 'original'
      ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
      : `scale=w=-2:h='min(${Number(options.resolution)},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
    args.push('-vf', scale);
    if (target === 'webm') args.push('-c:a', 'libopus', '-ar', '48000', '-ac', '2');
    else if (target === 'avi') args.push('-c:a', 'libmp3lame', '-ac', '2');
    else if (target === 'wmv') args.push('-c:a', 'wmav2', '-ar', '44100', '-ac', '2');
    else if (target === 'mpg') args.push('-c:a', 'mp2', '-ar', '48000', '-ac', '2');
    else args.push('-c:a', 'aac');
    args.push('-b:a', `${options.audioBitrate}k`, '-f', VIDEO_MUXERS[target]);
    if (['mp4', 'mov', 'm4v'].includes(target)) args.push('-movflags', '+faststart');
  } else {
    args.push('-map', '0:a:0', '-vn');
    if (target === 'mp3') args.push('-c:a', 'libmp3lame', '-ac', '2', '-b:a', `${options.audioBitrate}k`);
    if (target === 'm4a' || target === 'aac' || target === 'm4b') args.push('-c:a', 'aac', '-b:a', `${options.audioBitrate}k`);
    if (target === 'm4b') args.push('-f', 'ipod', '-movflags', '+faststart');
    if (target === 'wav') args.push('-c:a', 'pcm_s16le');
    // Gapless MP3 can begin with a 47-sample frame. Do not let that short frame
    // become the FLAC block size: Core Audio rejects such otherwise-decodable files.
    if (target === 'flac') args.push('-c:a', 'flac', '-compression_level', '8', '-frame_size', '4096');
    if (target === 'ogg') args.push('-c:a', 'libvorbis', '-ar', '48000', '-ac', '2', '-b:a', `${options.audioBitrate}k`, '-f', 'ogg');
    if (target === 'opus') args.push('-c:a', 'libopus', '-ar', '48000', '-ac', '2', '-b:a', `${options.audioBitrate}k`, '-f', 'opus');
    if (target === 'aiff') args.push('-c:a', 'pcm_s16be', '-f', 'aiff');
    if (target === 'wma') args.push('-c:a', 'wmav2', '-ar', '44100', '-ac', '2', '-b:a', `${options.audioBitrate}k`, '-f', 'asf');
    if (target === 'caf') args.push('-c:a', 'alac', '-f', 'caf');
    if (target === 'ac3') args.push('-c:a', 'ac3', '-ar', '48000', '-ac', '2', '-b:a', `${options.audioBitrate}k`, '-f', 'ac3');
    if (target === 'wv') args.push('-c:a', 'wavpack', '-compression_level', '2', '-f', 'wv');
  }
  args.push('-progress', 'pipe:1', '-nostats', output);
  let duration = 0;
  let stdoutBuffer = '';
  progress(8, '正在转换音视频');
  try {
    await run(mediaEngine.ffmpeg, args, stderr => {
      const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (match) duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }, stdout => {
      stdoutBuffer += stdout;
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) {
        const match = line.match(/^out_time_us=(\d+)/);
        if (match && Number(match[1]) / 1000000 > RESOURCE_LIMITS.durationSeconds) throw resourceError('媒体时长超过安全上限，已停止转换。');
        if (match && duration) progress(Math.min(98, 8 + Number(match[1]) / 1000000 / duration * 90), '正在转换音视频');
      }
    });
  } catch (error) {
    if (error.code === 'RESOURCE_LIMIT') throw error;
    if (/matches no streams|does not contain any stream/.test(error.message)) {
      throw new Error(video ? '文件不含可用的视频轨道，请选择音频输出。' : '文件不含可用的音频轨道，无法提取音频。');
    }
    throw new Error('音视频转换失败：文件可能损坏、加密，或包含暂不支持的编码。');
  }
}

async function scratchFile(directory) {
  const scratch = path.join(directory, '.scratch');
  await mkdir(scratch, { recursive: true });
  return path.join(scratch, `${randomUUID()}.png`);
}

async function runExtra(script, args, fallback) {
  const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(python)) throw new Error('扩展转换服务暂不可用，请联系管理员。');
  let buffer = '', failure = '';
  try {
    await run(python, [path.join(ROOT, 'server', script), ...args], undefined, data => {
      buffer += data;
      if (buffer.length > 65536) throw resourceError('转换信息过大，已停止处理。');
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.error) failure = message.error;
        if (Number.isFinite(message.progress)) progress(Math.max(3, Math.min(98, message.progress)), message.message);
      }
    });
  } catch (error) { if (error.code === 'RESOURCE_LIMIT') throw error; throw new Error(failure || fallback); }
}

async function decodeRaster(job) {
  if (!mediaEngine.ready) throw new Error('BMP / ICO 转换引擎未就绪，请联系管理员。');
  let json = '';
  await run(mediaEngine.ffprobe, ['-v', 'error', '-max_alloc', String(256 * 1024 ** 2), ...mediaInputOptions(job.source),
    '-max_pixels', String(MAX_PIXELS), '-show_entries', 'stream=index,codec_type,width,height', '-of', 'json', job.inputPath], undefined,
  data => { json += data; if (json.length > 65536) throw resourceError('图片信息过大，已停止处理。'); });
  const streams = (JSON.parse(json).streams || []).filter(stream => stream.codec_type === 'video');
  if (!streams.length) throw new Error('图片文件无效或已损坏。');
  for (const stream of streams) {
    if (!Number.isSafeInteger(stream.index) || !Number.isSafeInteger(stream.width) || !Number.isSafeInteger(stream.height)
      || stream.width <= 0 || stream.height <= 0 || stream.width * stream.height > MAX_PIXELS) throw new Error('图片超过 4000 万像素，或尺寸无效。');
  }
  const selected = streams.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const decoded = await scratchFile(job.directory);
  await run(mediaEngine.ffmpeg, ['-v', 'error', '-nostdin', '-y', '-max_alloc', String(256 * 1024 ** 2), ...mediaInputOptions(job.source),
    '-threads', '1', '-max_pixels', String(MAX_PIXELS), '-i', job.inputPath, '-map', `0:${selected.index}`, '-frames:v', '1',
    '-map_metadata', '-1', '-c:v', 'png', '-threads', '1', '-f', 'image2', '-update', '1', decoded]);
  return decoded;
}

async function encodeRaster(pipeline, target, output) {
  if (!mediaEngine.ready) throw new Error('BMP / ICO 转换引擎未就绪，请联系管理员。');
  const intermediate = await scratchFile(path.dirname(output));
  if (target === 'ico') pipeline = pipeline.resize({ width: 256, height: 256, fit: 'contain', background: '#00000000' }).ensureAlpha();
  else pipeline = pipeline.flatten({ background: '#ffffff' }).removeAlpha();
  try {
    await pipeline.png().toFile(intermediate);
    await run(mediaEngine.ffmpeg, ['-v', 'error', '-nostdin', '-y', '-max_alloc', String(256 * 1024 ** 2), ...mediaInputOptions('png'),
      '-threads', '1', '-max_pixels', String(MAX_PIXELS), '-i', intermediate, '-map', '0:v:0', '-frames:v', '1', '-map_metadata', '-1',
      '-c:v', target === 'ico' ? 'png' : 'bmp', '-pix_fmt', target === 'ico' ? 'rgba' : 'bgr24', '-threads', '1',
      ...(target === 'ico' ? ['-f', 'ico'] : ['-f', 'image2', '-update', '1']), output]);
  } finally { await rm(intermediate, { force: true }); }
}

async function decodeImage(job) {
  let input = job.inputPath;
  // Pin raster decoders before sharp can auto-detect an SVG under another extension.
  await validateRasterInput(input, job.source);
  if (['heic', 'heif'].includes(job.source)) {
    const decoded = await scratchFile(job.directory);
    progress(15, '正在解码 HEIC / HEIF 照片');
    await runExtra('heif_image.py', [input, decoded, '--mode', 'decode', ...(job.options.keepMetadata ? ['--keep-metadata'] : [])], 'HEIC / HEIF 照片无法读取，请检查文件或联系管理员。');
    input = decoded;
  } else if (['bmp', 'ico'].includes(job.source)) input = await decodeRaster(job);
  else if (job.source === 'raw') {
    const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (!existsSync(python)) throw new Error('RAW 引擎未安装，请先运行 npm run setup:raw。');
    const decoded = path.join(job.directory, 'raw-decoded.png');
    progress(15, '正在解码相机 RAW');
    try { await run(python, [path.join(ROOT, 'server/raw_decode.py'), input, decoded]); }
    catch (error) {
      if (error.message.includes('4000')) throw error;
      throw new Error('无法解码此 RAW：请确认是受支持相机的原始文件（DNG / CR2 / CR3 / NEF / ARW 等），而非无尺寸信息的裸像素。');
    }
    input = decoded;
  } else if (job.source === 'psd') {
    const bytes = await readFile(input);
    if (bytes.length < 26 || bytes.toString('ascii', 0, 4) !== '8BPS') throw new Error('PSD 文件无效或已损坏。');
    if (bytes.readUInt32BE(14) * bytes.readUInt32BE(18) > MAX_PIXELS) throw new Error('图片超过 4000 万像素，请先缩小图片。');
    const psd = readPsd(bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
    if (!psd.imageData) throw new Error('此 PSD 没有保存合成预览，请在 Photoshop 中启用「最大兼容性」后重新保存。');
    const { data, width, height } = psd.imageData;
    let pixels = data;
    if (data instanceof Uint16Array) pixels = Uint8Array.from(data, x => Math.round(x / 257));
    if (data instanceof Float32Array) pixels = Uint8Array.from(data, (x, i) => Math.round(Math.max(0, Math.min(1, i % 4 === 3 ? x : Math.pow(Math.max(0, x), 1 / 2.2))) * 255));
    return sharp(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), { raw: { width, height, channels: 4 }, limitInputPixels: MAX_PIXELS });
  } else if (job.source === 'svg') {
    // Inline SVGs only; reject external resources and entity declarations before librsvg sees them.
    const svg = await readFile(input, 'utf8');
    if (/<!DOCTYPE|<!ENTITY|<script|<foreignObject|@import|url\(\s*["']?(?!#)|(?:href|src)\s*=\s*["'](?!#|data:image\/(?:png|jpeg);base64,)/i.test(svg)) {
      throw new Error('SVG 包含外部资源、脚本或不支持的内容，请先将资源嵌入文件。');
    }
    input = Buffer.from(svg);
  }
  return sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).rotate();
}

async function encodeImage(pipeline, target, output, options) {
  if (options.imageWidth !== 'original') pipeline = pipeline.resize({ width: Number(options.imageWidth), withoutEnlargement: true });
  const quality = { small: 65, balanced: 85, high: 98 }[options.quality];
  if (options.keepMetadata) pipeline = pipeline.keepMetadata();
  if (target === 'jpg' || target === 'jpeg') return pipeline.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toFile(output);
  if (target === 'png') return pipeline.png({ compressionLevel: 9 }).toFile(output);
  if (target === 'tiff') return pipeline.tiff({ compression: 'lzw' }).toFile(output);
  if (target === 'webp') return pipeline.webp({ quality, effort: 4 }).toFile(output);
  if (target === 'avif') return pipeline.avif({ quality, effort: 4 }).toFile(output);
  if (target === 'gif') return pipeline.gif({ effort: 4 }).toFile(output);
  if (target === 'bmp' || target === 'ico') return encodeRaster(pipeline, target, output);
  if (target === 'heic' || target === 'heif') {
    const intermediate = await scratchFile(path.dirname(output));
    try {
      await pipeline.png().toFile(intermediate);
      await runExtra('heif_image.py', [intermediate, output, '--mode', 'encode', '--quality', String(quality),
        ...(options.keepMetadata ? ['--keep-metadata'] : [])], 'HEIC / HEIF 照片无法生成，请联系管理员。');
    } finally { await rm(intermediate, { force: true }); }
    return;
  }
  if (target === 'psd') {
    const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const imageData = { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
    const psd = { width: info.width, height: info.height, imageData,
      children: [{ name: 'Converted image', top: 0, left: 0, bottom: info.height, right: info.width, imageData }] };
    return writeFile(output, writePsdBuffer(psd));
  }
  const png = await pipeline.png().toBuffer();
  const { width, height } = await sharp(png).metadata();
  if (target === 'svg') {
    return writeFile(output, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>Image converted by HanTrans</title><image width="${width}" height="${height}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`);
  }
  if (target === 'pdf') {
    const document = await PDFDocument.create();
    const image = await document.embedPng(png);
    const pageWidth = width * 0.75, pageHeight = height * 0.75;
    const page = document.addPage([pageWidth, pageHeight]);
    page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
    return writeFile(output, await document.save());
  }
  throw new Error('不支持的图片输出格式。');
}

async function zipFiles(files, output) {
  await new Promise((resolve, reject) => {
    const stream = createWriteStream(output);
    const archive = new ZipArchive({ zlib: { level: 1 } });
    stream.on('close', resolve); stream.on('error', reject); archive.on('error', reject);
    archive.pipe(stream);
    for (const file of files) archive.file(file, { name: path.basename(file) });
    void archive.finalize();
  });
}

async function convertPDF(job, basename) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const loading = getDocument({
    data: new Uint8Array(await readFile(job.inputPath)), isEvalSupported: false, useSystemFonts: true,
    cMapUrl: path.join(ROOT, 'node_modules/pdfjs-dist/cmaps/'), cMapPacked: true,
    standardFontDataUrl: path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/'),
    wasmUrl: path.join(ROOT, 'node_modules/pdfjs-dist/wasm/'),
  });
  let pdf;
  try {
    pdf = await loading.promise;
    const count = job.options.pdfPages === 'first' ? 1 : pdf.numPages;
    if (count > 200) throw new Error('一次最多转换 200 页 PDF，请拆分文档或选择仅转换第一页。');
    if (['txt', 'md'].includes(job.target)) {
      const output = path.join(job.directory, `${basename}.${job.target}`);
      await writeFile(output, '');
      let size = 0, hasText = false;
      for (let i = 1; i <= count; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const text = content.items.filter(item => typeof item.str === 'string')
          .map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+\n/g, '\n').trim();
        hasText ||= !!text;
        const part = `${i > 1 ? '\n\n' : ''}${job.target === 'md' ? text.replace(/([\\`*_[\]{}<>#+.!|()\-])/g, '\\$1') : text}`;
        size += Buffer.byteLength(part, 'utf8');
        if (size > RESOURCE_LIMITS.outputBytes) throw resourceError('提取的文字超过 150 MB 安全上限。');
        await appendFile(output, part, 'utf8');
        page.cleanup(); progress(10 + (i / count) * 85, `正在提取 PDF 文字 · ${i} / ${count} 页`);
      }
      if (!hasText) throw new Error('PDF 没有可提取的文字，可能是扫描件；文本导出暂不支持 OCR。');
      return output;
    }
    const outputs = [];
    for (let i = 1; i <= count; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: Number(job.options.pdfDpi) / 72 });
      if (viewport.width * viewport.height > MAX_PIXELS) throw new Error('PDF 页面过大，请降低渲染清晰度后重试。');
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise;
      const output = path.join(job.directory, `${basename}${count > 1 ? `-page-${String(i).padStart(3, '0')}` : ''}.${job.target}`);
      await encodeImage(sharp(await canvas.encode('png')), job.target, output, job.options);
      outputs.push(output);
      page.cleanup();
      progress(10 + (i / count) * 80, `正在转换 PDF · ${i} / ${count} 页`);
    }
    if (count === 1) return outputs[0];
    progress(94, '正在打包所有页面');
    const zip = path.join(job.directory, `${basename}-${job.target}-pages.zip`);
    await zipFiles(outputs, zip);
    for (const output of outputs) await rm(output, { force: true });
    return zip;
  } finally { await loading.destroy(); }
}

async function convertWord(job, output) {
  const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(python)) throw new Error('Word 转换服务暂不可用，请联系管理员。');
  const args = [path.join(ROOT, 'server/pdf_to_word.py'), job.inputPath, output,
    '--pages', job.options.pdfPages, '--dpi', job.options.pdfDpi];
  if (job.options.keepMetadata) args.push('--keep-metadata');
  let buffer = '', failure = '';
  try {
    await run(python, args, undefined, text => {
      buffer += text;
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.error) failure = message.error;
        if (Number.isFinite(message.progress)) progress(Math.min(98, Math.max(3, message.progress)), message.message);
      }
    });
  } catch { throw new Error(failure || 'PDF 转 Word 失败，请检查文档后重试。'); }
}

async function renderPreview(job, output) {
  if (['txt', 'md'].includes(job.source)) {
    const scratch = path.join(job.directory, '.scratch'); await mkdir(scratch, { recursive: true });
    const document = path.join(scratch, 'preview.pdf');
    await runExtra('text_document.py', [job.inputPath, document, '--source', job.source, '--target', 'pdf'], '无法排版文本预览，请下载文件查看。');
    return renderPreview({ ...job, source: 'pdf', inputPath: document }, output);
  }
  if (job.source !== 'pdf') {
    const image = await decodeImage(job);
    await image.resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }).png().toFile(output);
    return 1;
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(await readFile(job.inputPath)), isEvalSupported: false, useSystemFonts: true,
    cMapUrl: path.join(ROOT, 'node_modules/pdfjs-dist/cmaps/'), cMapPacked: true,
    standardFontDataUrl: path.join(ROOT, 'node_modules/pdfjs-dist/standard_fonts/'),
    wasmUrl: path.join(ROOT, 'node_modules/pdfjs-dist/wasm/') });
  try {
    const pdf = await loading.promise;
    if (!Number.isInteger(job.previewPage) || job.previewPage < 1 || job.previewPage > pdf.numPages) throw new Error('PDF 页码超出范围。');
    const page = await pdf.getPage(job.previewPage);
    const bounds = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2, 1800 / Math.max(bounds.width, bounds.height)) });
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise;
    await writeFile(output, await canvas.encode('png')); page.cleanup(); return pdf.numPages;
  } finally { await loading.destroy(); }
}

process.once('message', async job => {
  try {
    progress(3, '正在读取文件');
    const basename = path.parse(path.basename(job.name)).name.replace(/[\x00-\x1f/\\:*?"<>|]/g, '_').slice(0, 100) || 'converted';
    let output = path.join(job.directory, `${basename}.${job.target}`);
    let pageCount;
    if (job.kind === 'preview') pageCount = await renderPreview(job, output);
    else if (Object.hasOwn(MEDIA_DEMUXERS, job.source)) await convertMedia(job, output);
    else if (['txt', 'md'].includes(job.source)) await runExtra('text_document.py', [job.inputPath, output, '--source', job.source, '--target', job.target], '文本转换服务暂不可用，请联系管理员。');
    else if (job.source === 'pdf' && job.target === 'docx') await convertWord(job, output);
    else if (job.source === 'pdf') output = await convertPDF(job, basename);
    else {
      const pipeline = await decodeImage(job);
      progress(35, '正在处理图片');
      await encodeImage(pipeline, job.target, output, job.options);
    }
    const { size } = await stat(output);
    if (size > RESOURCE_LIMITS.outputBytes) throw resourceError('输出文件超过 150 MB 安全上限，请降低品质或选择压缩格式。');
    if (!size) throw new Error('输出文件为空，请更换设置后重试。');
    // The decoded RAW intermediate is no longer needed after encoding.
    await rm(path.join(job.directory, 'raw-decoded.png'), { force: true });
    await rm(path.join(job.directory, '.scratch'), { recursive: true, force: true });
    process.send?.({ type: 'done', path: output, name: path.basename(output), size, pageCount }, () => process.exit(0));
  } catch (error) {
    let message = error.message || '转换失败，请检查文件后重试。';
    if (/Password|password/.test(message)) message = 'PDF 已加密，请先解除密码后再转换。';
    if (/pixel limit|4000/.test(message)) message = '图片超过 4000 万像素，请先缩小图片。';
    if (/unsupported color mode/i.test(message)) message = '此 PSD 色彩模式暂不支持，请先转换为 RGB 模式并保存合成预览。';
    if (/Input buffer|Input file|Invalid PDF|bad XRef|image format|corrupt|SOI marker|invalid signature/i.test(message)) message = '文件格式无效或文件已经损坏，请检查原文件。';
    process.send?.({ type: 'error', error: message.slice(0, 500) }, () => process.exit(1));
  }
});
