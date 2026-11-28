import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fixturePeer = 0;
const nextPeer = () => { const number = ++fixturePeer; return `198.18.${Math.floor(number / 250)}.${number % 250 + 1}`; };
export async function createClient(port = 3292, options = {}) {
  const directory = options.directory || path.join(ROOT, '.runtime/testing', randomUUID());
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), HANTRANS_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`Server failed: ${logs}`);
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch { /* wait for the child */ }
    await delay(100);
  }
  if (!ready) { child.kill('SIGTERM'); throw new Error(`Server timed out: ${logs}`); }
  const cookies = new Map();
  const client = {
    child, base, directory,
    peer: options.peer || nextPeer(),
    credentials: { username: `test-${randomUUID().slice(0, 8)}`, password: `Test-${randomBytes(16).toString('hex')}` },
    get cookie() { return [...cookies].map(([key, value]) => `${key}=${value}`).join('; '); },
    async request(route, init = {}) {
      const response = await fetch(`${base}${route}`, { ...init, headers: { Cookie: this.cookie, 'X-Forma-Request': '1', 'X-Forwarded-For': this.peer, ...init.headers } });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';'); const separator = pair.indexOf('=');
        cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
      return response;
    },
    async json(route, body, method = 'POST') {
      // Provision independent fixture visitors. Security tests use request() with an explicit peer instead.
      if (route === '/api/auth/register' && !body.verification) {
        this.peer = nextPeer();
        body = { ...body, verification: await this.registrationProof() };
      }
      return this.request(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    },
    async registrationProof(headers = {}) {
      const response = await this.request('/api/auth/registration-challenge', { headers });
      if (!response.ok) throw new Error(`Challenge failed: ${response.status}`);
      const challenge = await response.json();
      let proof = 0;
      for (;; proof++) { const hash = createHash('sha256').update(`${challenge.nonce}:${proof}`).digest(); if (hash[0] === 0 && hash[1] === 0) break; }
      await delay(Math.max(0, challenge.notBefore - Date.now()) + 5);
      return { id: challenge.id, proof };
    },
    async upload(file, name, target, settings = {}) {
      const data = Buffer.isBuffer(file) ? file : await readFile(file);
      const form = new FormData(); form.append('file', new Blob([data]), name); form.append('target', target); form.append('options', JSON.stringify(settings));
      return this.request('/api/jobs', { method: 'POST', body: form });
    },
    async wait(id) {
      for (let i = 0; i < 600; i++) {
        const response = await this.request(`/api/jobs/${id}`); const job = await response.json();
        if (!response.ok) throw new Error(job.error);
        if (['done', 'error', 'cancelled'].includes(job.status)) return job;
        await delay(100);
      }
      throw new Error('Conversion timed out');
    },
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    },
  };
  if (options.authenticate !== false) {
    const response = await client.json('/api/auth/register', client.credentials);
    if (!response.ok) { await client.stop(); throw new Error('Test account setup failed'); }
  }
  return client;
}
