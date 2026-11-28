import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { createClickRipple, liveClickRipples, clickRipplePose, paintClickRipple, fallbackRippleColor,
  CLICK_RIPPLE_DURATION_MS, MAX_CLICK_RIPPLES } from '../src/spectrum-click-ripple.js';

test('a ripple from any screen edge reaches all four corners on wide and narrow screens', () => {
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 390, height: 844 }, { width: 800, height: 800 }]) {
    for (const point of [{ x: 0, y: 0 }, { x: viewport.width, y: 0 },
      { x: viewport.width / 2, y: viewport.height / 2 }, { x: viewport.width - 5, y: viewport.height - 5 }]) {
      const ripple = createClickRipple(point, viewport, 0, 100, [120, 170, 195]);
      const pose = clickRipplePose(ripple, 100 + ripple.life * .75);
      assert.ok(pose.alpha > 0, 'wave is visible when it reaches the corners');
      for (const x of [0, viewport.width]) for (const y of [0, viewport.height]) {
        assert.ok(pose.radius * .966 >= Math.hypot(x - point.x, y - point.y));
      }
    }
  }
});

test('each click advances the opening water hue sequence and supports custom themes', () => {
  const ripples = Array.from({ length: 21 }, (_, index) => createClickRipple({ x: 10, y: 10 }, { width: 100, height: 100 }, index, 0, [120, 170, 195]));
  assert.equal(ripples[0].hue, 0);
  assert.ok(ripples.slice(1).every((ripple, index) => ripple.hue !== ripples[index].hue));
  assert.equal(ripples[20].hue, ripples[0].hue);
  assert.notEqual(fallbackRippleColor('#00bcda', 0), fallbackRippleColor('#de6498', 0));
  assert.notEqual(fallbackRippleColor('#00bcda', 0), fallbackRippleColor('#00bcda', 1));
  assert.equal(fallbackRippleColor('#00bcda', 0), fallbackRippleColor('#00bcda', 20));
});

test('rapid clicks retain the newest bounded set and every wave expires', () => {
  let ripples = [];
  for (let index = 0; index < 100; index++) {
    const now = index * 5;
    ripples = liveClickRipples([...ripples, createClickRipple({ x: 100, y: 100 }, { width: 800, height: 600 }, index, now, [120, 170, 195])], now);
    assert.ok(ripples.length <= MAX_CLICK_RIPPLES);
  }
  assert.equal(ripples.at(-1).index, 99);
  assert.deepEqual(liveClickRipples(ripples, 500 + CLICK_RIPPLE_DURATION_MS), []);
});

test('both echoes expand continuously, fade completely, and never draw before their start', () => {
  const ripple = createClickRipple({ x: 200, y: 200 }, { width: 800, height: 600 }, 0, 1000, [120, 170, 195]);
  for (const echo of [0, 1]) {
    assert.equal(clickRipplePose(ripple, 900, echo).alpha, 0);
    const early = clickRipplePose(ripple, 1300, echo), late = clickRipplePose(ripple, 1900, echo);
    assert.ok(early.radius > 0 && late.radius > early.radius);
    assert.ok(late.alpha > 0 && late.alpha < early.alpha);
    assert.equal(clickRipplePose(ripple, 1000 + ripple.life, echo).alpha, 0);
  }
});

test('water bands render with a clear center, translucent highlights, and no residue after expiry', () => {
  const viewport = { width: 640, height: 360 }, canvas = createCanvas(viewport.width, viewport.height), context = canvas.getContext('2d');
  const ripple = createClickRipple({ x: 320, y: 180 }, viewport, 0, 0, [120, 170, 195]);
  paintClickRipple(context, ripple, 500, viewport);
  const pixels = context.getImageData(0, 0, viewport.width, viewport.height).data;
  assert.equal(pixels[(180 * 640 + 320) * 4 + 3], 0, 'the content at the center remains clear');
  let count = 0, peak = 0;
  for (let i = 3; i < pixels.length; i += 4) { if (pixels[i] > 0) count++; peak = Math.max(peak, pixels[i]); }
  assert.ok(count > 1000, 'visible full-size water bands');
  assert.ok(peak > 20 && peak < 150, 'restrained translucent color');
  context.clearRect(0, 0, viewport.width, viewport.height);
  paintClickRipple(context, ripple, CLICK_RIPPLE_DURATION_MS, viewport);
  assert.ok(context.getImageData(0, 0, viewport.width, viewport.height).data.every(channel => channel === 0));
});
