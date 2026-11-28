import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, access, symlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { ROOT, createClient } from './helpers.mjs';

const owner = { username: 'review-admin', password: 'Owner-review-password-123' };
const friend = { username: 'review-user', password: 'Friend-review-password-123' };
let client, directory, cookie, image, pdfBytes, keptId, keptOriginal;
async function friendLogin() {
  const response = await fetch(`${client.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forma-Request': '1' }, body: JSON.stringify(friend) });
  assert.equal(response.status, 200); cookie = response.headers.get('set-cookie').split(';')[0];
}
const asFriend = (route, options = {}) => fetch(`${client.base}${route}`, { ...options, headers: { Cookie: cookie, 'X-Forma-Request': '1', ...options.headers } });
async function upload(bytes, name, target) {
  const form = new FormData(); form.append('file', new Blob([bytes]), name); form.append('target', target); form.append('options', '{}');
  const response = await asFriend('/api/jobs', { method: 'POST', body: form }); assert.equal(response.status, 202);
  const initial = await response.json();
  for (let i = 0; i < 150; i++) {
    const job = await (await asFriend(`/api/jobs/${initial.id}`)).json();
    if (['done', 'error'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Conversion timed out');
}
const detail = async id => {
  const response = await client.request(`/api/admin/files/${id}`); assert.equal(response.status, 200); return response.json();
};
async function restart() {
  await client.stop(); client = await createClient(3300, { directory, authenticate: false });
  assert.equal((await client.json('/api/auth/login', owner)).status, 200); await friendLogin();
}
before(async () => {
  client = await createClient(3300, { authenticate: false }); directory = client.directory;
  await client.json('/api/auth/register', owner); await client.json('/api/auth/register', friend); await client.stop();
  await promisify(execFile)(process.execPath, ['scripts/manage-admin.mjs', owner.username], { cwd: ROOT, env: { ...process.env, PORT: '3300', HANTRANS_DATA_DIR: directory } });
  await restart();
  image = await sharp({ create: { width: 160, height: 100, channels: 3, background: '#00BCDA' } }).png().toBuffer();
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) { const page = pdf.addPage([300, 400]); page.drawText(`Review page ${i + 1}`, { x: 20, y: 350, size: 20, font }); page.drawRectangle({ x: 30, y: 100, width: 230, height: 170, color: i ? rgb(.8, .2, .1) : rgb(0, .7, .8) }); }
  pdfBytes = Buffer.from(await pdf.save());
});
after(async () => { await client?.stop(); });

test('retains an uploaded original after conversion and lets only administrators inspect or download it', async () => {
  const job = await upload(image, '中文审核图片.png', 'jpg'); assert.equal(job.status, 'done'); keptId = job.id;
  const record = await detail(job.id); assert.deepEqual(record.assets.map(asset => asset.id), ['original', 'result']);
  assert.ok(!JSON.stringify(record).includes(directory)); assert.ok(record.assets.every(asset => !('file' in asset) && !('source' in asset)));
  for (const route of [`/api/admin/files/${job.id}`, record.assets[0].downloadUrl, record.assets[0].previewUrl, `/api/admin/files/${job.id}/content?asset=original`]) {
    assert.equal((await fetch(client.base + route)).status, 401);
    assert.equal((await asFriend(route)).status, 403);
  }
  const original = await client.request(record.assets[0].downloadUrl); assert.equal(original.status, 200);
  assert.match(original.headers.get('content-disposition'), /attachment/); assert.match(original.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), image);
  const result = await client.request(record.assets[1].downloadUrl); assert.equal((await sharp(Buffer.from(await result.arrayBuffer())).metadata()).format, 'jpeg');
  const rows = JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8'));
  keptOriginal = path.join(directory, 'uploads', rows.find(row => row.id === job.id).inputFileName); await access(keptOriginal);
});
test('renders raster images and each PDF page into a safe PNG preview', async () => {
  const original = (await detail(keptId)).assets[0];
  const preview = await client.request(original.previewUrl); assert.equal(preview.status, 200); assert.match(preview.headers.get('content-type'), /image\/png/);
  const metadata = await sharp(Buffer.from(await preview.arrayBuffer())).metadata(); assert.equal(metadata.width, 160); assert.equal(metadata.height, 100);
  const job = await upload(pdfBytes, 'review.pdf', 'png'); assert.equal(job.status, 'done');
  const record = await detail(job.id); const asset = record.assets.find(asset => asset.id === 'original');
  const first = await client.request(`${asset.previewUrl}&page=1`); const second = await client.request(`${asset.previewUrl}&page=2`);
  assert.equal(first.status, 200); assert.equal(second.status, 200); assert.equal(first.headers.get('x-preview-page-count'), '2');
  assert.notDeepEqual(Buffer.from(await first.arrayBuffer()), Buffer.from(await second.arrayBuffer()));
  assert.equal((await client.request(`${asset.previewUrl}&page=0`)).status, 400);
  assert.equal((await client.request(`${asset.previewUrl}&page=3`)).status, 400);
  const result = record.assets.find(asset => asset.id === 'result'); assert.equal(result.preview, 'download');
  assert.equal((await client.request(`/api/admin/files/${job.id}/preview?asset=result`)).status, 415);
  const archive = await client.request(result.downloadUrl); assert.equal(Buffer.from(await archive.arrayBuffer()).subarray(0, 2).toString(), 'PK');
});
test('immediately removes a failed SVG upload and blocks all administrator access', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="window.adminScriptExecuted=true"><script>window.adminScriptExecuted=true</script><rect width="100" height="80"/></svg>');
  const job = await upload(svg, 'untrusted.svg', 'png'); assert.equal(job.status, 'error');
  for (const suffix of ['', '/download?asset=original', '/preview?asset=original', '/content?asset=original']) assert.equal((await client.request(`/api/admin/files/${job.id}${suffix}`)).status, 404);
  const record = JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8')).find(row => row.id === job.id);
  await assert.rejects(access(path.join(directory, 'uploads', record.inputFileName)));
  await assert.rejects(access(path.join(directory, 'jobs', job.id)));
  await assert.rejects(access(path.join(directory, 'previews', job.id)));
});
test('supports authenticated audio range requests and rejects non-media inline content', async () => {
  const samples = 4410; const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(22050, 24); wav.writeUInt32LE(44100, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  const job = await upload(wav, 'review.wav', 'mp3'); const asset = (await detail(job.id)).assets[0]; assert.equal(asset.preview, 'audio');
  const response = await client.request(asset.contentUrl, { headers: { Range: 'bytes=0-31' } });
  assert.equal(response.status, 206); assert.equal((await response.arrayBuffer()).byteLength, 32); assert.match(response.headers.get('content-range'), /^bytes 0-31\//);
  assert.match(response.headers.get('content-type'), /audio\/wav/); assert.equal((await asFriend(asset.contentUrl)).status, 403);
  assert.equal((await client.request(`/api/admin/files/${keptId}/content?asset=original`)).status, 415);
});
test('rejects traversal and symbolic links instead of exposing server account files', async () => {
  assert.equal((await client.request(`/api/admin/files/${keptId}/download?asset=${encodeURIComponent('../../accounts/users.json')}`)).status, 404);
  assert.equal((await client.request(`/api/admin/files/${encodeURIComponent('../../accounts/users.json')}/download?asset=original`)).status, 404);
  const id = randomUUID(); await symlink(path.join(directory, 'accounts/users.json'), path.join(directory, 'uploads', id));
  assert.equal((await client.request(`/api/admin/files/loose-upload-${id}/download?asset=original`)).status, 404);
  await access(path.join(directory, 'accounts/users.json'));
});
test('deletes original, result and preview cache even when a preview request is in flight', async () => {
  const job = await upload(image, 'remove-me.png', 'jpg'); const asset = (await detail(job.id)).assets[0];
  const pending = client.request(asset.previewUrl); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await client.request(`/api/admin/files/${job.id}`, { method: 'DELETE' })).status, 204);
  assert.ok([200, 404].includes((await pending).status));
  await assert.rejects(access(path.join(directory, 'previews', job.id)));
  assert.equal((await client.request(asset.downloadUrl)).status, 404); assert.equal((await client.request(asset.previewUrl)).status, 404);
});
test('preserves access through restart then expires both original and result at ten minutes', async () => {
  await restart(); assert.deepEqual(Buffer.from(await (await client.request((await detail(keptId)).assets[0].downloadUrl)).arrayBuffer()), image);
  const input = keptOriginal; await client.stop();
  const file = path.join(directory, 'jobs.json'); const rows = JSON.parse(await readFile(file, 'utf8'));
  rows.find(row => row.id === keptId).finishedAt = Date.now() - 11 * 60000; await writeFile(file, JSON.stringify(rows));
  await restart();
  assert.equal((await (await client.request('/api/health')).json()).retentionMinutes, 10);
  for (const suffix of ['', '/download?asset=original', '/download?asset=result', '/preview?asset=original']) assert.equal((await client.request(`/api/admin/files/${keptId}${suffix}`)).status, 404);
  await assert.rejects(access(input)); await assert.rejects(access(path.join(directory, 'jobs', keptId))); await assert.rejects(access(path.join(directory, 'previews', keptId)));
  await access(path.join(directory, 'accounts/users.json'));
});
