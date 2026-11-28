import { TRAIL_TEXT, glyphRelease, createGlyphSeed, glyphCloudPose, smoothstep } from './spectrum-trail.js';

const FRAMES = 32, VARIANTS = 2, COLUMNS = 8, PADDING = 64;
const FONT = '500 17px "Helvetica Neue", Arial, sans-serif';

// Pre-render the dissolve once per theme. Live frames then need only two image
// draws per name instead of simulating thousands of glyph pixels every frame.
export function createNameCloudAtlas(createCanvas, color, pixelRatio = 1) {
  const dpr = Math.max(1, Math.min(2, pixelRatio));
  const measuring = createCanvas(1, 1).getContext('2d'); measuring.font = FONT;
  const textWidth = Math.ceil(measuring.measureText(TRAIL_TEXT).width + 8), textHeight = 30;
  const mask = createCanvas(Math.ceil(textWidth * dpr), Math.ceil(textHeight * dpr));
  const paint = mask.getContext('2d', { willReadFrequently: true });
  paint.setTransform(dpr, 0, 0, dpr, 0, 0);
  paint.font = FONT; paint.textAlign = 'center'; paint.textBaseline = 'middle';
  paint.fillStyle = '#fff'; paint.fillText(TRAIL_TEXT, textWidth / 2, textHeight / 2);
  const original = paint.getImageData(0, 0, mask.width, mask.height);
  const colored = paint.createImageData(mask.width, mask.height);
  for (let i = 0; i < colored.data.length; i += 4) {
    colored.data[i] = colored.data[i + 1] = colored.data[i + 2] = 255;
  }

  const width = Math.ceil((textWidth + PADDING * 2) * dpr), height = Math.ceil((textHeight + PADDING * 2) * dpr);
  const atlas = createCanvas(width * COLUMNS, height * Math.ceil(FRAMES * VARIANTS / COLUMNS));
  const target = atlas.getContext('2d');
  const brush = createCanvas(24, 24), brushPaint = brush.getContext('2d');
  const fog = brushPaint.createRadialGradient(12, 12, 0, 12, 12, 12);
  fog.addColorStop(0, '#fff'); fog.addColorStop(.35, '#fff');
  fog.addColorStop(1, 'rgba(255, 255, 255, 0)');
  brushPaint.fillStyle = fog; brushPaint.fillRect(0, 0, 24, 24);
  const step = Math.max(1, Math.round(dpr * 1.2));
  const seedCounts = [];

  for (let variant = 0; variant < VARIANTS; variant++) {
    const seeds = [], releases = new Float32Array(mask.width * mask.height);
    for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) {
      releases[y * mask.width + x] = glyphRelease(x / dpr - textWidth / 2, y / dpr - textHeight / 2, x / mask.width, variant);
    }
    for (let y = 0; y < mask.height; y += step) for (let x = 0; x < mask.width; x += step) {
      let total = 0, weightedX = 0, weightedY = 0;
      for (let dy = 0; dy < step && y + dy < mask.height; dy++) for (let dx = 0; dx < step && x + dx < mask.width; dx++) {
        const alpha = original.data[((y + dy) * mask.width + x + dx) * 4 + 3];
        total += alpha; weightedX += (x + dx + .5) * alpha; weightedY += (y + dy + .5) * alpha;
      }
      if (total < 40) continue;
      const px = weightedX / total / dpr, py = weightedY / total / dpr;
      seeds.push(createGlyphSeed(px - textWidth / 2, py - textHeight / 2, Math.min(1, total / (255 * step * step) * 1.7), px / textWidth, variant));
    }
    seedCounts.push(seeds.length);
    for (let frame = 0; frame < FRAMES; frame++) {
      const progress = frame / (FRAMES - 1), index = variant * FRAMES + frame;
      const x = index % COLUMNS * width, y = Math.floor(index / COLUMNS) * height;
      for (let pixel = 0; pixel < releases.length; pixel++) {
        const release = releases[pixel];
        colored.data[pixel * 4 + 3] = original.data[pixel * 4 + 3] * (1 - smoothstep(release, release + .12, progress));
      }
      // Individual patches of the original strokes vanish where their particles
      // detach, rather than fading an intact word over unrelated confetti.
      paint.putImageData(colored, 0, 0);
      target.drawImage(mask, x + PADDING * dpr, y + PADDING * dpr);
      for (const seed of seeds) {
        const point = glyphCloudPose(seed, progress);
        if (point.alpha <= .001) continue;
        const size = point.size * 2.5 * dpr;
        target.globalAlpha = point.alpha;
        target.drawImage(brush, x + width / 2 + point.x * dpr - size / 2, y + height / 2 + point.y * dpr - size / 2, size, size);
      }
      target.globalAlpha = 1;
    }
  }
  // Tint the finished alpha mask once, so overlapping mist stays exactly in the
  // selected accent instead of accumulating color rounding at soft edges.
  target.globalCompositeOperation = 'source-in'; target.fillStyle = color;
  target.fillRect(0, 0, atlas.width, atlas.height);
  target.globalCompositeOperation = 'source-over';
  return { canvas: atlas, width, height, dpr, frames: FRAMES, columns: COLUMNS, variants: VARIANTS, color, seedCounts };
}

export function paintNameCloud(context, atlas, pose, variant = 0) {
  const frame = pose.progress * (atlas.frames - 1), lower = Math.floor(frame), mix = frame - lower;
  const width = atlas.width / atlas.dpr * pose.scale, height = atlas.height / atlas.dpr * pose.scale;
  context.save(); context.translate(pose.x, pose.y); context.rotate(pose.rotation);
  for (const [sample, weight] of [[lower, 1 - mix], [Math.min(atlas.frames - 1, lower + 1), mix]]) {
    if (!weight) continue;
    const index = variant * atlas.frames + sample;
    context.globalAlpha = pose.alpha * weight;
    context.drawImage(atlas.canvas, index % atlas.columns * atlas.width, Math.floor(index / atlas.columns) * atlas.height,
      atlas.width, atlas.height, -width / 2, -height / 2, width, height);
  }
  context.restore();
}
