import express from 'express';
import multer from 'multer';
import { ZipArchive } from 'archiver';
import { mediaEngine } from './media-engine.mjs';
import { RESOURCE_LIMITS, createWorkspaceQuota, watchResources, stopWorker } from './resource-policy.mjs';
import { limitedWorker } from './limited-worker.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, readdir, stat, lstat, realpath, chmod } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.mjs';
import { createUsage, meteredStorage } from './storage.mjs';
import { createJobStore } from './job-store.mjs';
import { createFileAccess } from './file-access.mjs';
import { securityHeaders } from './security-headers.mjs';
import { FORMATS, formatFromName, targetsFor, maxInputSize, DEFAULT_OPTIONS, MAX_FILE_SIZE, MAX_FILE_SIZE_MB, MAX_FILES, RETENTION_MINUTES } from '../shared/formats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.HANTRANS_DATA_DIR ? path.resolve(process.env.HANTRANS_DATA_DIR) : path.join(ROOT, '.runtime');
process.umask(0o077);
await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
await chmod(DATA_DIR, 0o700);
const JOBS_DIR = path.join(DATA_DIR, 'jobs');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const auth = await createAuth(path.join(DATA_DIR, 'accounts'));
const usage = await createUsage(path.join(DATA_DIR, 'upload-usage.json'));
const jobStore = await createJobStore(DATA_DIR);
await mkdir(JOBS_DIR, { recursive: true });
await mkdir(UPLOADS_DIR, { recursive: true });
await Promise.all([JOBS_DIR, UPLOADS_DIR].map(directory => chmod(directory, 0o700)));
const app = express();
const jobs = jobStore.jobs;
const TTL = RETENTION_MINUTES * 60 * 1000;
const CONCURRENCY = 2;
const quota = createWorkspaceQuota(DATA_DIR);
const storage = meteredStorage(UPLOADS_DIR, usage, quota);
const fileAccess = await createFileAccess({ root: ROOT, directory: DATA_DIR, jobs, jobStore, ttl: TTL, activePaths: storage.activePaths, quota });
const uploading = new Map();
const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 3, fieldSize: 8192 },
});

app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(securityHeaders);
app.use((req, res, next) => {
  if (!req.path.startsWith('/api')) return next();
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (req.get('X-Forma-Request') !== '1' || (origin && origin !== `http://${req.get('host')}` && origin !== `https://${req.get('host')}`)) {
      return res.status(403).json({ error: '请求来源不受支持，请在网站内操作。' });
    }
  }
  next();
});
app.use(express.json({ limit: '16kb' }));

function publicJob(job) {
  return { id: job.id, name: job.name, target: job.target, status: job.status, progress: job.progress,
    message: job.message, error: job.error, resultName: job.resultName, resultSize: job.resultSize,
    createdAt: job.createdAt, expiresAt: job.finishedAt ? job.finishedAt + TTL : null };
}
const expired = job => !!job.finishedAt && job.finishedAt + TTL <= Date.now() && !job.worker;
function getOwnedJob(req, res) {
  const job = jobs.get(req.params.id);
  if (!job || job.ownerId !== req.account.id || expired(job)) { res.status(404).json({ error: '文件已过期或不存在，请重新转换。' }); return null; }
  return job;
}
export function validateOptions(input = {}) {
  const options = { ...DEFAULT_OPTIONS };
  const choices = {
    quality: ['small', 'balanced', 'high'], audioBitrate: ['128', '192', '256', '320'],
    resolution: ['original', '1080', '720', '480'], imageWidth: ['original', '2560', '1920', '1280', '640'],
    pdfPages: ['all', 'first'], pdfDpi: ['72', '144', '216'],
  };
  for (const [key, values] of Object.entries(choices)) {
    if (input[key] !== undefined && !values.includes(input[key])) throw new Error(`不支持的转换参数：${key}`);
    if (input[key] !== undefined) options[key] = input[key];
  }
  options.keepMetadata = input.keepMetadata === true;
  return options;
}

