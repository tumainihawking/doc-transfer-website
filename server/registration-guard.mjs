import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

export function clientIp(req) {
  let address = req.ip || req.socket?.remoteAddress || '';
  if (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4) address = address.slice(7);
  if (isIP(address) === 4) return address;
  if (isIP(address) === 6) {
    address = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const mapped = address.match(/^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/);
    if (mapped) return [parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255, parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255].join('.');
    return address;
  }
  return 'unknown';
}

const denied = (message, status = 400, retryAfter) => Object.assign(new Error(message), { status, retryAfter });
export function createRegistrationGuard({ now = Date.now } = {}) {
  const challenges = new Map(), requests = new Map(), attempts = new Map();
  const lifetime = 5 * 60000;
  function prune() {
    for (const [id, value] of challenges) if (value.expiresAt <= now()) challenges.delete(id);
    for (const map of [requests, attempts]) for (const [ip, value] of map) if (value.until <= now()) map.delete(ip);
  }
  function limit(map, peer, maximum) {
    prune();
    let value = map.get(peer);
    if (!value) {
      if (map.size >= 10000) throw denied('安全校验繁忙，请稍后再试。', 503);
      value = { count: 0, until: now() + 60000 }; map.set(peer, value);
    }
    if (++value.count > maximum) throw denied('创建账户过于频繁，请稍后再试。', 429, Math.max(1, Math.ceil((value.until - now()) / 1000)));
  }
  return {
    issue(req) {
      const peer = clientIp(req); limit(requests, peer, 20);
      if (challenges.size >= 10000) throw denied('安全校验繁忙，请稍后再试。', 503);
      const value = { id: randomUUID(), nonce: randomBytes(24).toString('base64url'), difficulty: 16, minimumDelayMs: 400, expiresInMs: lifetime, notBefore: now() + 400, expiresAt: now() + lifetime };
      challenges.set(value.id, { ...value, peer });
      return value;
    },
    verify(req) {
      const peer = clientIp(req); limit(attempts, peer, 10);
      const verification = req.body?.verification;
      if (typeof req.body?.website !== 'undefined' && req.body.website !== '') throw denied('安全校验失败，请重新操作。');
      if (!verification || typeof verification.id !== 'string') throw denied('请先完成注册安全校验。');
      const value = challenges.get(verification.id);
      challenges.delete(verification.id);
      if (!value || value.peer !== peer || now() < value.notBefore || value.expiresAt <= now()) throw denied('安全校验已失效，请重试。');
      if (!Number.isInteger(verification.proof) || verification.proof < 0 || verification.proof > 0xffffffff) throw denied('安全校验失败，请重试。');
      const hash = createHash('sha256').update(`${value.nonce}:${verification.proof}`).digest();
      if (hash[0] !== 0 || hash[1] !== 0) throw denied('安全校验失败，请重试。');
    },
  };
}
