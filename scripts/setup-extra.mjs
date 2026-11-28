import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localPython = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) { console.error(result.error?.message || '扩展引擎安装失败。'); process.exit(1); }
}
mkdirSync(path.join(root, '.cache/pip'), { recursive: true });
if (!existsSync(localPython)) run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', '.venv']);
run(localPython, ['-m', 'pip', 'install', '--only-binary=:all:', '--cache-dir', '.cache/pip', '-r', 'requirements-extra.txt']);
run(localPython, ['-c', 'import pillow_heif, pymupdf; from markdown_it import MarkdownIt; from docx import Document; assert pillow_heif.libheif_info()["HEIF"], "当前平台没有 HEVC 编码器"']);
writeFileSync(path.join(root, '.venv/hantrans-extra.ready'), 'heif\nmarkdown\ntext\n');
console.log('HEIC / HEIF、Markdown 与 TXT 文档转换引擎已安装。');
