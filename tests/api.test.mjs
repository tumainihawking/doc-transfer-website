import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createClient } from './helpers.mjs';

let client;
let png;
before(async () => { client = await createClient(3293); png = await sharp({ create: { width: 50, height: 30, channels: 4, background: { r: 50, g: 160, b: 100, alpha: 0.5 } } }).png().toBuffer(); });
after(async () => { await client?.stop(); });

test('rejects unrelated output types and unknown extensions before conversion', async () => {
  for (const [name, target] of [['image.png', 'mp3'], ['audio.wav', 'mov'], ['image.png', 'raw'], ['unknown.exe', 'png']]) {
    const response = await client.upload(png, name, target);
    assert.equal(response.status, 400, `${name} -> ${target}`);
  }
});
test('does not accept command-like option values or cross-origin writes', async () => {
  assert.equal((await client.upload(png, 'image.png', 'jpg', { imageWidth: '1; touch injected' })).status, 400);
  assert.equal((await client.request('/api/downloads', { method: 'POST', headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' }, body: '{"ids":[]}' })).status, 403);
});
test('converts an actual transparent PNG and requires login for downloads', async () => {
  const submitted = await client.upload(png, '中文图片.png', 'jpg');
  assert.equal(submitted.status, 202);
  const job = await client.wait((await submitted.json()).id);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.resultName, '中文图片.jpg');
  const downloaded = await client.request(`/api/jobs/${job.id}/download`);
  assert.equal(downloaded.status, 200, await downloaded.clone().text());
  const image = sharp(Buffer.from(await downloaded.arrayBuffer()));
  const meta = await image.metadata();
  assert.equal(meta.format, 'jpeg'); assert.equal(meta.width, 50); assert.equal(meta.height, 30); assert.equal(meta.hasAlpha, false);
  assert.equal((await fetch(`${client.base}/api/jobs/${job.id}/download`)).status, 401);
  const deletion = await client.request(`/api/jobs/${job.id}`, { method: 'DELETE' });
  assert.equal(deletion.status, 200);
  assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 409);
});
test('reports corrupt images and external SVG references as failed conversions', async () => {
  for (const [name, bytes] of [['corrupt.png', Buffer.from('not a png')], ['external.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>')]]) {
    const response = await client.upload(bytes, name, 'jpg');
    assert.equal(response.status, 202);
    const result = await client.wait((await response.json()).id);
    assert.equal(result.status, 'error'); assert.ok(result.error.length > 0);
  }
});
test('cancels queued jobs and blocks incomplete downloads', async () => {
  const response = await client.upload(png, 'cancel-me.png', 'tiff');
  const job = await response.json();
  const cancelled = await client.request(`/api/jobs/${job.id}`, { method: 'DELETE' });
  assert.equal((await cancelled.json()).status, 'cancelled');
  assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 409);
});

test('isolates converted files between accounts and preserves access after relogin', async () => {
  const submitted = await client.upload(png, 'private-image.png', 'jpg');
  const job = await client.wait((await submitted.json()).id);
  assert.equal(job.status, 'done');
  const credentials = { ...client.credentials };
  const other = await client.json('/api/auth/register', { username: 'another-user', password: 'another-test-password-123' });
  assert.equal(other.status, 201);
  assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 404);
  assert.ok(!(await (await client.request('/api/jobs')).json()).some(item => item.id === job.id));
  assert.equal((await client.json('/api/auth/login', credentials)).status, 200);
  assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 200);
});
