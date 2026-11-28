import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { createClient, ROOT } from './helpers.mjs';
import { ACCEPT, FORMATS, formatFromName, targetsFor } from '../shared/formats.js';

const exec = promisify(execFile);
const fixtures = path.join(ROOT, 'tests/fixtures/pdf-word');
const output = path.join(ROOT, '.runtime/verification/word');
const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
let client;
before(async () => {
  await mkdir(output, { recursive: true }); client = await createClient(3298);
  assert.equal((await (await client.request('/api/health')).json()).engines.word, true, 'Run npm run setup:word before verifying PDF-to-Word');
});
after(async () => { await client?.stop(); });
async function convert(name, options = {}, saveName = name.replace('.pdf', '.docx')) {
  const response = await client.upload(path.join(fixtures, name), name, 'docx', options);
  assert.equal(response.status, 202, await response.clone().text());
  const job = await client.wait((await response.json()).id);
  assert.equal(job.status, 'done', job.error); assert.match(job.resultName, /\.docx$/); assert.ok(!job.resultName.endsWith('.zip'));
  const download = await client.request(`/api/jobs/${job.id}/download`);
  assert.equal(download.status, 200); assert.match(download.headers.get('content-type'), /wordprocessingml/);
  const file = path.join(output, saveName); const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK'); await writeFile(file, bytes);
  const result = await exec(python, ['tests/inspect-docx.py', file], { cwd: ROOT });
  return { inspection: JSON.parse(result.stdout), job, file };
}
test('offers Word output only for PDF, Markdown and TXT and never treats DOCX as an input format', async () => {
  assert.ok(targetsFor('pdf').some(format => format.id === 'docx'));
  for (const source of FORMATS.filter(format => !['pdf', 'txt', 'md'].includes(format.id))) assert.ok(!targetsFor(source).some(format => format.id === 'docx'));
  assert.equal(formatFromName('sample.docx'), null); assert.ok(!ACCEPT.includes('.docx'));
  assert.equal((await client.upload(path.join(fixtures, 'diagram.png'), 'photo.png', 'docx')).status, 400);
  assert.equal((await client.upload(Buffer.from('not a document'), 'document.docx', 'pdf')).status, 400);
});
test('creates a real editable Word package preserving Chinese text, a native table, images and page layout', async () => {
  const { inspection, job } = await convert('rich.pdf');
  assert.ok(inspection.text.includes('HanTrans Conversion Sample'));
  assert.ok(inspection.text.includes('中文转换示例')); assert.ok(inspection.text.includes('第二页中文段落'));
  assert.ok(inspection.text.includes('Left column paragraph 1')); assert.ok(inspection.text.includes('Right column paragraph 3'));
  assert.ok(inspection.tables.some(text => text.includes('Audio files') && text.includes('Quantity') && text.includes('24')));
  assert.ok(inspection.images > 0); assert.ok(inspection.pageSizes.length >= 2); assert.equal(inspection.hasMacros, false);
  assert.equal(inspection.metadata.creator, '');
  assert.equal((await fetch(`${client.base}/api/jobs/${job.id}/download`)).status, 401);
});
test('honors first-page selection and optional PDF metadata preservation', async () => {
  const { inspection } = await convert('rich.pdf', { pdfPages: 'first', keepMetadata: true }, 'rich-first.docx');
  assert.ok(inspection.text.includes('中文转换示例')); assert.ok(!inspection.text.includes('Second page layout'));
  assert.equal(inspection.metadata.creator, 'HanTrans Fixture Author'); assert.equal(inspection.metadata.title, 'HanTrans PDF Word Test');
});
test('keeps scanned pages as images and accepts blank and landscape PDFs', async () => {
  const scan = await convert('scanned.pdf'); assert.ok(scan.inspection.images > 0); assert.ok(!scan.inspection.text.includes('Scanned Document'));
  const blank = await convert('blank.pdf'); assert.ok(blank.inspection.pageSizes.length > 0);
  const landscape = await convert('landscape.pdf'); assert.ok(landscape.inspection.pageSizes.some(size => Number(size.w) > Number(size.h)));
});
test('rejects protected, malformed and oversized PDFs with useful messages', async () => {
  for (const [file, expected] of [['protected.pdf', /加密|密码/], ['oversized.pdf', /页面过大|清晰度/], ['many-pages.pdf', /200 页/]]) {
    const response = await client.upload(path.join(fixtures, file), file, 'docx'); assert.equal(response.status, 202);
    const job = await client.wait((await response.json()).id); assert.equal(job.status, 'error'); assert.match(job.error, expected);
    assert.equal((await client.request(`/api/jobs/${job.id}/download`)).status, 409);
  }
  const response = await client.upload(Buffer.from('not a real PDF'), 'broken.pdf', 'docx');
  const job = await client.wait((await response.json()).id); assert.equal(job.status, 'error'); assert.match(job.error, /PDF/);
});
test('can select only the first page of a PDF exceeding the all-pages limit', async () => {
  const { inspection } = await convert('many-pages.pdf', { pdfPages: 'first' }, 'many-first.docx');
  assert.ok(inspection.text.includes('Page 1')); assert.ok(!inspection.text.includes('Page 2'));
});