let scheduling = false, scheduleAgain = false;
async function processQueue() {
  if (scheduling) { scheduleAgain = true; return; }
  scheduling = true;
  try {
  let running = [...jobs.values()].filter(j => j.worker).length;
  for (const job of jobs.values()) {
    if (running >= CONCURRENCY) break;
    if (job.status !== 'queued') continue;
    let reservation;
    try { reservation = await quota.reserve(RESOURCE_LIMITS.jobBytes); }
    catch (error) {
      if (job.status !== 'queued' || !jobs.has(job.id)) continue;
      job.status = 'error'; job.error = error.message; job.finishedAt = Date.now();
      await fileAccess.cancel(job.id); await rm(job.inputPath, { force: true }); await rm(job.directory, { recursive: true, force: true }); await jobStore.save();
      continue;
    }
    if (job.status !== 'queued' || !jobs.has(job.id)) { quota.release(reservation); continue; }
    running++;
    job.status = 'converting';
    job.message = '正在读取文件';
    const worker = limitedWorker(path.join(ROOT, 'server/worker.mjs'), { cwd: ROOT });
    job.worker = worker;
    let stopped;
    job.stopped = new Promise(resolve => { stopped = resolve; });
    let completedOutput;
    const monitor = watchResources({ directory: job.directory, pids: () => [worker.pid, job.childPid], onLimit: error => {
      job.pendingError = error.message; stopWorker(worker, 'SIGKILL');
    } });
    let diagnostics = '';
    worker.stderr.on('data', d => { diagnostics = (diagnostics + d.toString()).slice(-6000); });
    const timer = setTimeout(() => {
      job.pendingError = '转换超过 10 分钟，请缩小文件后重试。'; stopWorker(worker, 'SIGKILL');
    }, 10 * 60 * 1000);
    worker.on('message', message => {
      if (message.type === 'child-process') { job.childPid = message.pid; return; }
      if (job.status !== 'converting' || job.pendingError) return;
      if (message.type === 'progress') {
        job.progress = Math.max(job.progress, Math.min(99, message.progress)); job.message = message.message;
      } else if (message.type === 'done') {
        completedOutput = message;
      } else if (message.type === 'error') {
        job.pendingError = message.error;
      }
    });
    worker.once('error', error => { job.pendingError = `无法启动转换服务：${error.message}`; });
    worker.once('close', async (code, signal) => {
      clearTimeout(timer); monitor.stop();
      stopWorker(worker, 'SIGKILL');
      if (signal === 'SIGXFSZ') job.pendingError = '输出文件超过 150 MB 安全上限，请降低品质或选择压缩格式。';
      else if (code !== 0 || signal) job.pendingError ||= '转换进程意外退出，请检查文件或尝试较小的文件。';
      try {
        if (job.status !== 'cancelled' && !job.pendingError && completedOutput) {
          try {
            await monitor.check();
            const expectedParent = await realpath(job.directory), resultPath = await realpath(completedOutput.path);
            const result = await lstat(completedOutput.path);
            if (!result.isFile() || result.isSymbolicLink() || path.dirname(resultPath) !== expectedParent || result.size > RESOURCE_LIMITS.outputBytes || !result.size) throw new Error('转换结果未通过安全检查。');
            if (job.status !== 'cancelled') Object.assign(job, { status: 'done', progress: 100, message: '转换完成', resultPath, resultName: path.basename(resultPath), resultSize: result.size, finishedAt: Date.now() });
          } catch (error) { job.pendingError = error.message; }
        }
        if (job.status !== 'done') {
          await fileAccess.cancel(job.id);
          await rm(job.inputPath, { force: true });
          await rm(job.directory, { recursive: true, force: true });
          delete job.resultPath; delete job.resultName; delete job.resultSize;
          if (job.status !== 'cancelled') {
            job.status = 'error'; job.error = job.pendingError || '转换进程意外退出，请检查文件是否损坏或尝试较小的文件。'; job.finishedAt = Date.now();
          }
        }
        delete job.pendingError;
        delete job.worker;
        await jobStore.save();
      } catch (error) { console.error('转换清理失败：', error); }
      finally { delete job.worker; delete job.childPid; quota.release(reservation); stopped(); void processQueue(); }
    });
    worker.send({ inputPath: job.inputPath, source: job.source, target: job.target, options: job.options,
      name: job.name, directory: job.directory });
  }
  } catch (error) { console.error('转换队列处理失败：', error); }
  finally {
    scheduling = false;
    if (scheduleAgain) { scheduleAgain = false; void processQueue(); }
  }
}

