export function createLoginBudget({ maxEntries = 10000 } = {}) {
  const peers = new Map();
  return function reserve(peer, now = Date.now()) {
    if (peers.size >= maxEntries) for (const [key, entry] of peers) if (entry.resetAt <= now) peers.delete(key);
    let entry = peers.get(peer);
    if (!entry || entry.resetAt <= now) {
      if (!entry && peers.size >= maxEntries) throw Object.assign(new Error('登录请求过多，请稍后重试。'), { status: 429, retryAfter: 60 });
      entry = { attempts: 0, active: 0, resetAt: now + 60000 }; peers.set(peer, entry);
    }
    if (entry.attempts >= 20 || entry.active >= 2) throw Object.assign(new Error('登录尝试过于频繁，请稍后再试。'), { status: 429, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) });
    entry.attempts++; entry.active++;
    let released = false;
    return () => { if (!released) { released = true; entry.active--; } };
  };
}

export function createHashBudget(maximum = 4) {
  let active = 0;
  return async function run(operation) {
    if (active >= maximum) throw Object.assign(new Error('账户服务繁忙，请稍后再试。'), { status: 503, retryAfter: 2 });
    active++;
    try { return await operation(); } finally { active--; }
  };
}
