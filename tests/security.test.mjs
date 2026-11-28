import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { promisify } from 'node:util';
import path from 'node:path';
import sharp from 'sharp';
import { createRegistrationGuard, clientIp } from '../server/registration-guard.mjs';
import { createClient, ROOT } from './helpers.mjs';

const solve = challenge => { for (let proof = 0;; proof++) { const digest = createHash('sha256').update(`${challenge.nonce}:${proof}`).digest(); if (!digest[0] && !digest[1]) return { id: challenge.id, proof }; } };
test('normalizes equivalent IPv4 and IPv6 addresses for limits and metadata', () => {
  assert.equal(clientIp({ ip: '::ffff:192.0.2.7' }), '192.0.2.7');
  assert.equal(clientIp({ ip: '::ffff:c000:207' }), '192.0.2.7');
  assert.equal(clientIp({ ip: '2001:0db8:0:0:0:0:0:1' }), clientIp({ ip: '2001:db8::1' }));
});
test('requires real proof, binds it to an IP, consumes it once, and rejects expired and bot-filled forms', () => {
  let now = 1000000;
  const guard = createRegistrationGuard({ now: () => now });
  const peer = '192.0.2.10';
  const challenge = guard.issue({ ip: peer }); const verification = solve(challenge);
  now += 500;
  assert.throws(() => guard.verify({ ip: '192.0.2.11', body: { verification } }), /失效/);
  assert.throws(() => guard.verify({ ip: peer, body: { verification } }), /失效/);
  const second = guard.issue({ ip: peer }); const valid = solve(second); now += 500;
  guard.verify({ ip: peer, body: { verification: valid, website: '' } });
  assert.throws(() => guard.verify({ ip: peer, body: { verification: valid } }), /失效/);
  assert.throws(() => guard.verify({ ip: peer, body: { website: 'bot.example' } }), /失败/);
  const third = guard.issue({ ip: peer }); const expired = solve(third); now += 300001;
  assert.throws(() => guard.verify({ ip: peer, body: { verification: expired } }), /失效/);
});

