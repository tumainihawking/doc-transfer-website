import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { createSpectrumClock, pauseSpectrumClock, resumeSpectrumClock, spectrumRemaining } from '../src/spectrum-clock.js';
import { cinemaPhase, CINEMA_PHASES, CINEMA_TOTAL_MS, CINEMA_QUOTE, TYPE_PREFIX, TYPE_SUFFIX,
  TYPE_TOTAL_MS, typewriterState, visibleRowText, quoteLayout, windParticlePose, WORKSPACE_FONT } from '../src/logo-cinema-timeline.js';
import { createLogoCinemaRenderer } from '../src/logo-cinema-renderer.js';
import { parseLogoSvg, prepareVectorLogo, logoPlacement, drawVectorLogo } from '../src/vector-logo.js';

const svg = await readFile(new URL('../public/portrait_logo.svg', import.meta.url), 'utf8');
const vector = parseLogoSvg(svg);
const typingStart = CINEMA_PHASES.slice(0, 3).reduce((sum, phase) => sum + phase.duration, 0);

function scene(width = 960, height = 540) {
  const canvas = createCanvas(width, height), context = canvas.getContext('2d');
  const renderer = createLogoCinemaRenderer({ createCanvas, Path: Path2D, logo: vector, width, height });
  const pixels = () => context.getImageData(0, 0, width, height).data;
  return { renderer, context, pixels, width, height };
}
function darkPixels(pixels, viewportWidth, box) {
  let count = 0;
  for (let y = Math.ceil(box.y); y < box.y + box.height; y++) for (let x = Math.ceil(box.x); x < box.x + box.width; x++) {
    const offset = (y * viewportWidth + x) * 4;
    if (Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2]) < 220) count++;
  }
  return count;
}

test('the remaining minute stays frozen through the whole movie and resumes without resetting', () => {
  let clock = pauseSpectrumClock(createSpectrumClock(1000), 16000);
  assert.equal(spectrumRemaining(clock, 1000000), 45000);
  assert.equal(pauseSpectrumClock(clock, 999999), clock);
  const resumeAt = 16000 + CINEMA_TOTAL_MS;
  clock = resumeSpectrumClock(clock, resumeAt);
  assert.equal(clock.until, resumeAt + 45000);
  assert.equal(spectrumRemaining(clock, resumeAt + 5000), 40000);
  clock = resumeSpectrumClock(pauseSpectrumClock(clock, resumeAt + 5000), resumeAt + 7000);
  assert.equal(spectrumRemaining(clock, resumeAt + 7000), 40000);
  assert.equal(resumeSpectrumClock(null, 1), null);
});

test('the movie uses a fast zoom, a five-second typewriter, 2.5-second wind and two-second reveal', () => {
  assert.equal(CINEMA_PHASES.find(phase => phase.name === 'zoom').duration, 800);
  assert.deepEqual(CINEMA_PHASES.slice(3).map(phase => [phase.name, phase.duration]),
    [['type', 5000], ['dissolve', 2500], ['return', 2000]]);
  let elapsed = 0;
  for (const phase of CINEMA_PHASES) {
    assert.equal(cinemaPhase(elapsed).name, phase.name);
    assert.equal(cinemaPhase(elapsed + phase.duration - .001).name, phase.name);
    elapsed += phase.duration;
  }
  assert.equal(elapsed, CINEMA_TOTAL_MS);
  assert.equal(cinemaPhase(elapsed).name, 'done');
});

test('typing stops after the exact prefix for two seconds with a blinking caret, then types the ending', () => {
  assert.equal(CINEMA_QUOTE, '努力不是为了万无一失，而是为了不留遗憾！');
  assert.ok(typewriterState(1000).prefixCount > 0 && typewriterState(1000).prefixCount < [...TYPE_PREFIX].length);
  for (const elapsed of [2000, 2500, 3000, 3500, 3999]) {
    const state = typewriterState(elapsed);
    assert.equal(state.part, 'pause');
    assert.equal(state.prefixCount, [...TYPE_PREFIX].length);
    assert.equal(state.suffixCount, 0);
    assert.equal(state.caretGroup, 'prefix');
  }
  assert.equal(typewriterState(2100).caretVisible, true);
  assert.equal(typewriterState(2750).caretVisible, false);
  assert.equal(typewriterState(3100).caretVisible, true);
  assert.equal(typewriterState(4000).suffixCount, 1);
  assert.equal(typewriterState(4800).suffixCount, [...TYPE_SUFFIX].length);
  assert.equal(typewriterState(TYPE_TOTAL_MS).caretVisible, false);
  const rows = quoteLayout(960, 540).rows;
  assert.equal(rows.map(row => visibleRowText(row, typewriterState(TYPE_TOTAL_MS))).join(''), CINEMA_QUOTE);
});