app.get('/api/health', (req, res) => res.json({
  app: 'forma-converter',
  status: mediaEngine.ready ? 'ready' : 'degraded',
  engines: { media: mediaEngine.ready, image: true, pdf: true, word: existsSync(path.join(ROOT, '.venv/hantrans-word.ready')),
    raw: existsSync(path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')), psd: true,
    heif: existsSync(path.join(ROOT, '.venv/hantrans-extra.ready')), text: existsSync(path.join(ROOT, '.venv/hantrans-extra.ready')) },
  maxFileSize: MAX_FILE_SIZE, maxFiles: MAX_FILES, retentionMinutes: RETENTION_MINUTES,
}));
app.use('/api', auth.router);
app.get('/api/formats', (req, res) => res.json(FORMATS));
app.get('/api/jobs', (req, res) => res.json([...jobs.values()].filter(j => j.ownerId === req.account.id && !expired(j)).map(publicJob)));

app.post('/api/jobs', (req, res, next) => {
  try { usage.check(req.account.id); } catch (error) { return next(error); }
  if ([...jobs.values()].filter(j => ['queued', 'converting'].includes(j.status)).length >= 40) {
    return res.status(429).json({ error: '转换队列已满，请稍后再试。' });
  }
  if ((uploading.get(req.account.id) || 0) >= 3 || [...uploading.values()].reduce((sum, n) => sum + n, 0) >= 40) return res.status(429).json({ error: '上传繁忙，请稍后重试。' });
  const ownerId = req.account.id;
  if ((uploading.get(ownerId) || 0) + [...jobs.values()].filter(job => job.ownerId === ownerId && ['queued', 'converting'].includes(job.status)).length >= MAX_FILES) return res.status(429).json({ error: `每批最多处理 ${MAX_FILES} 个文件，请等待当前转换完成。` });
  uploading.set(ownerId, (uploading.get(ownerId) || 0) + 1);
  res.once('close', () => { const count = (uploading.get(ownerId) || 1) - 1; if (count) uploading.set(ownerId, count); else uploading.delete(ownerId); });
  upload.single('file')(req, res, async error => {
    if (error) { await storage.abortForRequest(req); return next(error); }
    let directory;
    try {
      auth.requireAccount(req, res, () => {});
      if (res.headersSent) { if (req.file) await rm(req.file.path, { force: true }); return; }
      if (!req.file) throw new Error('请选择要转换的文件。');
      if (!req.file.size) throw new Error('文件为空，请选择有效文件。');
      const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
      const source = formatFromName(name);
      if (!source) throw new Error('暂不支持这个文件格式，请查看支持格式列表。');
      if (req.file.size > maxInputSize(source)) throw new Error('TXT / Markdown 文本最多 5 MB，请拆分后重试。');
      const target = req.body.target;
      if (!targetsFor(source).some(f => f.id === target)) throw new Error('这个文件无法转换为所选格式，请选择兼容的输出格式。');
      const options = validateOptions(JSON.parse(req.body.options || '{}'));
      const id = randomUUID();
      directory = path.join(JOBS_DIR, id);
      await mkdir(directory, { recursive: true });
      let authorized = false; auth.requireAccount(req, res, () => { authorized = true; });
      if (!authorized) { await rm(req.file.path, { force: true }); await rm(directory, { recursive: true, force: true }); return; }
      const job = { id, ownerId: req.account.id, name, source: source.id, target, options,
        inputPath: req.file.path, inputSize: req.file.size, directory, status: 'queued', progress: 0, message: '等待转换', createdAt: Date.now() };
      jobs.set(id, job);
      try { await jobStore.save(); } catch (error) { jobs.delete(id); throw error; }
      res.status(202).json(publicJob(job));
      processQueue();
    } catch (error) {
      if (req.file) await rm(req.file.path, { force: true });
      if (directory) await rm(directory, { recursive: true, force: true });
      res.status(400).json({ error: error instanceof SyntaxError ? '转换参数格式无效。' : error.message });
    }
  });
});

app.get('/api/jobs/:id', (req, res) => { const job = getOwnedJob(req, res); if (job) res.json(publicJob(job)); });
async function cancelJob(job) {
  job.status = 'cancelled'; job.message = '已取消'; job.finishedAt = Date.now();
  await fileAccess.cancel(job.id);
  if (job.worker) {
    stopWorker(job.worker);
    const killTimer = setTimeout(() => stopWorker(job.worker, 'SIGKILL'), 4000); killTimer.unref();
    await job.stopped; clearTimeout(killTimer);
  } else {
    await rm(job.inputPath, { force: true }); await rm(job.directory, { recursive: true, force: true });
  }
  await jobStore.save();
}
app.delete('/api/jobs/:id', async (req, res) => {
  const job = getOwnedJob(req, res); if (!job) return;
  await cancelJob(job);
  res.json(publicJob(job));
  processQueue();
});
app.get('/api/jobs/:id/download', (req, res) => {
  const job = getOwnedJob(req, res); if (!job) return;
  if (job.status !== 'done' || !existsSync(job.resultPath)) return res.status(409).json({ error: '文件尚未完成转换或已经过期。' });
  res.download(job.resultPath, job.resultName, { dotfiles: 'allow' });
});
app.post('/api/downloads', (req, res) => {
  const ids = req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FILES) return res.status(400).json({ error: `请选择 1–${MAX_FILES} 个已完成的文件。` });
  const selected = [...new Set(ids)].map(id => jobs.get(id));
  if (selected.some(j => !j || j.ownerId !== req.account.id || expired(j) || j.status !== 'done' || !existsSync(j.resultPath))) {
    return res.status(400).json({ error: '部分文件未完成或已经过期，请刷新列表。' });
  }
  res.attachment('HanTrans-converted.zip');
  const archive = new ZipArchive({ zlib: { level: 1 } });
  archive.on('error', () => res.destroy());
  res.on('close', () => archive.abort());
  archive.pipe(res);
  const names = new Set();
  for (const job of selected) {
    let name = job.resultName;
    let duplicate = 1;
    while (names.has(name)) name = `${path.parse(job.resultName).name} (${duplicate++})${path.extname(job.resultName)}`;
    names.add(name); archive.file(job.resultPath, { name });
  }
  void archive.finalize();
});

