import assert from 'node:assert/strict';
import { mkdir, writeFile, truncate } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { createClient } from '../tests/helpers.mjs';
import { MAX_FILE_SIZE } from '../shared/formats.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.runtime/verification');
const fixtures = path.join(output, 'ui-fixtures');
await mkdir(path.join(output, 'screenshots'), { recursive: true });
await mkdir(fixtures, { recursive: true });
await mkdir(path.join(root, '.runtime/tmp'), { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, '.cache/playwright');
process.env.TMPDIR = path.join(root, '.runtime/tmp');
await sharp({ create: { width: 240, height: 160, channels: 3, background: '#B7E5F3' } }).png().toFile(path.join(fixtures, 'source.png'));
const pdf = await PDFDocument.create(); pdf.addPage([240, 160]); pdf.addPage([240, 160]);
await writeFile(path.join(fixtures, 'two-pages.pdf'), await pdf.save());
const sampleRate = 22050, sampleCount = 4410;
const wav = Buffer.alloc(44 + sampleCount * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(sampleCount * 2, 40);
for (let i = 0; i < sampleCount; i++) wav.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 440 / sampleRate) * 8000), 44 + i * 2);
await writeFile(path.join(fixtures, 'audio.wav'), wav);
const server = await createClient(3294, { authenticate: false });
const { chromium, expect } = await import('@playwright/test');
let browser;
const screenshots = [];
const errors = [];
let page;
const credentials = { username: 'HanStudio', password: `Ui-${randomBytes(12).toString('hex')}` };
const changedPassword = `New-${randomBytes(12).toString('hex')}`;
async function screenshot(name) {
  const file = path.join(output, 'screenshots', `${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' }); screenshots.push(file);
}
async function noOverflow(label) {
  const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 16).map(e => ({ tag: e.tagName, class: typeof e.className === 'string' ? e.className : '', right: e.getBoundingClientRect().right })));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label}: ${JSON.stringify(overflow)}`);
}
try {
  browser = await chromium.launch({ headless: true, downloadsPath: output });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.base, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '创建你的账户', exact: true })).toBeVisible();
  await noOverflow('Registration');
  await screenshot('register');
  await page.getByLabel('用户名', { exact: true }).fill(credentials.username);
  await page.getByLabel('密码', { exact: true }).fill(credentials.password);
  await page.getByLabel('确认密码', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: '创建账户', exact: true }).click();
  await expect(page.getByRole('heading', { name: '文件转换', exact: true })).toBeVisible({ timeout: 12000 });
  await page.locator('.workspace-arrival').waitFor({ state: 'detached' });
  await expect(page.locator('.user-menu')).toContainText(credentials.username);
  await expect(page.getByRole('button', { name: '使用指南', exact: true })).toHaveCount(0);
  await expect(page.locator('.page-footer')).toHaveCount(0);
  await noOverflow('Desktop');
  await screenshot('desktop');
  await expect(page.locator('.upload-limits')).toContainText('150 MB');
  await expect(page.locator('.upload-limits')).toContainText('每批最多 10 个文件');
  await expect(page.locator('.card-heading')).toContainText('最多 10 个文件');
  await expect(page.locator('.button-caption')).toContainText('10 分钟');
  const tooLarge = path.join(fixtures, 'too-large.png'); await writeFile(tooLarge, ''); await truncate(tooLarge, MAX_FILE_SIZE + 1);
  await page.locator('#file-upload').setInputFiles(tooLarge);
  await expect(page.locator('.file-row')).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('150 MB');
  const tiny = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#B7E5F3' } }).png().toBuffer();
  await page.locator('#file-upload').setInputFiles(Array.from({ length: 11 }, (_, index) => ({ name: `batch-${index}.png`, mimeType: 'image/png', buffer: tiny })));
  await expect(page.locator('.file-row')).toHaveCount(10);
  await expect(page.locator('.toast')).toContainText('每批最多添加 10 个文件');
  await page.getByRole('button', { name: '清空列表', exact: true }).click();
  await expect(page.locator('.file-row')).toHaveCount(0);

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
  await page.getByLabel('用户名', { exact: true }).fill('Han Studio');
  await page.getByRole('button', { name: '保存更改', exact: true }).click();
  await expect(page.locator('.user-menu')).toContainText('Han Studio');
  credentials.username = 'Han Studio';
  await page.locator('#account-avatar-upload').setInputFiles(path.join(root, 'public/hantrans-icon.jpeg'));
  await expect(page.locator('.user-menu img')).toBeVisible();
  await screenshot('settings-profile');
  await page.getByRole('tab', { name: '密码与安全', exact: true }).click();
  await page.getByLabel('当前密码', { exact: true }).fill(credentials.password);
  await page.getByLabel('新密码', { exact: true }).fill(changedPassword);
  await page.getByLabel('确认新密码', { exact: true }).fill(changedPassword);
  await page.getByRole('button', { name: '更新密码', exact: true }).click();
  await expect(page.locator('.account-feedback.success')).toContainText('密码已更新');
  credentials.password = changedPassword;
  await page.getByRole('tab', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '深色', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
  await page.getByRole('button', { name: '雾紫', exact: true }).click();
  await expect(page.getByRole('button', { name: '雾紫', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await screenshot('settings-dark');
  await page.getByRole('button', { name: '冰川蓝', exact: true }).click();
  await expect(page.getByRole('button', { name: '冰川蓝', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
  await screenshot('settings-appearance');
  await page.getByRole('checkbox', { name: /减少动态效果/ }).check();
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
  await page.getByRole('checkbox', { name: /减少动态效果/ }).uncheck();
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'full');
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.getByRole('button', { name: '收起边栏', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-collapsed/);
  await screenshot('sidebar-collapsed');
  await page.getByRole('button', { name: '展开边栏', exact: true }).click();
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-collapsed/);

  await page.getByRole('button', { name: '支持的格式', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索格式' }).fill('RAW');
  await expect(page.locator('.format-option')).toHaveCount(1);
  await expect(page.locator('.format-option')).toContainText('仅导入');
  await page.getByRole('button', { name: '关闭弹窗' }).click();
  await page.locator('.format-selector').click();
  await page.getByRole('textbox', { name: '搜索格式' }).fill('JPEG');
  await page.locator('.format-option').filter({ has: page.getByText('JPEG', { exact: true }) }).click();
  await expect(page.locator('.format-selector')).toContainText('JPEG');
  await page.getByRole('button', { name: '恢复默认设置' }).click();
  await page.locator('#file-upload').setInputFiles(['source.png', 'audio.wav', 'two-pages.pdf'].map(name => path.join(fixtures, name)));
  await expect(page.locator('.file-row')).toHaveCount(3);
  await page.locator('.advanced-settings summary').click();
  await page.getByLabel('音频比特率').selectOption('256');
  await page.locator('.advanced-settings summary').click();
  await page.getByRole('button', { name: '开始转换 (3)', exact: true }).click();
  await expect(page.locator('.file-row.done')).toHaveCount(3, { timeout: 60000 });
  await screenshot('converted');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载已完成文件 (3)' }).click();
  const bundle = await download;
  await bundle.saveAs(path.join(output, 'ui-download.zip'));
  assert.equal(bundle.suggestedFilename(), 'HanTrans-converted.zip');
  await page.getByRole('button', { name: /转换记录/ }).click();
  await expect(page.locator('.history-row')).toHaveCount(3);
  await screenshot('history');
  await page.getByRole('button', { name: '新建转换' }).click();

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
  await screenshot('login');
  await page.getByLabel('用户名', { exact: true }).fill(credentials.username);
  await page.getByLabel('密码', { exact: true }).fill('incorrect-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('用户名或密码不正确');
  await page.getByLabel('密码', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '文件转换', exact: true })).toBeVisible({ timeout: 12000 });
  await page.locator('.workspace-arrival').waitFor({ state: 'detached' });
  await expect(page.locator('.user-menu')).toContainText(credentials.username);
  await expect(page.locator('.user-menu img')).toBeVisible();
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '文件转换', exact: true })).toBeVisible();
  await screenshot('desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.sidebar').evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
  await noOverflow('Mobile workspace');
  await screenshot('mobile');
  await page.getByRole('button', { name: '打开菜单' }).click();
  await page.getByRole('button', { name: '音频转换', exact: true }).click();
  await expect(page.getByRole('tab', { name: '音频', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '打开菜单' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await screenshot('mobile-settings');
  await page.getByRole('tab', { name: '外观', exact: true }).click();
  await screenshot('mobile-appearance');
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
  await noOverflow('Mobile login');
  await screenshot('mobile-login');
  async function signIn() {
    await page.getByLabel('用户名', { exact: true }).fill(credentials.username);
    await page.getByLabel('密码', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '文件转换', exact: true })).toBeVisible();
  }
  async function motionAndLogout(reduced) {
    await page.getByRole('button', { name: '打开菜单' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '外观', exact: true }).click();
    await page.getByRole('checkbox', { name: /减少动态效果/ }).setChecked(reduced);
    await expect(page.locator('html')).toHaveAttribute('data-motion', reduced ? 'reduced' : 'full');
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '欢迎回来', exact: true })).toBeVisible();
  }
  await signIn();
  await expect(page.locator('.login-success-transition')).toHaveCount(0);
  await motionAndLogout(true);
  await page.evaluate(() => {
    window.motionEntries = 0;
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && (node.matches('.login-success-transition') || node.querySelector('.login-success-transition'))) window.motionEntries++;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await signIn();
  assert.equal(await page.evaluate(() => window.motionEntries), 0, 'Account reduced motion skips the login overlay');
  await expect(page.locator('.app-shell')).not.toHaveAttribute('inert', '');
  await motionAndLogout(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn();
  assert.equal(await page.evaluate(() => window.motionEntries), 0, 'System reduced motion skips the login overlay');
  await expect(page.locator('.app-shell')).not.toHaveAttribute('inert', '');
  assert.deepEqual(errors, [], 'Browser runtime errors');
  await writeFile(path.join(output, 'ui-report.json'), JSON.stringify({ passed: true, testedAt: new Date().toISOString(), screenshots, errors,
    checks: ['registration', 'login', 'wrong password', 'logout', 'session restore', 'username', 'avatar', 'password change', 'appearance', 'theme', 'reduced motion', 'collapsible sidebar', 'format search', 'batch conversion', 'ZIP download', 'history', 'mobile workspace', 'mobile settings', 'mobile login', 'account reduced motion login', 'system reduced motion login'] }, null, 2));
  console.log('Browser checks passed: registration/login, account settings, avatars, password, themes, sidebar, conversion/download, desktop and mobile.');
  console.log(`Screenshots: ${path.join(output, 'screenshots')}`);
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'screenshots/ui-failure.png'), fullPage: true }).catch(() => {});
    await writeFile(path.join(output, 'ui-failure.json'), JSON.stringify({ errors, message: error.message }, null, 2));
  }
  throw error;
} finally { await browser?.close(); await server.stop(); }
