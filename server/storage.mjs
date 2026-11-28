import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { MAX_FILE_SIZE } from '../shared/formats.js';

export async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export const usageDay = time => dayFormat.format(new Date(time));
export const uploadUnavailable = () => Object.assign(new Error('当前暂时无法继续上传，请稍后再试。'), { code: 'UPLOAD_UNAVAILABLE', status: 429 });

// This policy stays on the server; public responses do not expose the allowance.
export async function createUsage(file, { dailyLimit = 2 * 1024 ** 3, now = Date.now } = {}) {
  let state = { days: {} };
  try { state = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!state.days || typeof state.days !== 'object' || Array.isArray(state.days)) throw new Error('上传记录无法读取。');
  const pending = new Map();
  let writes = Promise.resolve();
  const used = (userId, day) => Number(state.days[day]?.[userId] || 0);
  function available(userId, day) {
    const reserved = [...pending.values()].filter(p => p.userId === userId && p.day === day).reduce((total, p) => total + p.bytes, 0);
    return dailyLimit - used(userId, day) - reserved;
  }
  return {
    todayBytes: userId => used(userId, usageDay(now())),
    check(userId) { if (available(userId, usageDay(now())) <= 0) throw uploadUnavailable(); },
    begin(userId) {
      const day = usageDay(now());
      if (available(userId, day) <= 0) throw uploadUnavailable();
      const token = randomUUID(); pending.set(token, { userId, day, bytes: 0 }); return token;
    },
    add(token, bytes) {
      const entry = pending.get(token);
      if (!entry || bytes > available(entry.userId, entry.day)) throw uploadUnavailable();
      entry.bytes += bytes;
    },
    removeUser(userId) {
      const result = writes.then(async () => {
        const next = structuredClone(state);
        for (const day of Object.values(next.days)) delete day[userId];
        await writeJson(file, next); state = next;
      });
      writes = result.catch(() => {}); return result;
    },
    finish(token) {
      const result = writes.then(async () => {
        const entry = pending.get(token); if (!entry) return;
        const next = structuredClone(state);
        next.days[entry.day] ||= {};
        next.days[entry.day][entry.userId] = used(entry.userId, entry.day) + entry.bytes;
        const days = Object.keys(next.days).sort();
        for (const day of days.slice(0, Math.max(0, days.length - 14))) delete next.days[day];
        await writeJson(file, next);
        state = next; pending.delete(token);
      });
      writes = result.catch(() => {});
      return result;
    },
  };
}

export function meteredStorage(directory, usage, quota) {
  const active = new Map();
  return {
    activePaths: () => new Set(active.keys()),
    async abortForRequest(req) {
      const entries = [...active.values()].filter(entry => entry.request === req);
      for (const entry of entries) entry.stop();
      await Promise.all(entries.map(entry => entry.done));
    },
    async abortForUser(userId) {
      const entries = [...active.values()].filter(entry => entry.userId === userId);
      for (const entry of entries) entry.stop();
      await Promise.all(entries.map(entry => entry.done));
    },
    _handleFile(req, file, callback) {
      let token;
      try { token = usage.begin(req.account.id); }
      catch (error) { callback(error); return; }
      const filename = randomUUID(); const filePath = path.join(directory, filename);
      let size = 0;
      const meter = new Transform({ transform(chunk, encoding, done) {
        try {
          usage.add(token, chunk.length); size += chunk.length;
          if (size > MAX_FILE_SIZE) throw Object.assign(new Error('文件超过大小限制。'), { code: 'LIMIT_FILE_SIZE', status: 413 });
          done(null, chunk);
        }
        catch (error) { done(error); }
      } });
      const aborted = () => file.stream.destroy(new Error('上传已中断。'));
      let stopped;
      const finished = new Promise(resolve => { stopped = resolve; });
      active.set(filePath, { userId: req.account.id, request: req, stop: aborted, done: finished });
      req.once('aborted', aborted);
      void (async () => {
        let failure, reservation;
        try {
          if (quota) reservation = await quota.reserve(MAX_FILE_SIZE);
          if (file.stream.destroyed) throw new Error('上传已中断。');
          await pipeline(file.stream, meter, createWriteStream(filePath, { mode: 0o600 }));
        }
        catch (error) { failure = error; }
        finally { req.off('aborted', aborted); }
        try { await usage.finish(token); } catch (error) { failure = error; }
        try {
          if (failure) { await rm(filePath, { force: true }); callback(failure); }
          else callback(null, { destination: directory, filename, path: filePath, size });
        } finally { if (reservation) quota.release(reservation); active.delete(filePath); stopped(); }
      })().catch(callback);
    },
    _removeFile(req, file, callback) { rm(file.path, { force: true }).then(() => callback(null), callback); },
  };
}
