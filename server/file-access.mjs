import { lstat, realpath, readdir, readFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { limitedWorker } from './limited-worker.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DEFAULT_OPTIONS, FORMATS, formatFromName } from '../shared/formats.js';
import { writeJson } from './storage.mjs';
import { RESOURCE_LIMITS, watchResources, stopWorker, measureDirectory } from './resource-policy.mjs';

const missing = () => Object.assign(new Error('文件已删除、过期或不可访问。'), { status: 404 });
const safeId = value => /^(?:[a-f0-9-]{36}|loose-(?:upload|job)-[a-f0-9-]{16,64})$/i.test(value);
const media = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  ogg: 'audio/ogg', opus: 'audio/ogg', aiff: 'audio/aiff', wma: 'audio/x-ms-wma',
  m4b: 'audio/mp4', caf: 'audio/x-caf', ac3: 'audio/ac3', wv: 'audio/wavpack',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', mpg: 'video/mpeg', ts: 'video/mp2t', '3gp': 'video/3gpp' };

export async function createFileAccess({ root, directory, jobs, jobStore, ttl, activePaths, quota }) {
  const previewsDirectory = path.join(directory, 'previews');
  await mkdir(previewsDirectory, { recursive: true, mode: 0o700 });
  const tasks = new Map(); const queue = []; const invalidated = new Map();
  let running = 0;
  const expired = job => job.finishedAt && job.finishedAt + ttl <= Date.now();

  async function assetRecord(id, version, name, file, parent, knownSource) {
    try {
      const info = await lstat(file); if (!info.isFile() || info.isSymbolicLink()) return null;
      const canonical = await realpath(file); const base = await realpath(parent);
      if (!canonical.startsWith(`${base}${path.sep}`)) return null;
      const source = knownSource || formatFromName(name)?.id || path.extname(name).slice(1).toLowerCase();
      const kind = ['pdf', 'txt', 'md'].includes(source) ? 'pdf' : FORMATS.find(format => format.id === source)?.category === 'image' ? 'image'
        : media[source]?.startsWith('audio/') ? 'audio' : media[source]?.startsWith('video/') ? 'video' : 'download';
      const url = `/api/admin/files/${encodeURIComponent(id)}`;
      const query = `asset=${encodeURIComponent(version)}`;
      return { id: version, name, size: info.size, preview: kind, downloadUrl: `${url}/download?${query}`,
        ...(kind === 'audio' || kind === 'video' ? { contentUrl: `${url}/content?${query}` } : {}),
        ...(kind === 'image' || kind === 'pdf' ? { previewUrl: `${url}/preview?${query}` } : {}),
        file: canonical, source, mime: media[source] || 'application/octet-stream' };
    } catch (error) { if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null; throw error; }
  }
  async function describe(id) {
    if (!safeId(id) || invalidated.has(id)) throw missing();
    const job = jobs.get(id);
    const assets = [];
    let expiresAt;
    if (job) {
      if (expired(job) || job.status === 'cancelled' || job.status === 'error' || job.pendingError) throw missing();
      expiresAt = job.finishedAt ? job.finishedAt + ttl : null;
      assets.push(await assetRecord(id, 'original', job.name, job.inputPath, path.join(directory, 'uploads'), job.source));
      if (job.status === 'done' && job.resultPath) assets.push(await assetRecord(id, 'result', job.resultName, job.resultPath, path.join(directory, 'jobs'), null));
    } else {
      const row = (await jobStore.looseFiles(activePaths())).find(file => file.id === id);
      if (!row || row.createdAt + ttl <= Date.now()) throw missing();
      expiresAt = row.createdAt + ttl;
      const match = id.match(/^loose-(upload|job)-(.+)$/);
      const parent = path.join(directory, match[1] === 'upload' ? 'uploads' : 'jobs');
      const item = path.join(parent, match[2]);
      if (match[1] === 'upload') assets.push(await assetRecord(id, 'original', '历史上传文件', item, parent, 'unknown'));
      else {
        const info = await lstat(item); if (!info.isDirectory() || info.isSymbolicLink()) throw missing();
        for (const name of await readdir(item)) {
          if (name.startsWith('.')) continue;
          assets.push(await assetRecord(id, `stored-${name}`, name, path.join(item, name), parent, null));
        }
      }
    }
    return { id, expiresAt, assets: assets.filter(Boolean) };
  }
  const publicDescription = record => ({ ...record, assets: record.assets.map(({ file, source, mime, ...asset }) => asset) });
  async function getAsset(id, version) {
    const record = await describe(id); const asset = record.assets.find(item => item.id === version);
    if (!asset) throw missing(); return asset;
  }
  async function pump() {
    if (running || !queue.length) return;
    const task = queue.shift(); running++;
    let reservation, monitor;
    try {
      reservation = await quota?.reserve(RESOURCE_LIMITS.previewBytes);
      await mkdir(task.folder, { recursive: true, mode: 0o700 });
      if (task.cancelled) throw missing();
      const cached = [];
      for (const name of await readdir(task.folder)) {
        if (!name.endsWith('.png')) continue;
        const file = path.join(task.folder, name), info = await lstat(file);
        cached.push({ file, size: info.size, time: info.mtimeMs });
      }
      let cachedBytes = cached.reduce((sum, file) => sum + file.size, 0);
      for (const file of cached.sort((a, b) => a.time - b.time)) {
        if (cachedBytes <= 32 * 1024 ** 2) break;
        await rm(file.file, { force: true }); await rm(`${file.file}.json`, { force: true }); cachedBytes -= file.size;
      }
      const result = await new Promise((resolve, reject) => {
        const worker = limitedWorker(path.join(root, 'server/worker.mjs'), { cwd: root, heap: 512 });
        task.worker = worker;
        let output, failure;
        monitor = watchResources({ directory: task.folder, maxBytes: RESOURCE_LIMITS.previewBytes, pids: () => [worker.pid, task.childPid], onLimit: error => { failure = error; stopWorker(worker, 'SIGKILL'); } });
        worker.stderr.on('data', () => {});
        const timer = setTimeout(() => { failure = new Error('预览生成超时，请下载文件查看。'); stopWorker(worker); }, 15000);
        const force = setTimeout(() => stopWorker(worker, 'SIGKILL'), 18000); force.unref();
        worker.on('message', message => { if (message.type === 'child-process') task.childPid = message.pid; else if (message.type === 'done') output = message; else if (message.type === 'error') failure = new Error(message.error); });
        worker.once('error', error => { failure = error; });
        worker.once('close', (code, signal) => {
          clearTimeout(timer); clearTimeout(force); monitor.stop(); stopWorker(worker, 'SIGKILL');
          if (task.cancelled) reject(missing());
          else if (failure || !output || code !== 0 || signal) reject(failure || new Error('无法生成预览，请下载文件查看。'));
          else resolve(output);
        });
        worker.send({ kind: 'preview', source: task.asset.source, target: 'png', inputPath: task.asset.file,
          directory: task.folder, name: task.basename, previewPage: task.page, options: { ...DEFAULT_OPTIONS } });
      });
      if (task.cancelled) throw missing();
      await measureDirectory(task.folder, { maxFileBytes: RESOURCE_LIMITS.outputBytes, maxBytes: RESOURCE_LIMITS.previewBytes });
      const info = await lstat(result.path);
      if (result.path !== task.file || !info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 ** 2) throw new Error('预览未通过安全检查，请下载文件查看。');
      const output = { file: result.path, pageCount: result.pageCount || 1 };
      await writeJson(`${task.file}.json`, { pageCount: output.pageCount }); task.resolve(output);
    } catch (error) { await rm(task.file, { force: true }).catch(() => {}); task.reject(error); }
    finally { monitor?.stop(); quota?.release(reservation); tasks.delete(task.key); running--; task.stopped(); void pump(); }
  }
  async function preview(id, asset, page) {
    if (!['image', 'pdf'].includes(asset.preview)) throw Object.assign(new Error('此格式请下载后查看。'), { status: 415 });
    if (!Number.isInteger(page) || page < 1 || page > 1000000 || asset.preview === 'image' && page !== 1) throw Object.assign(new Error('页码无效。'), { status: 400 });
    const basename = `${createHash('sha256').update(asset.id).digest('hex').slice(0, 18)}-${page}`;
    const folder = path.join(previewsDirectory, id); const file = path.join(folder, `${basename}.png`);
    if (existsSync(file) && existsSync(`${file}.json`)) {
      const metadata = JSON.parse(await readFile(`${file}.json`, 'utf8')); return { file, pageCount: metadata.pageCount };
    }
    const key = `${id}:${asset.id}:${page}`;
    if (tasks.has(key)) return tasks.get(key).promise;
    if (tasks.size >= 8) throw Object.assign(new Error('预览繁忙，请稍后重试。'), { status: 429 });
    const task = { id, key, folder, file, basename, asset, page };
    task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
    task.done = new Promise(resolve => { task.stopped = resolve; });
    tasks.set(key, task); queue.push(task); void pump(); return task.promise;
  }
  async function cancel(id) {
    if (!safeId(id)) return;
    invalidated.set(id, Date.now());
    const pending = [...tasks.values()].filter(task => task.id === id);
    for (const task of pending) {
      task.cancelled = true;
      const index = queue.indexOf(task);
      if (index >= 0) { queue.splice(index, 1); tasks.delete(task.key); task.reject(missing()); task.stopped(); }
      else stopWorker(task.worker);
    }
    await Promise.all(pending.map(task => task.done));
    await rm(path.join(previewsDirectory, id), { recursive: true, force: true });
  }
  async function prune() {
    const loose = new Set((await jobStore.looseFiles(activePaths())).filter(file => file.createdAt + ttl > Date.now()).map(file => file.id));
    for (const id of await readdir(previewsDirectory)) {
      const job = jobs.get(id);
      if (job && !expired(job) && job.status !== 'cancelled' || loose.has(id)) continue;
      await cancel(id);
    }
    for (const [id, time] of invalidated) if (time + ttl < Date.now()) invalidated.delete(id);
  }
  function close() { for (const task of tasks.values()) { task.cancelled = true; stopWorker(task.worker); } }
  return { describe, publicDescription, getAsset, preview, cancel, prune, close };
}
