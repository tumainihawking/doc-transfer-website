import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { mediaEngine } from '../server/media-engine.mjs';
import { createClient } from './helpers.mjs';

const execute = promisify(execFile);
let client, folder;
const cases = [
  { name: 'stereo-cbr', rate: 44100, channels: 2, encoding: ['-b:a', '192k'] },
  { name: 'mono-vbr', rate: 44100, channels: 1, encoding: ['-q:a', '4'] },
  { name: 'stereo-vbr-48k', rate: 48000, channels: 2, encoding: ['-q:a', '3'] },
  { name: 'voice-16k', rate: 16000, channels: 1, encoding: ['-b:a', '64k'] },
  { name: 'voice-8k', rate: 8000, channels: 1, encoding: ['-b:a', '32k'] },
];

before(async () => {
  assert.ok(mediaEngine.ready, 'Install the supported media engine with npm run setup:media');
  client = await createClient(3326);
  folder = path.join(client.directory, 'flac-fixtures'); await mkdir(folder);
});
after(async () => { await client?.stop(); });

async function probe(file) {
  const { stdout } = await execute(mediaEngine.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  return JSON.parse(stdout);
}

async function pcm(file) {
  // Compare the exact 24-bit PCM represented by the FLAC, including gapless trim.
  const { stdout } = await execute(mediaEngine.ffmpeg, ['-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-vn',
    '-c:a', 'pcm_s24le', '-f', 's24le', '-'], { encoding: 'buffer', maxBuffer: 8 * 1024 ** 2 });
  return stdout;
}

async function convert(input, name, options = {}) {
  const uploaded = await client.upload(input, name, 'flac', options);
  assert.equal(uploaded.status, 202);
  const job = await client.wait((await uploaded.json()).id);
  assert.equal(job.status, 'done', job.error);
  const response = await client.request(`/api/jobs/${job.id}/download`);
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, job.resultSize);
  assert.equal(bytes.toString('ascii', 0, 4), 'fLaC');
  assert.equal(bytes.readUInt16BE(8), 4096, 'FLAC minimum block size');
  assert.equal(bytes.readUInt16BE(10), 4096, 'FLAC maximum block size');
  const output = path.join(folder, `${path.parse(name).name}.flac`); await writeFile(output, bytes);
  if (process.platform === 'darwin') {
    // FFmpeg alone also decodes the old incompatible output; use the independent
    // decoder behind macOS players to catch the reported 'fmt?' (1718449215).
    const native = path.join(folder, `${path.parse(name).name}-native.wav`);
    await execute('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI24', output, native], { timeout: 15000 });
    assert.equal((await probe(native)).streams[0].codec_name, 'pcm_s24le');
  }
  return output;
}

for (const fixture of cases) {
  test(`MP3 to FLAC preserves decoded audio and plays with Core Audio: ${fixture.name}`, async () => {
    const input = path.join(folder, fixture.name + '.mp3');
    await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-ar', String(fixture.rate), '-ac', String(fixture.channels), '-c:a', 'libmp3lame', ...fixture.encoding,
      '-metadata', 'title=中文 MP3 转 FLAC', input]);
    const output = await convert(input, fixture.name + '.mp3', { keepMetadata: true });
    const info = await probe(output), stream = info.streams.find(item => item.codec_type === 'audio');
    assert.equal(Number(stream.sample_rate), fixture.rate);
    assert.equal(stream.channels, fixture.channels);
    assert.equal(stream.bits_per_raw_sample, '24');
    assert.equal(info.format.tags.title, '中文 MP3 转 FLAC');
    assert.deepEqual(await pcm(output), await pcm(input));
  });
}

test('FLAC keeps 16-bit and 24-bit PCM source precision without resampling', async () => {
  for (const depth of [16, 24]) {
    const name = `pcm-${depth}`, input = path.join(folder, name + '.wav');
    await execute(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1',
      '-ar', '96000', '-ac', '2', '-c:a', depth === 16 ? 'pcm_s16le' : 'pcm_s24le', input]);
    const output = await convert(input, name + '.wav');
    const stream = (await probe(output)).streams[0];
    assert.equal(stream.bits_per_raw_sample, String(depth));
    assert.equal(stream.sample_rate, '96000');
    assert.deepEqual(await pcm(output), await pcm(input));
  }
});