app.get('/api/admin/users', auth.requireAdmin, (req, res) => {
  res.json({ users: auth.listUsers().map(user => ({ ...user, todayBytes: usage.todayBytes(user.id),
    activeJobs: [...jobs.values()].filter(job => job.ownerId === user.id && ['queued', 'converting'].includes(job.status)).length })) });
});
app.patch('/api/admin/users/:id/status', auth.requireAdmin, async (req, res) => {
  try {
    const user = await auth.setDisabled(req, req.params.id, req.body?.disabled);
    if (user.disabled) {
      await storage.abortForUser(user.id);
      await Promise.all([...jobs.values()].filter(job => job.ownerId === user.id && ['queued', 'converting'].includes(job.status)).map(cancelJob));
    }
    res.json({ user });
  } catch (error) { res.status(error.status || 400).json({ error: error.message }); }
});
app.post('/api/admin/users/:id/password', auth.requireAdmin, async (req, res) => {
  try { await auth.resetPassword(req, req.params.id, req.body?.newPassword); res.status(204).end(); }
  catch (error) { res.status(error.status || 400).json({ error: error.message }); }
});
app.delete('/api/admin/users/:id', auth.requireAdmin, async (req, res) => {
  try {
    await auth.deleteUser(req, req.params.id, async () => {
      await storage.abortForUser(req.params.id);
      for (const job of [...jobs.values()].filter(job => job.ownerId === req.params.id)) { await cancelJob(job); jobs.delete(job.id); }
      await jobStore.save();
      await usage.removeUser(req.params.id);
    });
    res.status(204).end();
  } catch (error) { res.status(error.status || 400).json({ error: error.message }); }
});
app.get('/api/admin/files', auth.requireAdmin, async (req, res) => {
  await cleanup();
  const users = new Map(auth.listUsers().map(user => [user.id, user.username]));
  const files = await Promise.all([...jobs.values()].map(async job => ({ ...publicJob(job), ownerId: job.ownerId,
    username: users.get(job.ownerId) || '未关联账户', inputSize: job.inputSize || 0,
    storedBytes: await jobStore.diskSize(job.directory) + await jobStore.diskSize(job.inputPath) })));
  files.push(...await jobStore.looseFiles(storage.activePaths()));
  res.json({ files: files.sort((a, b) => b.createdAt - a.createdAt), retentionMinutes: RETENTION_MINUTES });
});
const fileRequest = handler => async (req, res, next) => {
  try { await handler(req, res); }
  catch (error) {
    if (res.headersSent) return next(error);
    if (!res.destroyed) res.status(error.code === 'ENOENT' ? 404 : error.status || 400).json({ error: error.code === 'ENOENT' ? '文件已删除或过期。' : error.message });
  }
};
app.get('/api/admin/files/:id', auth.requireAdmin, fileRequest(async (req, res) => {
  res.json(fileAccess.publicDescription(await fileAccess.describe(req.params.id)));
}));
function fileSent(res, error) {
  if (!error || res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.status(error.status || 404).json({ error: '文件已删除或过期。' });
}
app.get('/api/admin/files/:id/download', auth.requireAdmin, fileRequest(async (req, res) => {
  const asset = await fileAccess.getAsset(req.params.id, req.query.asset);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.download(asset.file, asset.name, { dotfiles: 'allow' }, error => fileSent(res, error));
}));
app.get('/api/admin/files/:id/content', auth.requireAdmin, fileRequest(async (req, res) => {
  const asset = await fileAccess.getAsset(req.params.id, req.query.asset);
  if (!['audio', 'video'].includes(asset.preview)) return res.status(415).json({ error: '此格式请使用安全预览或下载。' });
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.type(asset.mime).sendFile(asset.file, { dotfiles: 'allow' }, error => fileSent(res, error));
}));
app.get('/api/admin/files/:id/preview', auth.requireAdmin, fileRequest(async (req, res) => {
  const asset = await fileAccess.getAsset(req.params.id, req.query.asset);
  const output = await fileAccess.preview(req.params.id, asset, req.query.page === undefined ? 1 : Number(req.query.page));
  let authorized = false; auth.requireAdmin(req, res, () => { authorized = true; }); if (!authorized) return;
  await fileAccess.getAsset(req.params.id, asset.id);
  res.setHeader('X-Preview-Page-Count', String(output.pageCount));
  res.type('png').sendFile(output.file, { dotfiles: 'allow' }, error => fileSent(res, error));
}));
app.delete('/api/admin/files/:id', auth.requireAdmin, async (req, res) => {
  const job = jobs.get(req.params.id);
  if (job) {
    await cancelJob(job); jobs.delete(job.id); await jobStore.save();
  } else {
    const row = (await jobStore.looseFiles(storage.activePaths())).find(item => item.id === req.params.id);
    if (!row) return res.status(404).json({ error: '文件已删除或不存在。' });
    await fileAccess.cancel(row.id);
    if (!(await jobStore.removeLoose(row.id))) return res.status(404).json({ error: '文件已删除或不存在。' });
  }
  res.status(204).end();
});

app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在。' }));
if (existsSync(path.join(ROOT, 'dist/index.html'))) {
  app.use(express.static(path.join(ROOT, 'dist')));
  app.get('/{*path}', (req, res) => res.sendFile(path.join(ROOT, 'dist/index.html')));
} else app.get('/', (req, res) => res.type('text').send('运行 npm run dev 开发，或 npm run build 后运行 npm start。'));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const message = error.code === 'LIMIT_FILE_SIZE' ? `单个文件不能超过 ${MAX_FILE_SIZE_MB} MB。`
    : ['UPLOAD_UNAVAILABLE', 'STORAGE_BUSY', 'RESOURCE_LIMIT'].includes(error.code) ? error.message
    : error instanceof multer.MulterError ? '上传内容不符合要求，请每次上传一个文件。' : '请求处理失败，请重试。';
  res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : error.status || 400).json({ error: message });
});

