import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 3210);
const url = `http://127.0.0.1:${port}`;
async function isReady() {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    const body = await response.json();
    return response.ok && body.app === 'forma-converter';
  } catch { return false; }
}
function openBrowser() {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const opener = spawn(command, args, { stdio: 'ignore' });
  opener.on('error', () => console.log(`请在浏览器打开 ${url}`));
}
if (await isReady()) {
  console.log('HanTrans 已经在运行，正在打开浏览器。');
  openBrowser();
} else {
  const server = spawn(process.execPath, ['server/index.mjs'], { cwd: root, stdio: 'inherit', env: process.env });
  process.on('SIGINT', () => server.kill('SIGTERM'));
  process.on('SIGTERM', () => server.kill('SIGTERM'));
  server.on('exit', code => { process.exitCode = code ?? 0; });
  let ready = false;
  for (let i = 0; i < 40 && server.exitCode === null; i++) {
    if (await isReady()) { ready = true; break; }
    await delay(250);
  }
  if (ready) openBrowser();
  else { console.error('网站未能启动，请查看上面的错误信息。'); server.kill('SIGTERM'); process.exitCode = 1; }
}
