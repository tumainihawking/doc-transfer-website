import { mkdir, readFile, readdir, lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './storage.mjs';

const safeName = value => typeof value === 'string' && value.length > 0 && path.basename(value) === value && !/[\\/\x00]/.test(value) && value !== '.' && value !== '..';
const fields = ['id', 'ownerId', 'name', 'source', 'target', 'options', 'status', 'progress', 'message', 'error', 'createdAt', 'finishedAt', 'resultName', 'resultSize', 'inputSize'];
async function diskSize(file) {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) return 0;
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) return 0;
    return (await Promise.all((await readdir(file)).map(name => diskSize(path.join(file, name))))).reduce((sum, size) => sum + size, 0);
  } catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
}

export async function createJobStore(directory) {
  const jobsDirectory = path.join(directory, 'jobs');
  const uploadsDirectory = path.join(directory, 'uploads');
  const file = path.join(directory, 'jobs.json');
  await mkdir(jobsDirectory, { recursive: true, mode: 0o700 });
  await mkdir(uploadsDirectory, { recursive: true, mode: 0o700 });
  let records = [];
  try { records = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!Array.isArray(records)) throw new Error('转换记录格式无效。');
  const jobs = new Map();
  for (const record of records) {
    if (!/^[a-f0-9-]{36}$/i.test(record.id) || !safeName(record.inputFileName)) throw new Error('转换记录无法读取。');
    const job = Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
    job.directory = path.join(jobsDirectory, job.id);
    job.inputPath = path.join(uploadsDirectory, record.inputFileName);
    if (record.resultFileName && safeName(record.resultFileName)) job.resultPath = path.join(job.directory, record.resultFileName);
    if (['queued', 'converting'].includes(job.status)) {
      job.status = 'error'; job.error = '服务重启，转换已中断，请重新上传。'; job.finishedAt = Date.now();
    }
    if (['error', 'cancelled'].includes(job.status)) {
      await rm(job.directory, { recursive: true, force: true });
      await rm(job.inputPath, { force: true });
      await rm(path.join(directory, 'previews', job.id), { recursive: true, force: true });
      delete job.resultPath; delete job.resultName; delete job.resultSize;
    }
    jobs.set(job.id, job);
  }
  let writes = Promise.resolve();
  function save() {
    const result = writes.then(() => writeJson(file, [...jobs.values()].map(job => ({
      ...Object.fromEntries(fields.filter(key => job[key] !== undefined).map(key => [key, job[key]])),
      inputFileName: path.basename(job.inputPath), resultFileName: job.resultPath ? path.basename(job.resultPath) : undefined,
    }))));
    writes = result.catch(() => {}); return result;
  }
  async function looseFiles(excluded = new Set()) {
    const rows = [];
    for (const [kind, parent, tracked] of [
      ['upload', uploadsDirectory, new Set([...jobs.values()].map(j => j.inputPath))],
      ['job', jobsDirectory, new Set([...jobs.values()].map(j => j.directory))],
    ]) {
      for (const name of await readdir(parent)) {
        if (!/^[a-f0-9-]{16,64}$/i.test(name)) continue;
        const item = path.join(parent, name); if (tracked.has(item) || excluded.has(item)) continue;
        let info;
        try { info = await lstat(item); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        rows.push({ id: `loose-${kind}-${name}`, name: kind === 'upload' ? '未关联的上传文件' : '未关联的转换文件',
          username: '未关联账户', ownerId: null, status: 'orphaned', createdAt: info.mtimeMs,
          storedBytes: await diskSize(item), inputSize: 0, resultSize: 0, loose: true });
      }
    }
    return rows;
  }
  async function removeLoose(id) {
    if (!(await looseFiles()).some(item => item.id === id)) return false;
    const match = id.match(/^loose-(upload|job)-([a-f0-9-]{16,64})$/i);
    if (!match) return false;
    await rm(path.join(match[1] === 'upload' ? uploadsDirectory : jobsDirectory, match[2]), { recursive: true, force: true });
    return true;
  }
  return { jobs, save, looseFiles, removeLoose, diskSize };
}
