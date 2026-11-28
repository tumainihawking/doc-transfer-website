import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = process.platform === 'win32' ? 'python' : 'python3';
mkdirSync(path.join(root, '.cache/pip'), { recursive: true });
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root });
  if (result.error) { console.error(result.error.message); process.exit(1); }
  if (result.status !== 0) process.exit(result.status || 1);
}
run(python, ['-m', 'venv', '.venv']);
const localPython = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
run(localPython, ['-m', 'pip', 'install', '--cache-dir', '.cache/pip', '-r', 'requirements-raw.txt']);
console.log('RAW 转换引擎已安装到项目的 .venv 文件夹。');
