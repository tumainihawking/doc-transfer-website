import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, access, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import sharp from 'sharp';
import { createClient, ROOT } from './helpers.mjs';
import { usageDay } from '../server/storage.mjs';

const run = promisify(execFile);
const owner = { username: 'admin', password: 'Owner-test-password-123' };
const friend = { username: 'friend', password: 'Friend-test-password-123' };
let client, directory, png, friendCookie, friendId, retainedId;
async function loginFriend() {
  const response = await fetch(`${client.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forma-Request': '1' }, body: JSON.stringify(friend) });
  assert.equal(response.status, 200); friendCookie = response.headers.get('set-cookie').split(';')[0];
}
const asFriend = (route, init = {}) => fetch(`${client.base}${route}`, { ...init, headers: { Cookie: friendCookie, 'X-Forma-Request': '1', ...init.headers } });
const friendJson = (route, body) => asFriend(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function friendUpload() {
  const form = new FormData(); form.append('file', new Blob([png]), 'friend-private.png'); form.append('target', 'jpg'); form.append('options', '{}');
  return asFriend('/api/jobs', { method: 'POST', body: form });
}
async function waitFriend(id) {
  for (let i = 0; i < 100; i++) {
    const job = await (await asFriend(`/api/jobs/${id}`)).json();
    if (['done', 'error'].includes(job.status)) { assert.equal(job.status, 'done', job.error); return job; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Friend conversion timed out');
}
async function restart() {
  await client.stop(); client = await createClient(3296, { directory, authenticate: false });
  assert.equal((await client.json('/api/auth/login', owner)).status, 200); await loginFriend();
}
before(async () => {
  client = await createClient(3296, { authenticate: false }); directory = client.directory;
  png = await sharp({ create: { width: 65, height: 45, channels: 3, background: '#B7E5F3' } }).png().toBuffer();
  const response = await client.json('/api/auth/register', { ...owner, role: 'admin' });
  assert.equal((await response.json()).user.role, 'user', 'public registration must never grant administrator rights');
  const registration = await client.json('/api/auth/register', friend); friendId = (await registration.json()).user.id;
  await client.stop();
  await run(process.execPath, ['scripts/manage-admin.mjs', owner.username], { cwd: ROOT, env: { ...process.env, HANTRANS_DATA_DIR: directory, PORT: '3296' } });
  client = await createClient(3296, { directory, authenticate: false });
  assert.equal((await client.json('/api/auth/login', owner)).status, 200); await loginFriend();
});
after(async () => { await client?.stop(); });

test('protects every administrator endpoint from visitors and ordinary accounts', async () => {
  for (const route of ['/api/admin/users', '/api/admin/files']) {
    assert.equal((await fetch(client.base + route)).status, 401);
    assert.equal((await asFriend(route)).status, 403);
  }
  assert.equal((await friendJson(`/api/admin/users/${friendId}/password`, { newPassword: 'Escalation-password' })).status, 403);
  assert.equal((await asFriend(`/api/admin/users/${friendId}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"disabled":false}' })).status, 403);
  assert.equal((await asFriend('/api/admin/files/anything', { method: 'DELETE' })).status, 403);
  const body = await (await client.request('/api/admin/users')).json();
  assert.equal(body.users.find(user => user.username === 'admin').role, 'admin');
  assert.ok(!JSON.stringify(body).includes('credentials'));
});
test('tracks online presence across tabs and drops it after both pages leave', async () => {
  for (const tabId of ['test-tab-one', 'test-tab-two']) assert.equal((await friendJson('/api/account/presence', { tabId, active: true })).status, 204);
  const online = async () => (await (await client.request('/api/admin/users')).json()).users.find(user => user.id === friendId).online;
  assert.equal(await online(), true);
  await friendJson('/api/account/presence', { tabId: 'test-tab-one', active: false }); assert.equal(await online(), true);
  await friendJson('/api/account/presence', { tabId: 'test-tab-two', active: false }); assert.equal(await online(), false);
});
test('disables and reenables an account while protecting the current administrator', async () => {
  const users = (await (await client.request('/api/admin/users')).json()).users;
  const ownerId = users.find(user => user.username === 'admin').id;
  assert.equal((await client.json(`/api/admin/users/${ownerId}/status`, { disabled: true }, 'PATCH')).status, 400);
  assert.equal((await client.json(`/api/admin/users/${friendId}/status`, { disabled: true }, 'PATCH')).status, 200);
  assert.equal((await asFriend('/api/jobs')).status, 401);
  const login = await friendJson('/api/auth/login', friend); assert.equal(login.status, 403);
  assert.equal((await client.json(`/api/admin/users/${friendId}/status`, { disabled: false }, 'PATCH')).status, 200);
  await loginFriend();
});
test('resets another user password and revokes their old sessions', async () => {
  assert.equal((await client.json(`/api/admin/users/${friendId}/password`, { newPassword: 'short' })).status, 400);
  const next = 'Reset-friend-password-456';
  assert.equal((await client.json(`/api/admin/users/${friendId}/password`, { newPassword: next })).status, 204);
  assert.equal((await asFriend('/api/jobs')).status, 401);
  assert.equal((await friendJson('/api/auth/login', friend)).status, 401);
  friend.password = next; await loginFriend();
  assert.ok(!(await readFile(path.join(directory, 'accounts/users.json'), 'utf8')).includes(next));
});
test('deletes another user files from disk and immediately blocks old downloads without refunding usage', async () => {
  const response = await friendUpload(); assert.equal(response.status, 202);
  const job = await waitFriend((await response.json()).id);
  const files = (await (await client.request('/api/admin/files')).json()).files;
  const row = files.find(file => file.id === job.id); assert.equal(row.username, friend.username); assert.ok(row.storedBytes > 0);
  const usage = JSON.parse(await readFile(path.join(directory, 'upload-usage.json'), 'utf8'));
  assert.equal((await client.request(`/api/admin/files/${job.id}`, { method: 'DELETE' })).status, 204);
  await assert.rejects(access(path.join(directory, 'jobs', job.id)));
  assert.equal((await asFriend(`/api/jobs/${job.id}/download`)).status, 404);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'upload-usage.json'), 'utf8')), usage);
});
test('retains completed file ownership and daily usage across restarts', async () => {
  const response = await friendUpload(); retainedId = (await response.json()).id; await waitFriend(retainedId);
  // Wait for worker cleanup to persist the completed record.
  for (let i = 0; i < 100; i++) {
    const records = JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8'));
    if (records.some(job => job.id === retainedId && job.status === 'done')) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await restart();
  const users = (await (await client.request('/api/admin/users')).json()).users;
  assert.ok(users.find(user => user.id === friendId).todayBytes >= png.length * 2);
  assert.equal((await asFriend(`/api/jobs/${retainedId}/download`)).status, 200);
  assert.ok((await (await client.request('/api/admin/files')).json()).files.some(file => file.id === retainedId));
});
test('expires actual files after ten minutes while preserving accounts', async () => {
  await client.stop();
  const file = path.join(directory, 'jobs.json'); const records = JSON.parse(await readFile(file, 'utf8'));
  records.find(job => job.id === retainedId).finishedAt = Date.now() - 11 * 60000; await writeFile(file, JSON.stringify(records));
  await restart();
  const health = await (await client.request('/api/health')).json();
  assert.equal(health.retentionMinutes, 10); assert.equal(health.maxFileSize, 150 * 1024 ** 2);
  assert.equal(health.maxFiles, 10);
  assert.equal((await asFriend(`/api/jobs/${retainedId}/download`)).status, 404);
  await assert.rejects(access(path.join(directory, 'jobs', retainedId)));
  assert.equal((await (await client.request('/api/admin/users')).json()).users.length, 2);
});
test('manages leftover files and rejects path traversal without touching account data', async () => {
  const id = randomUUID(); await writeFile(path.join(directory, 'uploads', id), 'old-file');
  const files = (await (await client.request('/api/admin/files')).json()).files;
  const row = files.find(file => file.id === `loose-upload-${id}`); assert.ok(row);
  assert.equal((await client.request(`/api/admin/files/${encodeURIComponent('../../accounts/users.json')}`, { method: 'DELETE' })).status, 404);
  assert.equal((await client.request(`/api/admin/files/${row.id}`, { method: 'DELETE' })).status, 204);
  await assert.rejects(access(path.join(directory, 'uploads', id))); await access(path.join(directory, 'accounts/users.json'));
});
test('rejects a streamed file exceeding 150 MB and removes its temporary upload', async () => {
  const boundary = `test-${randomUUID()}`;
  const chunk = Buffer.alloc(1024 ** 2);
  async function* multipart() {
    yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="too-large.png"\r\nContent-Type: image/png\r\n\r\n`);
    for (let i = 0; i < 151; i++) yield chunk;
    yield Buffer.from(`\r\n--${boundary}--\r\n`);
  }
  const response = await asFriend('/api/jobs', { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: Readable.from(multipart()), duplex: 'half' });
  assert.equal(response.status, 413); assert.match((await response.json()).error, /150 MB/);
  assert.deepEqual(await readdir(path.join(directory, 'uploads')), []);
});
test('accepts exactly 150 MB, then immediately removes an invalid conversion and its original', async () => {
  const boundary = `boundary-${randomUUID()}`;
  const chunk = Buffer.alloc(1024 ** 2);
  async function* multipart() {
    yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="target"\r\n\r\njpg\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="boundary.png"\r\nContent-Type: image/png\r\n\r\n`);
    for (let i = 0; i < 150; i++) yield chunk;
    yield Buffer.from(`\r\n--${boundary}--\r\n`);
  }
  const response = await asFriend('/api/jobs', { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: Readable.from(multipart()), duplex: 'half' });
  assert.equal(response.status, 202); const initial = await response.json();
  let job;
  for (let i = 0; i < 200; i++) { job = await (await asFriend(`/api/jobs/${initial.id}`)).json(); if (job.status === 'error') break; await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.equal(job.status, 'error');
  const row = JSON.parse(await readFile(path.join(directory, 'jobs.json'), 'utf8')).find(row => row.id === job.id);
  assert.equal(row.inputSize, 150 * 1024 ** 2);
  await assert.rejects(access(path.join(directory, 'uploads', row.inputFileName)));
  await assert.rejects(access(path.join(directory, 'jobs', job.id)));
  assert.equal((await client.request(`/api/admin/files/${job.id}/download?asset=original`)).status, 404);
});
test('enforces a private per-user daily allowance on simultaneous uploads and after restart', async () => {
  await client.stop();
  const file = path.join(directory, 'upload-usage.json');
  const state = JSON.parse(await readFile(file, 'utf8')); const day = usageDay(Date.now());
  state.days[day][friendId] = 2 * 1024 ** 3 - Math.floor(png.length * 1.5); await writeFile(file, JSON.stringify(state));
  await restart();
  const responses = await Promise.all([friendUpload(), friendUpload()]);
  assert.deepEqual(responses.map(response => response.status).sort(), [202, 429]);
  const rejected = responses.find(response => response.status === 429); const message = JSON.stringify(await rejected.json());
  assert.ok(!/2\s*(GB|G)|2147483648|额度|每日/.test(message));
  await restart(); assert.equal((await friendUpload()).status, 429);
  assert.equal((await client.upload(png, 'owner.png', 'jpg')).status, 202, 'another user must have an independent allowance');
});
