import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { createNameTrail, liveTrail, particlePose, createGlyphSeed, glyphCloudPose,
  TRAIL_TEXT, MAX_TRAIL_STAMPS } from '../src/spectrum-trail.js';
import { createNameCloudAtlas, paintNameCloud } from '../src/name-cloud-atlas.js';

test('leaves complete English names along the path without emitting stationary text', () => {
  const names = createNameTrail({ x: 50, y: 100 }, { x: 650, y: 100 }, 1000, () => .5);
  assert.equal(TRAIL_TEXT, 'Wang Zihan');
  assert.ok(names.length > 1);
  assert.ok(names.every(name => name.text === 'Wang Zihan' && name.life <= 2100));
  assert.ok(names[0].x < names.at(-1).x);
  assert.equal(createNameTrail(null, { x: 100, y: 100 }, 5000).length, 1);
  assert.deepEqual(createNameTrail({ x: 200, y: 200 }, { x: 200, y: 200 }, 5000), []);
  assert.deepEqual(createNameTrail({ x: 200, y: 200 }, { x: 204, y: 200 }, 5000), []);
});

test('bounds continuous movement and removes every name after its lifetime', () => {
  let names = [], point = null;
  for (let step = 0; step < 600; step++) {
    const next = { x: step * 110, y: 150 + Math.sin(step) * 20 }, now = step * 8;
    names = liveTrail([...names, ...createNameTrail(point, next, now)], now); point = next;
    assert.ok(names.length <= MAX_TRAIL_STAMPS);
  }
  assert.ok(names.length > 0);
  assert.deepEqual(liveTrail(names, 7000), []);
});

test('keeps the name legible initially, then drifts and finishes fully transparent', () => {
  const name = createNameTrail(null, { x: 300, y: 240 }, 500, () => .5)[0];
  const start = particlePose(name, 500), middle = particlePose(name, 500 + name.life / 2), end = particlePose(name, 500 + name.life);
  assert.ok(start.alpha > 0 && middle.alpha > 0);
  assert.equal(start.progress, 0);
  assert.equal(end.progress, 1);
  assert.equal(end.alpha, 0);
  assert.ok(end.scale >= start.scale);
  assert.notEqual(start.y, end.y);
});

test('glyph fragments start on their strokes, spread into soft mist, then disappear', () => {
  const seed = createGlyphSeed(12, 3, .9, .6, 1);
  const start = glyphCloudPose(seed, 0), middle = glyphCloudPose(seed, .6), end = glyphCloudPose(seed, 1);
  assert.equal(start.x, seed.x);
  assert.equal(start.y, seed.y);
  assert.equal(start.alpha, 0);
  assert.ok(middle.alpha > 0);
  assert.ok(Math.hypot(middle.x - seed.x, middle.y - seed.y) > 1);
  assert.ok(middle.size > start.size);
  assert.equal(end.alpha, 0);
});

test('released particles steadily lose opacity as the mist expands', () => {
  for (const variant of [0, 1]) for (const x of [-35, 0, 35]) {
    const seed = createGlyphSeed(x, 3, .9, (x + 50) / 100, variant);
    let previous = glyphCloudPose(seed, seed.release + .14);
    for (let frame = 1; frame <= 30; frame++) {
      const progress = seed.release + .14 + (1 - seed.release - .14) * frame / 30;
      const next = glyphCloudPose(seed, progress);
      assert.ok(next.alpha <= previous.alpha, 'no brightening during dispersal');
      assert.ok(next.size >= previous.size, 'mist keeps expanding while it fades');
      previous = next;
    }
    assert.equal(previous.alpha, 0);
  }
});

function pixelsAt(atlas, progress, variant = 0) {
  const canvas = createCanvas(320, 180), context = canvas.getContext('2d');
  paintNameCloud(context, atlas, { x: 160, y: 90, rotation: 0, scale: 1, alpha: 1, progress }, variant);
  return context.getImageData(0, 0, 320, 180).data;
}
function bounds(pixels) {
  let left = 320, right = 0, top = 180, bottom = 0, count = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 10) {
    const pixel = (i - 3) / 4, x = pixel % 320, y = Math.floor(pixel / 320);
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); count++;
  }
  return { left, right, top, bottom, count };
}

test('rendered letter strokes become a larger mist cloud and fade completely in both variants', () => {
  const atlas = createNameCloudAtlas(createCanvas, '#00bcda', 1);
  assert.ok(atlas.seedCounts.every(count => count > 100));
  assert.ok(atlas.canvas.width <= 4096 && atlas.canvas.height <= 4096);
  for (let variant = 0; variant < atlas.variants; variant++) {
    const start = bounds(pixelsAt(atlas, 0, variant)), middle = bounds(pixelsAt(atlas, .6, variant));
    assert.ok(start.count > 100, 'starts with visible letters');
    assert.ok(middle.top < start.top - 3 && middle.bottom > start.bottom + 3, 'stroke pixels spread out vertically');
    assert.equal(bounds(pixelsAt(atlas, 1, variant)).count, 0, 'no residual name or fog');
  }
});

test('every stage stays in the selected theme hue, including a different accent', () => {
  for (const color of ['#00bcda', '#de6498']) {
    const atlas = createNameCloudAtlas(createCanvas, color, 1);
    const expected = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    for (const progress of [0, .3, .65, .85]) {
      const pixels = pixelsAt(atlas, progress);
      let visible = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 5) {
        visible++;
        // Compare premultiplied color so very faint mist has the same rounding
        // allowance as solid text, without requiring it to stay opaque.
        expected.forEach((channel, index) => assert.ok(Math.abs(pixels[i + index] - channel) * pixels[i + 3] / 255 <= 3));
      }
      assert.ok(visible > 0, `visible theme color at progress ${progress}`);
    }
  }
});

test('the rendered cloud grows progressively fainter until the last frame is empty', () => {
  const atlas = createNameCloudAtlas(createCanvas, '#00bcda', 2);
  for (let variant = 0; variant < atlas.variants; variant++) {
    let previousPeak = 256;
    for (const progress of [.5, .6, .7, .8, .9, 1]) {
      const pixels = pixelsAt(atlas, progress, variant);
      let peak = 0;
      for (let i = 3; i < pixels.length; i += 4) peak = Math.max(peak, pixels[i]);
      assert.ok(peak < previousPeak, `lighter mist at progress ${progress}`);
      previousPeak = peak;
    }
    assert.equal(previousPeak, 0);
  }
});
