import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineFolder = path.join(root, '.runtime/engines', `${process.platform}-${process.arch}`);
const suffix = process.platform === 'win32' ? '.exe' : '';
function checked(binary, expected) {
  if (!existsSync(binary)) return null;
  const result = spawnSync(binary, ['-version'], { encoding: 'utf8', timeout: 3000, maxBuffer: 65536 });
  const version = result.stdout?.match(new RegExp(`^${expected} version (\\d+)\\.(\\d+)(?:\\.(\\d+))?`));
  if (result.status !== 0 || !version || Number(version[1]) < 9 || Number(version[1]) === 9 && Number(version[2]) < 1) return null;
  return { path: binary, version: version[0] };
}
const ffmpeg = checked(process.env.HANTRANS_FFMPEG_PATH || process.env.FFMPEG_BIN || path.join(engineFolder, `ffmpeg${suffix}`), 'ffmpeg');
const ffprobe = checked(process.env.HANTRANS_FFPROBE_PATH || path.join(ffmpeg ? path.dirname(ffmpeg.path) : engineFolder, `ffprobe${suffix}`), 'ffprobe');
export const mediaEngine = { ffmpeg: ffmpeg?.path, ffprobe: ffprobe?.path, ready: !!(ffmpeg && ffprobe), version: ffmpeg?.version };
