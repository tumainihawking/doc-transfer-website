self.onmessage = async ({ data }) => {
  try {
    if (data.difficulty !== 16) throw new Error('安全校验参数无效。');
    const encoder = new TextEncoder();
    const started = performance.now();
    for (let start = 0; start <= 0xffffffff; start += 64) {
      const values = Array.from({ length: Math.min(64, 0x100000000 - start) }, (_, index) => start + index);
      const hashes = await Promise.all(values.map(proof => crypto.subtle.digest('SHA-256', encoder.encode(`${data.nonce}:${proof}`))));
      const found = hashes.findIndex(hash => { const bytes = new Uint8Array(hash); return bytes[0] === 0 && bytes[1] === 0; });
      if (found >= 0) {
        const delay = Math.max(0, data.minimumDelayMs - (performance.now() - started));
        setTimeout(() => self.postMessage({ proof: values[found] }), delay);
        return;
      }
    }
    throw new Error('安全校验失败，请重试。');
  } catch { self.postMessage({ error: '安全校验失败，请重试。' }); }
};
