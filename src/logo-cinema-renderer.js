import { cloudNoise, smoothstep } from './spectrum-trail.js';
import { cinemaPhase, quoteLayout, typewriterState, visibleRowText, windParticlePose,
  TYPE_TOTAL_MS, WORKSPACE_FONT, CINEMA_DARK, CINEMA_PAPER } from './logo-cinema-timeline.js';
import { prepareVectorLogo, logoPlacement, drawVectorLogo } from './vector-logo.js';

const COLORS = ['#2b7a8c', '#526fac', '#8c61a6', '#b4678b', '#2b7a8c'];

export function createLogoCinemaRenderer({ createCanvas, Path, logo: vector, width, height, pixelRatio = 1, fontFamily = WORKSPACE_FONT }) {
  const dpr = Math.max(1, Math.min(2, pixelRatio)), viewport = { width, height };
  const logo = prepareVectorLogo(createCanvas, Path, vector);
  const measurement = createCanvas(1, 1).getContext('2d');
  const measure = (text, size) => { measurement.font = `500 ${size}px ${fontFamily}`; return measurement.measureText(text).width; };
  const layout = quoteLayout(width, height, measure), font = `500 ${layout.size}px ${fontFamily}`;
  const maskWidth = Math.ceil(layout.width * dpr), maskHeight = Math.ceil(layout.height * dpr);
  const mask = createCanvas(maskWidth, maskHeight), maskPaint = mask.getContext('2d', { willReadFrequently: true });
  const fullMask = createCanvas(maskWidth, maskHeight);
  let dissolution = null;

  function writeMask(state) {
    maskPaint.setTransform(dpr, 0, 0, dpr, 0, 0); maskPaint.clearRect(0, 0, layout.width, layout.height);
    maskPaint.fillStyle = '#fff'; maskPaint.font = font; maskPaint.textBaseline = 'alphabetic';
    for (const row of layout.rows) maskPaint.fillText(visibleRowText(row, state), row.x, row.y + layout.size * .95);
  }
  writeMask(typewriterState(TYPE_TOTAL_MS)); fullMask.getContext('2d').drawImage(mask, 0, 0);

  function colorMask(time, state = null) {
    if (state) writeMask(state);
    else { maskPaint.setTransform(1, 0, 0, 1, 0, 0); maskPaint.clearRect(0, 0, maskWidth, maskHeight); maskPaint.drawImage(fullMask, 0, 0); }
    maskPaint.setTransform(dpr, 0, 0, dpr, 0, 0);
    const shift = (Math.sin(time / 1800) * .25 + .3) * layout.width;
    const gradient = maskPaint.createLinearGradient(-shift, 0, layout.width * 1.7 - shift, layout.height * .4);
    COLORS.forEach((color, index) => gradient.addColorStop(index / (COLORS.length - 1), color));
    maskPaint.globalCompositeOperation = 'source-in'; maskPaint.fillStyle = gradient;
    maskPaint.fillRect(0, 0, layout.width, layout.height); maskPaint.globalCompositeOperation = 'source-over';
  }

  function caretBox(state) {
    const rows = layout.rows.filter(row => row.group === state.caretGroup);
    const count = state.caretGroup === 'prefix' ? state.prefixCount : state.suffixCount;
    const row = rows.find(row => count <= row.start + [...row.text].length) || rows.at(-1);
    measurement.font = font;
    return { x: layout.x + row.x + measurement.measureText(visibleRowText(row, state)).width + layout.size * .07,
      y: layout.y + row.y + layout.size * .08, width: Math.max(2, layout.size * .035), height: layout.size * .98 };
  }

  function releaseAt(x, y) { return cloudNoise(Math.floor(x / dpr / 2), Math.floor(y / dpr / 2)) * .18 + x / maskWidth * .12; }
  function prepareDissolution() {
    colorMask(TYPE_TOTAL_MS);
    const original = maskPaint.getImageData(0, 0, maskWidth, maskHeight), current = maskPaint.createImageData(maskWidth, maskHeight);
    current.data.set(original.data);
    const releases = new Float32Array(maskWidth * maskHeight), seeds = [], brushes = new Map();
    for (let y = 0; y < maskHeight; y++) for (let x = 0; x < maskWidth; x++) releases[y * maskWidth + x] = releaseAt(x, y);
    let ink = 0;
    for (let i = 3; i < original.data.length; i += 4) if (original.data[i] > 24) ink++;
    const step = Math.max(1, Math.ceil(Math.sqrt(ink / 3500)));
    for (let y = 0; y < maskHeight; y += step) for (let x = 0; x < maskWidth; x += step) {
      const offset = (y * maskWidth + x) * 4, opacity = original.data[offset + 3] / 255;
      if (opacity < .1) continue;
      const rgb = [0, 1, 2].map(index => Math.round(original.data[offset + index] / 24) * 24), key = rgb.join(',');
      if (!brushes.has(key)) {
        const brush = createCanvas(12, 12), context = brush.getContext('2d');
        const gradient = context.createRadialGradient(6, 6, 0, 6, 6, 6);
        gradient.addColorStop(0, `rgba(${key},1)`); gradient.addColorStop(.35, `rgba(${key},.85)`); gradient.addColorStop(1, `rgba(${key},0)`);
        context.fillStyle = gradient; context.fillRect(0, 0, 12, 12); brushes.set(key, brush);
      }
      const noise = index => cloudNoise(x + index * 17, y - index * 13);
      seeds.push({ x: layout.x + x / dpr, y: layout.y + y / dpr, opacity,
        release: releases[y * maskWidth + x], speed: noise(1), lift: (noise(2) - .5) * height * .11,
        curl: 8 + noise(3) * 25, phase: noise(4) * Math.PI * 2, size: .8 + noise(5) * 1.1, brush: brushes.get(key) });
    }
    dissolution = { original, current, releases, seeds };
  }

  function drawDissolution(context, progress) {
    const { original, current, releases, seeds } = dissolution;
    for (let pixel = 0; pixel < releases.length; pixel++) {
      current.data[pixel * 4 + 3] = original.data[pixel * 4 + 3] * (1 - smoothstep(releases[pixel], releases[pixel] + .16, progress));
    }
    maskPaint.putImageData(current, 0, 0); context.drawImage(mask, layout.x, layout.y, layout.width, layout.height);
    for (const seed of seeds) {
      const pose = windParticlePose(seed, progress, width);
      if (pose.alpha < .002) continue;
      context.globalAlpha = pose.alpha; context.drawImage(seed.brush, pose.x - pose.size, pose.y - pose.size, pose.size * 2, pose.size * 2);
    }
    context.globalAlpha = 1;
  }

  function draw(context, elapsed, reduced = false) {
    context.clearRect(0, 0, width, height);
    const phase = reduced ? elapsed < 3000 ? { name: 'static', progress: 0 } : elapsed < 3600
      ? { name: 'return', progress: (elapsed - 3000) / 600 } : { name: 'done', progress: 1 } : cinemaPhase(elapsed);
    if (phase.name === 'done') return phase;
    if (phase.name === 'darken') {
      context.fillStyle = `rgba(0,0,0,${smoothstep(0, 1, phase.progress)})`; context.fillRect(0, 0, width, height); return phase;
    }
    context.fillStyle = phase.name === 'logo' || phase.name === 'zoom' ? CINEMA_DARK : CINEMA_PAPER;
    context.globalAlpha = phase.name === 'return' ? 1 - smoothstep(0, 1, phase.progress) : 1;
    context.fillRect(0, 0, width, height); context.globalAlpha = 1;
    if (phase.name === 'logo' || phase.name === 'zoom') {
      const placement = logoPlacement(logo, viewport, phase.name === 'zoom' ? phase.progress : 0);
      context.globalAlpha = phase.name === 'logo' ? smoothstep(0, 1, phase.progress) : 1;
      drawVectorLogo(context, logo, placement); context.globalAlpha = 1;
    } else if (phase.name === 'type' || phase.name === 'static') {
      const time = phase.name === 'type' ? phase.progress * TYPE_TOTAL_MS : 0;
      const state = phase.name === 'type' ? typewriterState(time) : null;
      phase.typingPart = state?.part || '';
      phase.caretVisible = Boolean(state?.caretVisible);
      colorMask(time, state); context.drawImage(mask, layout.x, layout.y, layout.width, layout.height);
      if (state?.caretVisible) {
        const caret = caretBox(state); context.fillStyle = COLORS[1];
        context.fillRect(caret.x, caret.y, caret.width, caret.height);
      }
    } else if (phase.name === 'dissolve') drawDissolution(context, phase.progress);
    return phase;
  }
  prepareDissolution();
  return { draw, logo, layout, fontFamily, caretBox, get particleCount() { return dissolution.seeds.length; } };
}
