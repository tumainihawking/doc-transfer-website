import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJson } from '../server/storage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = process.env.HANTRANS_DATA_DIR ? path.resolve(process.env.HANTRANS_DATA_DIR) : path.join(root, '.runtime');
const name = process.argv[2];
if (!name) { console.error('用法：npm run admin:set -- 用户名。请先关闭网站。'); process.exit(1); }
try {
  const response = await fetch(`http://127.0.0.1:${Number(process.env.PORT || 3210)}/api/health`, { signal: AbortSignal.timeout(1000) });
  if (response.ok) { console.error('请先关闭网站，再设置管理员，以免覆盖运行中的账户数据。'); process.exit(1); }
} catch { /* An offline account store is required. */ }
try {
  const file = path.join(directory, 'accounts/users.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('en-US');
  const user = data.users.find(item => normalize(item.username) === normalize(name));
  if (!user) throw new Error('没有找到这个用户名，请先在网站创建账户。');
  user.role = 'admin'; user.disabledAt = null;
  await writeJson(file, data);
  console.log(`已将 ${user.username} 设置为管理员。重新启动网站并登录后生效。`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
