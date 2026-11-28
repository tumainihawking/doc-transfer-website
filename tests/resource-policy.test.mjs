import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, stat, symlink, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT } from './helpers.mjs';
import { measureDirectory, createWorkspaceQuota, watchResources, stopWorker } from '../server/resource-policy.mjs';
import { limitedWorker } from '../server/limited-worker.mjs';
import { createHashBudget, createLoginBudget } from '../server/auth-limits.mjs';

async function workspace(t) {
  const folder = path.join(ROOT, '.runtime/testing', randomUUID());
  await mkdir(folder, { recursive: true }); t.after(() => rm(folder, { recursive: true, force: true })); return folder;
}

test('checks individual and aggregate decoded sizes and refuses symbolic links', async t => {
  const folder = await workspace(t);
  await writeFile(path.join(folder, 'one'), Buffer.alloc(64));
  await writeFile(path.join(folder, 'two'), Buffer.alloc(64));
  assert.equal(await measureDirectory(folder), 128);
  await assert.rejects(measureDirectory(folder, { maxFileBytes: 63 }), { code: 'RESOURCE_LIMIT' });
  await assert.rejects(measureDirectory(folder, { maxBytes: 127 }), { code: 'RESOURCE_LIMIT' });
  await symlink(path.join(folder, 'one'), path.join(folder, 'link'));
  await assert.rejects(measureDirectory(folder), { code: 'RESOURCE_LIMIT' });
});

test('reserves shared disk capacity atomically across uploads, results and previews', async t => {
  const folder = await workspace(t); await mkdir(path.join(folder, 'uploads'));
  await writeFile(path.join(folder, 'uploads/existing'), Buffer.alloc(20));
  const quota = createWorkspaceQuota(folder, { maxBytes: 100, minFreeBytes: 0 });
  const reservations = await Promise.allSettled([quota.reserve(60), quota.reserve(60)]);
  assert.equal(reservations.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(reservations.find(item => item.status === 'rejected').reason.code, 'STORAGE_BUSY');
  quota.release(reservations.find(item => item.status === 'fulfilled').value);
  const token = await quota.reserve(80); quota.release(token);
  const fullDisk = createWorkspaceQuota(folder, { minFreeBytes: Number.MAX_SAFE_INTEGER });
  await assert.rejects(fullDisk.reserve(1), { code: 'STORAGE_BUSY' });
});

test('kernel file-size limit is inherited by a native child and never returns an oversized file', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const folder = await workspace(t), file = path.join(folder, 'output.bin'), script = path.join(folder, 'writer.mjs');
  await writeFile(script, `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(file)}, Buffer.alloc(256 * 1024))`)}], {stdio:'ignore'});
child.on('close', (code, signal) => process.exit(code || (signal ? 1 : 0)));
`);
  const worker = limitedWorker(script, { cwd: ROOT, maxFileBytes: 64 * 1024 });
  const [code, signal] = await once(worker, 'close');
  assert.ok(code !== 0 || signal); assert.ok((await stat(file)).size <= 64 * 1024);
});

test('disk and native resident-memory watchdogs stop work on resource violations', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const keepAlive = setInterval(() => {}, 1000); t.after(() => clearInterval(keepAlive));
  const folder = await workspace(t);
  const diskFailure = new Promise(resolve => {
    const monitor = watchResources({ directory: folder, pids: () => [], maxBytes: 8, intervalMs: 10, onLimit: error => { monitor.stop(); resolve(error); } });
    t.after(() => monitor.stop());
  });
  await writeFile(path.join(folder, 'growing'), Buffer.alloc(9));
  assert.equal((await diskFailure).code, 'RESOURCE_LIMIT');
  const memoryFailure = await new Promise(resolve => {
    const monitor = watchResources({ directory: folder, pids: () => [process.pid], maxResidentBytes: 1, intervalMs: 10, onLimit: error => { monitor.stop(); resolve(error); } });
    t.after(() => monitor.stop());
  });
  assert.match(memoryFailure.message, /内存/);
});

test('cancelling a worker terminates its native descendant process too', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const folder = await workspace(t), script = path.join(folder, 'parent.mjs');
  await writeFile(script, `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'});
process.send({pid:child.pid}); setInterval(()=>{},1000);
`);
  const worker = limitedWorker(script, { cwd: ROOT });
  t.after(() => stopWorker(worker, 'SIGKILL'));
  const [message] = await once(worker, 'message');
  const closed = once(worker, 'close'); stopWorker(worker, 'SIGKILL'); await closed;
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(message.pid, 0); await delay(20); } catch (error) { assert.equal(error.code, 'ESRCH'); alive = false; }
  }
  assert.equal(alive, false, 'native conversion process survived cancellation');
});

test('native descendants can still be terminated after their worker has crashed', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const folder = await workspace(t), script = path.join(folder, 'crash.mjs');
  await writeFile(script, `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'});
process.send({pid:child.pid}, () => process.exit(1));
`);
  const worker = limitedWorker(script, { cwd: ROOT }); t.after(() => stopWorker(worker, 'SIGKILL'));
  const closed = once(worker, 'close'), [message] = await once(worker, 'message'); await closed;
  assert.equal(worker.exitCode, 1); stopWorker(worker, 'SIGKILL');
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(message.pid, 0); await delay(20); } catch (error) { assert.equal(error.code, 'ESRCH'); alive = false; }
  }
  assert.equal(alive, false, 'native conversion process survived a worker crash');
});

test('reserves login attempts before password hashing, across names, and bounds peer storage', () => {
  const reserve = createLoginBudget({ maxEntries: 2 });
  const one = reserve('one', 0), two = reserve('one', 0);
  assert.throws(() => reserve('one', 0), { status: 429 }); one(); two();
  for (let i = 2; i < 20; i++) reserve('one', 0)();
  assert.throws(() => reserve('one', 0), { status: 429 });
  reserve('two', 0)(); assert.throws(() => reserve('three', 0), { status: 429 });
  reserve('three', 60001)(); reserve('one', 60001)();
});

test('password hashing has no unbounded pending queue and releases capacity after errors', async () => {
  const run = createHashBudget(1); let finish;
  const working = run(() => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(run(() => Promise.resolve()), { status: 503 }); finish(); await working;
  await assert.rejects(run(() => { throw new Error('test failure'); }), /test failure/);
  assert.equal(await run(() => 42), 42);
});
