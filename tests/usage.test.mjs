import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createUsage, usageDay } from '../server/storage.mjs';
import { ROOT } from './helpers.mjs';

test('resets the usage allowance at midnight in Asia/Shanghai and counts pending streams', async () => {
  let time = Date.parse('2026-11-25T23:59:59+08:00');
  const file = path.join(ROOT, '.runtime/testing', randomUUID(), 'usage.json');
  const usage = await createUsage(file, { dailyLimit: 100, now: () => time });
  const first = usage.begin('a'); const second = usage.begin('a');
  usage.add(first, 60); assert.throws(() => usage.add(second, 41), /暂时/);
  usage.add(second, 40); await Promise.all([usage.finish(first), usage.finish(second)]);
  assert.equal(usage.todayBytes('a'), 100); assert.throws(() => usage.begin('a'), /暂时/);
  time += 1000; assert.equal(usageDay(time), '2026-11-26'); assert.equal(usage.todayBytes('a'), 0);
  const next = usage.begin('a'); usage.add(next, 100); await usage.finish(next); assert.equal(usage.todayBytes('a'), 100);
  const restored = await createUsage(file, { dailyLimit: 100, now: () => time }); assert.throws(() => restored.check('a'), /暂时/);
});
