import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = process.platform === 'win32' ? 'python' : 'python3';
const localPython = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
mkdirSync(path.join(root, '.cache/pip'), { recursive: true });
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root });
  if (result.error) { console.error(result.error.message); process.exit(1); }
  if (result.status !== 0) process.exit(result.status || 1);
}
if (!existsSync(localPython)) run(python, ['-m', 'venv', '.venv']);
run(localPython, ['-m', 'pip', 'install', '--cache-dir', '.cache/pip', '-r', 'requirements-word.txt']);
run(localPython, ['-c', 'from pdf2docx import Converter; import pymupdf; from docx import Document']);
writeFileSync(path.join(root, '.venv', 'hantrans-word.ready'), 'pdf2docx\n');
console.log('PDF 转 Word 引擎已安装，可导出 .docx 文档。');
