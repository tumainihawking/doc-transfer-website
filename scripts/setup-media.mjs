import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  console.error('此自动安装包适用于 Apple Silicon Mac。其他系统请安装 FFmpeg / ffprobe 9.1 或更新的维护版本，并设置 HANTRANS_FFMPEG_PATH、HANTRANS_FFPROBE_PATH。');
  process.exit(1);
}
const folder = path.join(root, '.runtime/engines/darwin-arm64');
mkdirSync(folder, { recursive: true, mode: 0o700 });
const builds = [
  { name: 'ffmpeg', url: 'https://www.osxexperts.net/ffmpeg91arm.zip', hash: 'f3cc9de031a39020b7285a62667b951949a0377483b7cbf708c7126234fda34f' },
  { name: 'ffprobe', url: 'https://www.osxexperts.net/ffprobe91arm.zip', hash: 'a663dbfafcd144f441834bc4af50077ccb969b635775612e5eddb6574f2caed0' },
];
for (const build of builds) {
  const archive = path.join(folder, `${build.name}.download.zip`), temporary = path.join(folder, `${build.name}.download`);
  try {
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--max-time', '55', build.url, '-o', archive], { stdio: 'inherit' });
    const binary = execFileSync('/usr/bin/unzip', ['-p', archive, build.name], { maxBuffer: 128 * 1024 ** 2 });
    if (createHash('sha256').update(binary).digest('hex') !== build.hash) throw new Error('下载文件校验失败，未安装。');
    writeFileSync(temporary, binary, { mode: 0o700 }); chmodSync(temporary, 0o700);
    const version = execFileSync(temporary, ['-version'], { encoding: 'utf8' }).split('\n')[0];
    if (!version.startsWith(`${build.name} version 9.1`)) throw new Error('下载的引擎版本不符合安全要求。');
    renameSync(temporary, path.join(folder, build.name)); console.log(version);
  } finally { rmSync(archive, { force: true }); rmSync(temporary, { force: true }); }
}
writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ version: '9.1', publisher: 'https://www.osxexperts.net/', builds }, null, 2), { mode: 0o600 });