test('the uploaded SVG paths and holes are preserved and are rendered directly as white vectors', () => {
  assert.deepEqual(vector.viewBox, [0, 0, 1254, 1254]);
  assert.equal(vector.paths.length, 1);
  assert.equal(vector.paths[0].fillRule, 'evenodd');
  assert.ok(vector.paths[0].d.length > 60000);
  const logo = prepareVectorLogo(createCanvas, Path2D, vector);
  assert.equal(logo.canvas, undefined, 'visible logo is not a scaled raster');
  assert.ok(logo.paths.every(item => item.path instanceof Path2D));
  assert.ok(Math.abs(logo.focus.x / logo.width - .5) <= .12);
  for (const viewport of [{ width: 640, height: 360 }, { width: 390, height: 844 }]) {
    const canvas = createCanvas(viewport.width, viewport.height), context = canvas.getContext('2d');
    context.fillStyle = '#000'; context.fillRect(0, 0, viewport.width, viewport.height);
    drawVectorLogo(context, logo, logoPlacement(logo, viewport, 1));
    const result = context.getImageData(0, 0, viewport.width, viewport.height).data;
    assert.ok(result.every(channel => channel === 255), 'central white silhouette fills every screen corner');
  }
});

test('the zoom accelerates strongly as it approaches the full-white frame', () => {
  const logo = prepareVectorLogo(createCanvas, Path2D, vector), viewport = { width: 1280, height: 720 };
  const scales = Array.from({ length: 11 }, (_, index) => logoPlacement(logo, viewport, index / 10).scale);
  const increments = scales.slice(1).map((scale, index) => scale - scales[index]);
  assert.ok(increments.every((step, index) => index === 0 || step > increments[index - 1]));
  assert.ok(increments.at(-1) > increments[0] * 50);
});

test('the quote uses the workspace font and the actual caret blinks without revealing the suffix early', () => {
  const { renderer, context, pixels, width, height } = scene();
  assert.equal(renderer.fontFamily, WORKSPACE_FONT);
  const layout = renderer.layout, suffix = layout.rows.find(row => row.group === 'suffix');
  assert.ok(Math.abs(layout.x + layout.width / 2 - width / 2) < 1);
  assert.ok(Math.abs(layout.y + layout.height / 2 - height / 2) < 1);
  const pause = renderer.draw(context, typingStart + 2100);
  assert.equal(pause.typingPart, 'pause');
  assert.equal(pause.caretVisible, true);
  const caret = renderer.caretBox(typewriterState(2100));
  assert.ok(darkPixels(pixels(), width, caret) > 0);
  const suffixBox = { x: layout.x + suffix.x, y: layout.y + suffix.y, width: suffix.width, height: layout.size * 1.1 };
  assert.equal(darkPixels(pixels(), width, suffixBox), 0);
  assert.equal(renderer.draw(context, typingStart + 2750).caretVisible, false);
  assert.equal(darkPixels(pixels(), width, caret), 0);
  renderer.draw(context, typingStart + 4900);
  assert.ok(darkPixels(pixels(), width, suffixBox) > 100);
  assert.equal(quoteLayout(390, 844).rows.length, 3);
});

test('the completed system-font text becomes rightward wind particles and fades away', () => {
  const seed = { x: 120, y: 220, opacity: .9, release: .1, speed: .6, lift: 4, curl: 12, phase: .5, size: 1 };
  const early = windParticlePose(seed, .2, 1000), late = windParticlePose(seed, .8, 1000), end = windParticlePose(seed, 1, 1000);
  assert.ok(early.x > seed.x && late.x > early.x);
  assert.ok(early.alpha > late.alpha);
  assert.equal(end.alpha, 0);
  const { renderer, context } = scene(640, 360);
  renderer.draw(context, typingStart + TYPE_TOTAL_MS + 500);
  assert.ok(renderer.particleCount > 300 && renderer.particleCount < 4500);
});

test('the white overlay gradually reveals the original page and finishes with a clear canvas', () => {
  const { renderer, context, pixels } = scene(320, 180), start = CINEMA_TOTAL_MS - 2000;
  renderer.draw(context, start); assert.deepEqual(Array.from(pixels().slice(0, 4)), [255, 255, 255, 255]);
  renderer.draw(context, start + 1000); assert.ok(Math.abs(pixels()[3] - 128) <= 1);
  assert.equal(renderer.draw(context, CINEMA_TOTAL_MS).name, 'done');
  assert.ok(pixels().every(channel => channel === 0));
  assert.equal(renderer.draw(context, 3600, true).name, 'done');
});
