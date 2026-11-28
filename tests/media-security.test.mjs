import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, stat } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient, ROOT } from './helpers.mjs';
import { mediaEngine } from '../server/media-engine.mjs';
import { limitedWorker } from '../server/limited-worker.mjs';
import { stopWorker } from '../server/resource-policy.mjs';
import { DEFAULT_OPTIONS } from '../shared/formats.js';

let client, fixtures;
before(async () => {
  assert.ok(mediaEngine.ready, 'Install the supported media engine with npm run setup:media');
  client = await createClient(3314); fixtures = path.join(client.directory, 'synthetic-security-fixtures'); await mkdir(fixtures);
});
after(async () => client?.stop());

async function assertPurged(job) {
  const row = JSON.parse(await readFile(path.join(client.directory, 'jobs.json'), 'utf8')).find(item => item.id === job.id);
  await assert.rejects(access(path.join(client.directory, 'uploads', row.inputFileName)));
  await assert.rejects(access(path.join(client.directory, 'jobs', job.id)));
  assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 409);
}

test('rejects disguised playlists that reference an unrelated local media file', async () => {
  const external = path.join(fixtures, 'unrelated.ts');
  await promisify(execFile)(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=128x72:r=5', '-t', '1', '-c:v', 'libx264', '-f', 'mpegts', external]);
  const playlist = Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\n${external}\n#EXT-X-ENDLIST\n`);
  const started = await client.upload(playlist, 'disguised.mp4', 'mov'); assert.equal(started.status, 202);
  const job = await client.wait((await started.json()).id);
  assert.equal(job.status, 'error'); assert.match(job.error, /格式不符|外部引用/); await assertPurged(job);
  // The fixture outside uploads must remain untouched and private.
  await access(external);
});

test('refuses compressed audio whose decoded WAV or AIFF would exceed 150 MB, then removes the upload', async () => {
  const file = path.join(fixtures, 'compressed-silence.flac');
  await promisify(execFile)(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '900', '-c:a', 'flac', '-compression_level', '0', file], { timeout: 30000 });
  for (const target of ['wav', 'aiff']) {
    const started = await client.upload(file, 'compressed-silence.flac', target); assert.equal(started.status, 202);
    const job = await client.wait((await started.json()).id);
    assert.equal(job.status, 'error'); assert.match(job.error, new RegExp(`${target.toUpperCase()}.*150 MB`)); await assertPurged(job);
  }
});

test('an unpredictable video output hits the kernel cap and reports failure instead of a truncated success', { timeout: 15000 }, async t => {
  const input = path.join(fixtures, 'moving-video.mp4'), directory = path.join(fixtures, 'limited-result'); await mkdir(directory);
  await promisify(execFile)(mediaEngine.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', input]);
  const worker = limitedWorker(path.join(ROOT, 'server/worker.mjs'), { cwd: ROOT, maxFileBytes: 64 * 1024 });
  t.after(() => stopWorker(worker, 'SIGKILL')); worker.stderr.on('data', () => {});
  const messages = []; worker.on('message', message => messages.push(message)); const closed = once(worker, 'close');
  worker.send({ source: 'mp4', target: 'mov', name: 'limited.mp4', inputPath: input, directory, options: { ...DEFAULT_OPTIONS, quality: 'high' } });
  const [code] = await closed;
  assert.notEqual(code, 0); assert.ok(!messages.some(message => message.type === 'done'));
  assert.ok(messages.some(message => message.type === 'error' && /150 MB|安全上限/.test(message.error)));
  assert.ok((await stat(path.join(directory, 'limited.mov'))).size <= 64 * 1024);
});

test('parallel login requests and rotating usernames cannot enqueue unlimited password work', async () => {
  const peer = '192.0.2.201';
  const responses = await Promise.all(Array.from({ length: 24 }, (_, index) => client.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': peer },
    body: JSON.stringify({ username: `rotating-${index}`, password: 'wrong-password-123' }),
  })));
  assert.equal(responses.filter(response => response.status === 401).length, 2);
  assert.ok(responses.filter(response => response.status === 429).length >= 22);
  assert.ok(responses.filter(response => response.status === 429).every(response => Number(response.headers.get('Retry-After')) > 0));
  const normal = await client.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.202' }, body: JSON.stringify(client.credentials),
  }); assert.equal(normal.status, 200);
});
