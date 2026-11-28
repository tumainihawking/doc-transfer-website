import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PREFERENCES, validatePreferences } from '../shared/preferences.js';
import { clientIp, createRegistrationGuard } from './registration-guard.mjs';
import { createHashBudget, createLoginBudget } from './auth-limits.mjs';

const derive = promisify(scrypt);
const hashWork = createHashBudget();
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const COOKIE = 'hantrans_auth';
const tokenHash = value => createHash('sha256').update(value).digest('hex');
const identity = name => name.normalize('NFKC').toLocaleLowerCase('en-US');

function username(value) {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  if (name.length < 2 || name.length > 24 || !/^[\p{L}\p{N}_. -]+$/u.test(name)) throw new Error('用户名为 2–24 个字符，可使用文字、数字、空格、点、下划线和短横线。');
  return name;
}
function password(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) throw new Error('密码需要 8–128 个字符。');
  return value;
}
async function hashPassword(value) {
  const salt = randomBytes(24).toString('hex');
  const hash = await hashWork(() => derive(value, salt, 64, SCRYPT_OPTIONS));
  return { salt, hash: hash.toString('hex'), algorithm: 'scrypt' };
}
async function matches(value, stored) {
  if (typeof value !== 'string' || value.length > 128) return false;
  const hash = await hashWork(() => derive(value, stored.salt, 64, SCRYPT_OPTIONS));
  return timingSafeEqual(hash, Buffer.from(stored.hash, 'hex'));
}
function publicUser(user) {
  return { id: user.id, username: user.username, avatarUrl: user.avatar ? `/api/account/avatar?v=${user.avatarVersion}` : null,
    role: user.role === 'admin' ? 'admin' : 'user', preferences: { ...DEFAULT_PREFERENCES, ...user.preferences }, createdAt: user.createdAt };
}

