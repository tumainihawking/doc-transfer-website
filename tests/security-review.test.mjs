import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from './helpers.mjs';
import { hasRasterSignature } from '../server/image-input.mjs';

let client;
before(async () => { client = await createClient(3323); });
after(async () => { await client?.stop(); });

test('blocks embedding and untrusted script sources while allowing local previews and workers', async () => {
  const response = await client.request('/');
  assert.equal(response.status, 200);
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(?:;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /img-src 'self' data: blob:/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('strict-transport-security'), null);
  const secure = await client.request('/', { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.equal(secure.headers.get('strict-transport-security'), 'max-age=15552000');
});

test('rejects SVG disguised as every raster extension before rendering, and removes its files', async () => {
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="#00bcda"/></svg>');
  for (const extension of ['jpg', 'jpeg', 'png', 'tiff', 'tif', 'webp', 'gif', 'avif']) {
    const response = await client.upload(bytes, `disguised.${extension}`, 'pdf');
    assert.equal(response.status, 202);
    const job = await client.wait((await response.json()).id);
    assert.equal(job.status, 'error', extension);
    assert.match(job.error, /格式不符|损坏/);
    const rows = JSON.parse(await readFile(path.join(client.directory, 'jobs.json'), 'utf8'));
    const row = rows.find(row => row.id === job.id);
    await assert.rejects(access(path.join(client.directory, 'uploads', row.inputFileName)));
    await assert.rejects(access(path.join(client.directory, 'jobs', job.id)));
  }
});

test('fails closed on truncated raster headers', () => {
  for (const format of ['jpg', 'jpeg', 'png', 'tiff', 'webp', 'gif', 'avif']) {
    for (let length = 0; length <= 32; length++) assert.equal(hasRasterSignature(format, Buffer.alloc(length)), false);
  }
});

test('only one parallel password change can consume the same old credentials', async () => {
  const candidates = ['Audit-password-one-123', 'Audit-password-two-456'];
  const cookie = client.cookie;
  const responses = await Promise.all(candidates.map(newPassword => fetch(`${client.base}/api/account/password`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Forma-Request': '1' },
    body: JSON.stringify({ currentPassword: client.credentials.password, newPassword }),
  })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 401]);
  const rejected = await responses.find(response => response.status === 401).json();
  assert.equal(rejected.code, 'AUTH_REQUIRED');
  const winner = responses.findIndex(response => response.status === 200);
  const losingLogin = await client.json('/api/auth/login', { ...client.credentials, password: candidates[1 - winner] });
  assert.equal(losingLogin.status, 401);
  const validLogin = await client.json('/api/auth/login', { ...client.credentials, password: candidates[winner] });
  assert.equal(validLogin.status, 200);
  assert.equal((await client.json('/api/auth/login', client.credentials)).status, 401);
});

test('keeps private runtime directories inaccessible to other local users', { skip: process.platform === 'win32' }, async () => {
  for (const name of ['', 'uploads', 'jobs', 'accounts', 'previews']) {
    assert.equal((await stat(path.join(client.directory, name))).mode & 0o777, 0o700, name);
  }
});
