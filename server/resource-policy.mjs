import { lstat, readdir, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { MAX_FILE_SIZE } from '../shared/formats.js';

const execute = promisify(execFile);
export const RESOURCE_LIMITS = Object.freeze({
  outputBytes: MAX_FILE_SIZE,
  jobBytes: 300 * 1024 ** 2,
  previewBytes: 256 * 1024 ** 2,
  residentBytes: 1536 * 1024 ** 2,
  storedBytes: 4 * 1024 ** 3,
  freeBytes: 512 * 1024 ** 2,
  videoPixels: 4096 * 4096,
  durationSeconds: 4 * 3600,
});
export const resourceError = message => Object.assign(new Error(message), { code: 'RESOURCE_LIMIT', status: 413 });

export async function measureDirectory(directory, { maxFileBytes = Infinity, maxBytes = Infinity, maxEntries = 2048, skipSymbolicLinks = false } = {}) {
  let entries = 0, bytes = 0;
  async function visit(file) {
    let info;
    try { info = await lstat(file); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (++entries > maxEntries) throw resourceError('转换目录包含异常文件或文件数量过多，已停止处理。');
    if (info.isSymbolicLink()) {
      if (skipSymbolicLinks) return;
      throw resourceError('转换目录包含异常文件或文件数量过多，已停止处理。');
    }
    if (info.isFile()) {
      if (info.size > maxFileBytes) throw resourceError('输出文件超过 150 MB 安全上限，请降低品质或选择压缩格式。');
      bytes += info.size;
      if (bytes > maxBytes) throw resourceError('转换临时文件超过安全上限，请拆分文件或降低清晰度。');
    } else if (info.isDirectory()) for (const name of await readdir(file)) await visit(path.join(file, name));
  }
  await visit(directory); return bytes;
}

// Reservations deliberately include their on-disk bytes until release: conservative under concurrency.
export function createWorkspaceQuota(directory, { maxBytes = RESOURCE_LIMITS.storedBytes, minFreeBytes = RESOURCE_LIMITS.freeBytes } = {}) {
  const reservations = new Map(); let operations = Promise.resolve();
  return {
    reserve(bytes) {
      const result = operations.then(async () => {
        const stored = (await Promise.all(['uploads', 'jobs', 'previews'].map(name => measureDirectory(path.join(directory, name), { maxEntries: 50000, skipSymbolicLinks: true })))).reduce((a, b) => a + b, 0);
        const reserved = [...reservations.values()].reduce((a, b) => a + b, 0);
        const disk = await statfs(directory);
        if (stored + reserved + bytes > maxBytes || disk.bavail * disk.bsize - reserved - bytes < minFreeBytes) throw Object.assign(new Error('服务存储空间暂时不足，请稍后再试。'), { code: 'STORAGE_BUSY', status: 503 });
        const token = Symbol('disk-reservation'); reservations.set(token, bytes); return token;
      });
      operations = result.catch(() => {}); return result;
    },
    release(token) { reservations.delete(token); },
  };
}

export function stopWorker(worker, signal = 'SIGTERM') {
  if (!worker || !Number.isSafeInteger(worker.pid)) return;
  try {
    // A crashed Node worker can leave its native child alive in the same group.
    if (process.platform !== 'win32') process.kill(-worker.pid, signal);
    else if (worker.exitCode === null && !worker.signalCode) worker.kill(signal);
  } catch (error) { if (error.code !== 'ESRCH' && worker.exitCode === null) worker.kill(signal); }
}

export function watchResources({ directory, pids, onLimit, maxFileBytes = RESOURCE_LIMITS.outputBytes, maxBytes = RESOURCE_LIMITS.jobBytes, maxResidentBytes = RESOURCE_LIMITS.residentBytes, intervalMs = 100 }) {
  let checking = false, stopped = false, nextMemory = 0;
  async function check() {
    if (checking || stopped) return;
    checking = true;
    try {
      await measureDirectory(directory, { maxFileBytes, maxBytes });
      if (Date.now() >= nextMemory && process.platform !== 'win32') {
        nextMemory = Date.now() + 500;
        const ids = pids().filter(id => Number.isSafeInteger(id) && id > 0);
        if (ids.length) {
          let output = '';
          try { output = (await execute('ps', ['-o', 'rss=', '-p', ids.join(',')], { timeout: 1000, maxBuffer: 4096 })).stdout; }
          catch (error) { if (error.code !== 1) throw error; }
          const resident = output.trim().split(/\s+/).filter(Boolean).reduce((total, value) => total + Number(value) * 1024, 0);
          if (resident > maxResidentBytes) throw resourceError('解码内存超过安全上限，已停止处理，请降低分辨率或拆分文件。');
        }
      }
    } catch (error) {
      if (!stopped) { stopped = true; clearInterval(timer); onLimit(error); }
    } finally { checking = false; }
  }
  const timer = setInterval(() => { void check(); }, intervalMs); timer.unref();
  return { stop() { stopped = true; clearInterval(timer); }, check: () => measureDirectory(directory, { maxFileBytes, maxBytes }) };
}