export async function createAuth(directory) {
  const avatarDirectory = path.join(directory, 'avatars');
  const temporaryDirectory = path.join(directory, 'uploads');
  await mkdir(avatarDirectory, { recursive: true, mode: 0o700 });
  await mkdir(temporaryDirectory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'users.json');
  let state = { users: [] };
  try { state = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('账户数据无法读取，请检查本地账户文件。'); }
  if (!Array.isArray(state.users)) throw new Error('账户数据格式无效。');
  let writes = Promise.resolve();
  function update(operation) {
    const result = writes.then(async () => {
      const next = structuredClone(state);
      const value = await operation(next);
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }); }
      state = next;
      return value;
    });
    writes = result.catch(() => {});
    return result;
  }
  const sessions = new Map();
  const failures = new Map();
  const loginBudget = createLoginBudget();
  let avatarBusy = false;
  const registrationGuard = createRegistrationGuard();
  const registering = new Set(), deletingUsers = new Set();
  const lastSeen = new Map();
  const lastSeenIp = new Map();
  const dummy = await hashPassword(randomBytes(24).toString('hex'));
  const avatarUpload = multer({ dest: temporaryDirectory, limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } });

  function getSession(req) {
    const cookie = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!cookie || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return null;
    const key = tokenHash(cookie);
    const session = sessions.get(key);
    if (!session || session.expiresAt <= Date.now()) { sessions.delete(key); return null; }
    const account = state.users.find(u => u.id === session.userId);
    if (!account || account.disabledAt || deletingUsers.has(account.id) || session.credentialVersion !== account.credentials.salt) { sessions.delete(key); return null; }
    return { account, session, key };
  }
  function clearCookie(res) { res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', path: '/' }); }
  function startSession(req, res, user, remember = false) {
    const previous = getSession(req); if (previous) sessions.delete(previous.key);
    const token = randomBytes(32).toString('base64url');
    const duration = remember ? 7 * 86400000 : 12 * 3600000;
    for (const [key, session] of sessions) if (session.expiresAt <= Date.now()) sessions.delete(key);
    const own = [...sessions].filter(([, session]) => session.userId === user.id);
    while (own.length >= 20) sessions.delete(own.shift()[0]);
    while (sessions.size >= 10000) sessions.delete(sessions.keys().next().value);
    sessions.set(tokenHash(token), { userId: user.id, credentialVersion: user.credentials.salt, expiresAt: Date.now() + duration, presences: new Map() });
    lastSeen.set(user.id, Date.now());
    lastSeenIp.set(user.id, clientIp(req));
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', ...(remember ? { maxAge: duration } : {}) });
  }
  function requireAccount(req, res, next) {
    const found = getSession(req);
    if (!found) { clearCookie(res); return res.status(401).json({ error: '请先登录。', code: 'AUTH_REQUIRED' }); }
    req.account = found.account; req.authKey = found.key;
    next();
  }
  function requireAdmin(req, res, next) {
    requireAccount(req, res, () => {
      if (req.account.role !== 'admin') return res.status(403).json({ error: '需要管理员权限。' });
      next();
    });
  }
  function revokeSessions(userId) {
    for (const [key, session] of sessions) if (session.userId === userId) sessions.delete(key);
  }
  function mutableAccount(data, req) {
    const found = getSession(req);
    const user = data.users.find(user => user.id === req.account.id);
    if (!found || !user || user.disabledAt || deletingUsers.has(user.id) || user.credentials.salt !== req.account.credentials.salt) {
      throw Object.assign(new Error('账户状态已变化，请重新登录。'), { status: 401, code: 'AUTH_REQUIRED' });
    }
    return user;
  }
  function currentAdmin(data, req) {
    const actor = mutableAccount(data, req);
    if (actor.role !== 'admin') {
      throw Object.assign(new Error('管理员权限已失效，请重新登录。'), { status: 403 });
    }
  }
  function listUsers() {
    const now = Date.now();
    return state.users.map(user => {
      const active = [...sessions.values()].filter(s => s.userId === user.id && s.expiresAt > now);
      const online = !user.disabledAt && active.some(s => [...s.presences.values()].some(time => time > now - 60000));
      return { id: user.id, username: user.username, role: user.role === 'admin' ? 'admin' : 'user',
        disabled: !!user.disabledAt, online, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt || null,
        lastSeenAt: lastSeen.get(user.id) || user.lastLoginAt || null,
        registrationIp: user.registrationIp || null, lastLoginIp: user.lastLoginIp || null,
        lastIp: lastSeenIp.get(user.id) || user.lastLoginIp || user.registrationIp || null };
    });
  }
  async function setDisabled(req, userId, disabled) {
    const actorId = req.account.id;
    if (typeof disabled !== 'boolean') throw new Error('请选择有效的账户状态。');
    if (actorId === userId) throw new Error('不能停用当前管理员账户。');
    await update(data => {
      currentAdmin(data, req);
      const user = data.users.find(u => u.id === userId);
      if (!user) throw Object.assign(new Error('用户不存在。'), { status: 404 });
      if (disabled && user.role === 'admin' && data.users.filter(u => u.role === 'admin' && !u.disabledAt).length <= 1) throw new Error('至少需要保留一个可用的管理员。');
      user.disabledAt = disabled ? Date.now() : null;
    });
    if (disabled) revokeSessions(userId);
    return listUsers().find(u => u.id === userId);
  }
  async function resetPassword(req, userId, value) {
    const actorId = req.account.id;
    if (actorId === userId) throw new Error('请在个人设置中修改自己的密码。');
    const credentials = await hashPassword(password(value));
    await update(data => {
      currentAdmin(data, req);
      const user = data.users.find(u => u.id === userId);
      if (!user || deletingUsers.has(userId)) throw Object.assign(new Error('用户不存在或正在删除。'), { status: 404 });
      user.credentials = credentials;
    });
    revokeSessions(userId);
    const name = state.users.find(u => u.id === userId).username;
    for (const key of failures.keys()) if (key.endsWith(`:${identity(name)}`)) failures.delete(key);
  }
  async function deleteUser(req, userId, cleanup) {
    const actorId = req.account.id;
    function validate(data) {
      currentAdmin(data, req);
      if (actorId === userId) throw new Error('不能删除当前管理员账户。');
      const user = data.users.find(user => user.id === userId);
      if (!user) throw Object.assign(new Error('用户不存在。'), { status: 404 });
      if (user.role === 'admin' && !user.disabledAt && data.users.filter(user => user.role === 'admin' && !user.disabledAt).length <= 1) throw new Error('至少需要保留一个可用的管理员。');
      return user;
    }
    validate(state);
    if (deletingUsers.has(userId)) throw Object.assign(new Error('该用户正在删除，请稍后刷新。'), { status: 409 });
    deletingUsers.add(userId); revokeSessions(userId);
    try {
      await update(async data => {
        validate(data);
        await cleanup();
        data.users = data.users.filter(user => user.id !== userId);
      });
      await rm(path.join(avatarDirectory, `${userId}.webp`), { force: true });
      lastSeen.delete(userId); lastSeenIp.delete(userId);
    } finally { deletingUsers.delete(userId); }
  }
  const router = Router();
  router.get('/auth/session', (req, res) => {
    const found = getSession(req);
    res.json({ user: found ? publicUser(found.account) : null, hasAccounts: state.users.length > 0 });
  });
  function registrationError(res, error) {
    if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
    return res.status(error.status || 400).json({ error: error.message, ...(error.code === 'AUTH_REQUIRED' ? { code: error.code } : {}) });
  }
  router.get('/auth/registration-challenge', (req, res) => {
    try { res.json(registrationGuard.issue(req)); } catch (error) { registrationError(res, error); }
  });
  router.post('/auth/register', async (req, res) => {
    const peer = clientIp(req);
    let reserved = false;
    try {
      const last = state.registrationLimits?.[peer] || 0;
      if (last + 60000 > Date.now()) throw Object.assign(new Error('同一 IP 每分钟只能注册一个账号，请稍后再试。'), { status: 429, retryAfter: Math.ceil((last + 60000 - Date.now()) / 1000) });
      if (registering.has(peer)) throw Object.assign(new Error('该 IP 的注册请求正在处理中，请稍后再试。'), { status: 429, retryAfter: 1 });
      if (registering.size >= 4) throw Object.assign(new Error('创建账户繁忙，请稍后再试。'), { status: 503, retryAfter: 2 });
      registrationGuard.verify(req);
      const name = username(req.body?.username);
      const secret = password(req.body?.password);
      registering.add(peer); reserved = true;
      const credentials = await hashPassword(secret);
      const account = await update(data => {
        if (data.users.some(u => identity(u.username) === identity(name))) throw new Error('这个用户名已被使用。');
        const user = { id: randomUUID(), username: name, role: 'user', disabledAt: null, credentials, avatar: false, avatarVersion: '', preferences: { ...DEFAULT_PREFERENCES }, createdAt: Date.now(), lastLoginAt: Date.now(), registrationIp: peer, lastLoginIp: peer };
        data.registrationLimits ||= {};
        for (const [ip, time] of Object.entries(data.registrationLimits)) if (time + 60000 <= Date.now()) delete data.registrationLimits[ip];
        data.registrationLimits[peer] = Date.now();
        data.users.push(user); return user;
      });
      startSession(req, res, account, req.body.remember === true);
      res.status(201).json({ user: publicUser(account) });
    } catch (error) { registrationError(res, error); }
    finally { if (reserved) registering.delete(peer); }
  });
  router.post('/auth/login', async (req, res) => {
    const name = typeof req.body?.username === 'string' ? req.body.username.normalize('NFKC').trim() : '';
    const key = `${clientIp(req)}:${identity(name).slice(0, 100)}`;
    let release;
    try {
      release = loginBudget(clientIp(req));
      const attempts = (failures.get(key) || []).filter(time => time > Date.now() - 15 * 60000);
      if (attempts.length >= 10) throw Object.assign(new Error('登录尝试过于频繁，请 15 分钟后再试。'), { status: 429, retryAfter: 900 });
      // Reserve before scrypt so parallel requests cannot share a stale counter.
      if (failures.size >= 10000 && !failures.has(key)) throw Object.assign(new Error('登录请求过多，请稍后重试。'), { status: 429, retryAfter: 900 });
      attempts.push(Date.now()); failures.set(key, attempts);
      const account = state.users.find(u => identity(u.username) === identity(name));
      const valid = await matches(req.body?.password, account?.credentials || dummy);
      if (!account || !valid) return res.status(401).json({ error: '用户名或密码不正确。' });
      if (account.disabledAt) return res.status(403).json({ error: '账户已停用，请联系管理员。' });
      const current = await update(data => {
        const user = data.users.find(u => u.id === account.id);
        if (!user || user.disabledAt || deletingUsers.has(user.id)) throw new Error('账户已不可用，请联系管理员。');
        if (user.credentials.salt !== account.credentials.salt) throw Object.assign(new Error('密码已更新，请使用新密码登录。'), { status: 401 });
        user.lastLoginAt = Date.now(); user.lastLoginIp = clientIp(req); return user;
      });
      failures.delete(key);
      startSession(req, res, current, req.body.remember === true);
      res.json({ user: publicUser(current) });
    } catch (error) {
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      res.status(error.status || 400).json({ error: error.status ? error.message : '登录失败，请稍后重试。' });
    } finally { release?.(); }
  });
  router.post('/auth/logout', (req, res) => {
    const found = getSession(req); if (found) sessions.delete(found.key);
    clearCookie(res); res.status(204).end();
  });
  router.use(requireAccount);
  router.post('/account/presence', (req, res) => {
    const { tabId, active } = req.body || {};
    if (typeof tabId !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(tabId)) return res.status(400).json({ error: '页面状态无效。' });
    const session = sessions.get(req.authKey);
    for (const [id, time] of session.presences) if (time < Date.now() - 60000) session.presences.delete(id);
    if (active === false) session.presences.delete(tabId);
    else {
      if (session.presences.size >= 30 && !session.presences.has(tabId)) session.presences.delete(session.presences.keys().next().value);
      session.presences.set(tabId, Date.now()); lastSeen.set(req.account.id, Date.now()); lastSeenIp.set(req.account.id, clientIp(req));
    }
    res.status(204).end();
  });
  router.patch('/account', async (req, res) => {
    try {
      const name = username(req.body?.username);
      const account = await update(data => {
        const user = mutableAccount(data, req);
        if (data.users.some(u => u.id !== req.account.id && identity(u.username) === identity(name))) throw new Error('这个用户名已被使用。');
        user.username = name; return user;
      });
      res.json({ user: publicUser(account) });
    } catch (error) { registrationError(res, error); }
  });
  router.patch('/account/preferences', async (req, res) => {
    try {
      const account = await update(data => {
        const user = mutableAccount(data, req);
        user.preferences = validatePreferences(req.body, { ...DEFAULT_PREFERENCES, ...user.preferences }); return user;
      });
      res.json({ user: publicUser(account) });
    } catch (error) { registrationError(res, error); }
  });
  router.post('/account/password', async (req, res) => {
    try {
      const secret = password(req.body?.newPassword);
      if (!(await matches(req.body?.currentPassword, req.account.credentials))) return res.status(400).json({ error: '当前密码不正确。' });
      const credentials = await hashPassword(secret);
      await update(data => { mutableAccount(data, req).credentials = credentials; });
      const ownSession = sessions.get(req.authKey);
      if (ownSession) ownSession.credentialVersion = credentials.salt;
      for (const [key, session] of sessions) if (session.userId === req.account.id && key !== req.authKey) sessions.delete(key);
      res.json({ success: true });
    } catch (error) { registrationError(res, error); }
  });
  router.get('/account/avatar', (req, res) => {
    if (!req.account.avatar) return res.status(404).end();
    res.sendFile(path.join(avatarDirectory, `${req.account.id}.webp`), { dotfiles: 'allow' });
  });
  router.post('/account/avatar', (req, res) => {
    if (avatarBusy) return res.status(503).set('Retry-After', '2').json({ error: '头像服务繁忙，请稍后再试。' });
    avatarBusy = true;
    avatarUpload.single('avatar')(req, res, async error => {
      if (error) { avatarBusy = false; return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? '头像最大 5 MB。' : '头像上传失败，请重试。' }); }
      if (!req.file) { avatarBusy = false; return res.status(400).json({ error: '请选择头像图片。' }); }
      const temporary = path.join(avatarDirectory, `${randomUUID()}.webp`);
      try {
        let authorized = false; requireAccount(req, res, () => { authorized = true; });
        if (!authorized) return;
        const image = sharp(req.file.path, { limitInputPixels: 40000000 });
        const metadata = await image.metadata();
        if (!['jpeg', 'png', 'webp'].includes(metadata.format)) throw new Error('头像支持 JPG、PNG 和 WebP。');
        await image.rotate().resize(256, 256, { fit: 'cover' }).webp({ quality: 88 }).toFile(temporary);
        const account = await update(async data => {
          const user = mutableAccount(data, req);
          await rename(temporary, path.join(avatarDirectory, `${req.account.id}.webp`));
          user.avatar = true; user.avatarVersion = randomUUID(); return user;
        });
        res.json({ user: publicUser(account) });
      } catch (error) {
        if (error.code === 'AUTH_REQUIRED') registrationError(res, error);
        else res.status(400).json({ error: '无法读取头像，请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。' });
      }
      finally { try { await rm(req.file.path, { force: true }); await rm(temporary, { force: true }); } finally { avatarBusy = false; } }
    });
  });
  router.delete('/account/avatar', async (req, res) => {
    try {
      const account = await update(data => {
        const user = mutableAccount(data, req); user.avatar = false; user.avatarVersion = randomUUID(); return user;
      });
      await rm(path.join(avatarDirectory, `${req.account.id}.webp`), { force: true });
      res.json({ user: publicUser(account) });
    } catch (error) { registrationError(res, error); }
  });
  const cleanup = setInterval(() => {
    for (const [key, session] of sessions) if (session.expiresAt <= Date.now()) sessions.delete(key);
    for (const [key, times] of failures) if (!times.some(t => t > Date.now() - 15 * 60000)) failures.delete(key);
  }, 60000);
  cleanup.unref();
  return { router, requireAccount, requireAdmin, listUsers, setDisabled, resetPassword, deleteUser };
}
