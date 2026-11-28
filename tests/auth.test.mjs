import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createClient } from './helpers.mjs';

let client;
let image;
before(async () => {
  client = await createClient(3295, { authenticate: false });
  image = await sharp({ create: { width: 100, height: 60, channels: 3, background: '#B7E5F3' } }).png().toBuffer();
});
after(async () => { await client?.stop(); });

test('requires a real login for conversion and account APIs', async () => {
  assert.equal((await client.request('/api/jobs')).status, 401);
  assert.equal((await client.json('/api/account', { username: 'newname' }, 'PATCH')).status, 401);
  const state = await (await client.request('/api/auth/session')).json();
  assert.equal(state.user, null); assert.equal(state.hasAccounts, false);
});
test('creates a persisted account and stores a salted password hash', async () => {
  const response = await client.json('/api/auth/register', client.credentials);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.user.username, client.credentials.username);
  assert.ok(!('credentials' in body.user));
  assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(response.headers.get('set-cookie'), /SameSite=Strict/i);
  const persisted = await readFile(path.join(client.directory, 'accounts/users.json'), 'utf8');
  assert.ok(!persisted.includes(client.credentials.password));
  assert.equal(JSON.parse(persisted).users[0].credentials.algorithm, 'scrypt');
  assert.equal((await client.request('/api/jobs')).status, 200);
});
test('rejects duplicate users and wrong passwords; logs out and signs back in', async () => {
  assert.equal((await client.json('/api/auth/register', client.credentials)).status, 400);
  const oldCookie = client.cookie;
  assert.equal((await client.json('/api/auth/logout', {})).status, 204);
  assert.equal((await fetch(`${client.base}/api/jobs`, { headers: { Cookie: oldCookie } })).status, 401);
  assert.equal((await client.json('/api/auth/login', { ...client.credentials, password: 'incorrect-password' })).status, 401);
  assert.equal((await client.json('/api/auth/login', client.credentials)).status, 200);
});
test('saves username and appearance settings and rejects invalid theme data', async () => {
  const response = await client.json('/api/account', { username: 'Han Test' }, 'PATCH');
  assert.equal(response.status, 200); client.credentials.username = 'Han Test';
  const preferences = { appearance: 'dark', tone: 'violet', reduceMotion: true, sidebarCollapsed: true };
  const saved = await client.json('/api/account/preferences', preferences, 'PATCH');
  assert.equal(saved.status, 200);
  for (const [key, value] of Object.entries(preferences)) assert.equal((await saved.clone().json()).user.preferences[key], value);
  assert.equal((await client.json('/api/account/preferences', { accent: 'url(javascript:x)' }, 'PATCH')).status, 400);
  assert.equal((await client.json('/api/account/preferences', { unknown: true }, 'PATCH')).status, 400);
  const current = await (await client.request('/api/auth/session')).json();
  assert.equal(current.user.username, 'Han Test'); assert.equal(current.user.preferences.tone, 'violet');
});
test('uploads an image avatar, normalizes it, and removes it', async () => {
  const form = new FormData(); form.append('avatar', new Blob([image]), 'avatar.png');
  const response = await client.request('/api/account/avatar', { method: 'POST', body: form });
  assert.equal(response.status, 200);
  const user = (await response.json()).user;
  const download = await client.request(user.avatarUrl);
  const metadata = await sharp(Buffer.from(await download.arrayBuffer())).metadata();
  assert.equal(metadata.width, 256); assert.equal(metadata.height, 256); assert.equal(metadata.format, 'webp');
  assert.equal((await fetch(`${client.base}${user.avatarUrl}`)).status, 401);
  const bad = new FormData(); bad.append('avatar', new Blob(['not an image']), 'fake.png');
  assert.equal((await client.request('/api/account/avatar', { method: 'POST', body: bad })).status, 400);
  const removed = await client.request('/api/account/avatar', { method: 'DELETE' });
  assert.equal((await removed.json()).user.avatarUrl, null);
});
test('requires the old password, changes the password, and invalidates other sessions', async () => {
  const other = await fetch(`${client.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forma-Request': '1' }, body: JSON.stringify(client.credentials) });
  const cookie = other.headers.get('set-cookie').split(';')[0];
  assert.equal((await client.json('/api/account/password', { currentPassword: 'wrong-password', newPassword: 'replacement-password-123' })).status, 400);
  const changed = await client.json('/api/account/password', { currentPassword: client.credentials.password, newPassword: 'replacement-password-123' });
  assert.equal(changed.status, 200);
  assert.equal((await fetch(`${client.base}/api/jobs`, { headers: { Cookie: cookie } })).status, 401);
  await client.json('/api/auth/logout', {});
  assert.equal((await client.json('/api/auth/login', client.credentials)).status, 401);
  client.credentials.password = 'replacement-password-123';
  assert.equal((await client.json('/api/auth/login', client.credentials)).status, 200);
});
test('keeps account data after a service restart and requires a new session', async () => {
  const directory = client.directory;
  const credentials = { ...client.credentials };
  await client.stop();
  client = await createClient(3295, { directory, authenticate: false });
  assert.equal((await (await client.request('/api/auth/session')).json()).hasAccounts, true);
  assert.equal((await client.json('/api/auth/login', credentials)).status, 200);
  const session = await (await client.request('/api/auth/session')).json();
  assert.equal(session.user.preferences.tone, 'violet');
});