let client, directory, image, adminId, limitedId;
const owner = { username: 'security-owner', password: 'Owner-security-password-123' };
const peer = '203.0.113.11';
const headers = ip => ({ 'X-Forwarded-For': ip, 'Content-Type': 'application/json' });
const register = (ip, username, verification) => client.request('/api/auth/register', { method: 'POST', headers: headers(ip), body: JSON.stringify({ username, password: 'Friend-security-password-123', verification, website: '' }) });
const ownerLogin = async () => assert.equal((await client.json('/api/auth/login', owner)).status, 200);
before(async () => {
  client = await createClient(3311, { authenticate: false }); directory = client.directory;
  const response = await client.json('/api/auth/register', owner); adminId = (await response.json()).user.id;
  await client.stop();
  await promisify(execFile)(process.execPath, ['scripts/manage-admin.mjs', owner.username], { cwd: ROOT, env: { ...process.env, PORT: '3311', HANTRANS_DATA_DIR: directory } });
  client = await createClient(3311, { directory, authenticate: false }); await ownerLogin();
  image = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#B7E5F3' } }).png().toBuffer();
});
after(async () => { await client?.stop(); });
test('blocks missing verification and accepts only one account per IP per minute, including simultaneous requests', async () => {
  assert.equal((await register(peer, 'no-proof')).status, 400);
  const proof = await client.registrationProof(headers(peer));
  const response = await register(peer, 'limited-visitor', proof); assert.equal(response.status, 201); limitedId = (await response.json()).user.id;
  const limited = await register(peer, 'blocked-visitor', proof);
  assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  const parallelPeer = '203.0.113.12';
  const proofs = await Promise.all([client.registrationProof(headers(parallelPeer)), client.registrationProof(headers(parallelPeer))]);
  const responses = await Promise.all(proofs.map((proof, index) => register(parallelPeer, `parallel-${index}`, proof)));
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 429]);
});
test('keeps the registration cooldown across restart and user deletion, and allows registration after expiry', async () => {
  await client.stop(); client = await createClient(3311, { directory, authenticate: false });
  assert.equal((await register(peer, 'restart-bypass', { id: randomUUID(), proof: 0 })).status, 429);
  await ownerLogin();
  assert.equal((await client.request(`/api/admin/users/${limitedId}`, { method: 'DELETE' })).status, 204);
  assert.equal((await register(peer, 'deletion-bypass', { id: randomUUID(), proof: 0 })).status, 429);
  await client.stop();
  const file = path.join(directory, 'accounts/users.json'); const state = JSON.parse(await readFile(file, 'utf8'));
  state.registrationLimits[peer] = Date.now() - 61000; await writeFile(file, JSON.stringify(state));
  client = await createClient(3311, { directory, authenticate: false });
  assert.equal((await register(peer, 'expired-cooldown', await client.registrationProof(headers(peer)))).status, 201);
});
test('shows registration and activity IPs only to administrators and ignores forged left-hand forwarding addresses', async () => {
  const response = await client.json('/api/auth/register', { username: 'ip-visitor', password: 'Visitor-security-password-123' });
  const account = (await response.json()).user; const registeredIp = client.peer;
  assert.equal(account.registrationIp, undefined); assert.equal(account.lastIp, undefined);
  assert.equal((await client.request('/api/admin/users')).status, 403);
  assert.equal((await client.request(`/api/admin/users/${adminId}`, { method: 'DELETE' })).status, 403);
  await client.json('/api/account/presence', { tabId: randomUUID(), active: true });
  const requestHeaders = { ...headers('1.2.3.4, 203.0.113.88'), 'CF-Connecting-IP': '9.9.9.9' };
  assert.equal((await client.request('/api/account/presence', { method: 'POST', headers: requestHeaders, body: JSON.stringify({ tabId: randomUUID(), active: true }) })).status, 204);
  await ownerLogin();
  const user = (await (await client.request('/api/admin/users')).json()).users.find(user => user.id === account.id);
  assert.equal(user.registrationIp, registeredIp); assert.equal(user.lastIp, '203.0.113.88');
});
test('deletes a user, avatar, all conversion files and sessions, while protecting the current administrator', async () => {
  const credentials = { username: 'delete-visitor', password: 'Delete-visitor-password-123' };
  const registered = await client.json('/api/auth/register', credentials); const account = (await registered.json()).user;
  const oldCookie = client.cookie;
  const avatar = new FormData(); avatar.append('avatar', new Blob([image]), 'avatar.png');
  assert.equal((await client.request('/api/account/avatar', { method: 'POST', body: avatar })).status, 200);
  const started = await client.upload(image, 'delete-original.png', 'jpg'); const job = await client.wait((await started.json()).id); assert.equal(job.status, 'done');
  const row = JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8')).find(row => row.id === job.id);
  await ownerLogin();
  assert.equal((await client.request(`/api/admin/files/${job.id}/preview?asset=original`)).status, 200);
  assert.equal((await client.request(`/api/admin/users/${adminId}`, { method: 'DELETE' })).status, 400);
  assert.equal((await client.request(`/api/admin/users/${account.id}`, { method: 'DELETE' })).status, 204);
  for (const file of [path.join(directory, 'uploads', row.inputFileName), path.join(directory, 'jobs', job.id), path.join(directory, 'previews', job.id), path.join(directory, 'accounts/avatars', `${account.id}.webp`)]) await assert.rejects(access(file));
  assert.equal((await client.request(`/api/admin/files/${job.id}/download?asset=original`)).status, 404);
  assert.equal((await client.request('/api/jobs', { headers: { Cookie: oldCookie } })).status, 401);
  assert.equal((await client.json('/api/auth/login', credentials)).status, 401);
  const state = JSON.parse(await readFile(path.join(directory, 'accounts/users.json'), 'utf8')); assert.ok(!state.users.some(user => user.id === account.id));
  const usage = JSON.parse(await readFile(path.join(directory, 'upload-usage.json'), 'utf8')); assert.ok(Object.values(usage.days).every(day => !Object.hasOwn(day, account.id)));
});
test('stops an unfinished upload when its user is deleted and leaves no new job or temporary file', async () => {
  const registered = await client.json('/api/auth/register', { username: 'uploading-visitor', password: 'Uploading-security-password-123' }); const user = (await registered.json()).user;
  const cookie = client.cookie;
  const boundary = `test-${randomUUID()}`;
  const upload = httpRequest(`${client.base}/api/jobs`, { method: 'POST', headers: { Cookie: cookie, 'X-Forma-Request': '1', 'Content-Type': `multipart/form-data; boundary=${boundary}` } });
  upload.on('error', () => {}); upload.on('response', response => response.resume());
  try {
    upload.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="unfinished.png"\r\nContent-Type: image/png\r\n\r\n`);
    upload.write(Buffer.alloc(1024 ** 2));
    for (let i = 0; i < 100 && !(await readdir(path.join(directory, 'uploads'))).length; i++) await new Promise(resolve => setTimeout(resolve, 20));
    await ownerLogin();
    assert.equal((await client.request(`/api/admin/users/${user.id}`, { method: 'DELETE' })).status, 204);
    assert.deepEqual(await readdir(path.join(directory, 'uploads')), []);
    assert.ok(!JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8')).some(job => job.ownerId === user.id));
  } finally { upload.destroy(); }
});