async function cleanup() {
  const cutoff = Date.now() - TTL;
  let changed = false;
  for (const [id, job] of jobs) {
    if (job.finishedAt && job.finishedAt < cutoff && !job.worker) {
      await fileAccess.cancel(id); await rm(job.directory, { recursive: true, force: true }); await rm(job.inputPath, { force: true }); jobs.delete(id); changed = true;
    }
  }
  const activeDirs = new Set([...jobs.values()].map(j => j.directory));
  const activeInputs = new Set([...jobs.values()].map(j => j.inputPath));
  for (const input of storage.activePaths()) activeInputs.add(input);
  for (const parent of [JOBS_DIR, UPLOADS_DIR]) {
    for (const entry of await readdir(parent)) {
      const item = path.join(parent, entry);
      if (activeDirs.has(item) || activeInputs.has(item)) continue;
      try { if ((await stat(item)).mtimeMs < cutoff) await rm(item, { recursive: true, force: true }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  await fileAccess.prune();
  if (changed) await jobStore.save();
}
await cleanup();
await jobStore.save();
setInterval(() => { void cleanup().catch(console.error); }, 15000).unref();
const port = Number(process.env.PORT || 3210);
const server = app.listen(port, '127.0.0.1', () => console.log(`\n  HanTrans 已启动\n  Local: http://127.0.0.1:${port}\n`));
function shutdown() {
  fileAccess.close();
  for (const job of jobs.values()) stopWorker(job.worker);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
