export const SPECTRUM_DURATION_MS = 60_000;
export const TRAIL_TEXT = 'Wang Zihan';
export const MAX_TRAIL_STAMPS = 32;
const WORD_SPACING = 94;
const clamp = value => Math.max(0, Math.min(1, value));
export function smoothstep(from, to, value) {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

// Repeatable noise keeps each glyph's fragments stable between animation frames.
export function cloudNoise(x, y, seed = 0) {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

export function glyphRelease(x, y, horizontalProgress, variant = 0) {
  return .14 + cloudNoise(Math.floor(x / 1.8), Math.floor(y / 1.8), variant) * .2 + horizontalProgress * .07;
}

export function createGlyphSeed(x, y, opacity, horizontalProgress, variant = 0) {
  const noise = offset => cloudNoise(x + offset * 17, y - offset * 9, variant);
  return { x, y, opacity, release: glyphRelease(x, y, horizontalProgress, variant),
    dx: (noise(1) + noise(2) + noise(3) - 1.5) * 28,
    dy: (noise(4) + noise(5) + noise(6) - 1.5) * 19,
    curl: 5 + noise(7) * 8, phase: noise(8) * Math.PI * 2, size: .7 + noise(9) * .65 };
}

export function glyphCloudPose(seed, progress) {
  const release = smoothstep(seed.release, seed.release + .14, progress);
  const spread = smoothstep(seed.release, 1, progress);
  const expansion = 1 + spread * 3.4;
  const fade = Math.pow(1 - smoothstep(seed.release + .1, 1, progress), 1.15);
  return { x: seed.x + seed.dx * spread + Math.sin(seed.phase + spread * 5) * seed.curl * spread,
    y: seed.y + seed.dy * spread + Math.cos(seed.phase + spread * 4) * seed.curl * spread - 13 * spread * spread,
    // Expanding brushes overlap more pixels; dilute their opacity as they grow,
    // so the cloud gets lighter throughout dispersal rather than thickening.
    alpha: seed.opacity * release * fade * .72 / Math.pow(expansion, 1.5),
    size: seed.size * expansion };
}

// Sample the path, so fast movements leave a continuous trail instead of gaps.
export function createNameTrail(from, to, now, random = Math.random) {
  const dx = from ? to.x - from.x : 0, dy = from ? to.y - from.y : 0;
  const distance = Math.hypot(dx, dy);
  if (from && distance < WORD_SPACING) return [];
  const count = from ? Math.min(10, Math.floor(distance / WORD_SPACING)) : 1;
  const directionX = distance ? dx / distance : 1, directionY = distance ? dy / distance : 0;
  const particles = [];
  for (let step = 1; step <= count; step++) {
    const x = from ? from.x + dx * step / count : to.x;
    const y = from ? from.y + dy * step / count : to.y;
    particles.push({ text: TRAIL_TEXT, born: now, life: 1750 + random() * 350,
      x: x - directionX * 22, y: y - directionY * 12,
      vx: -directionX * (7 + random() * 8) + (random() - .5) * 8,
      vy: -5 - random() * 8, scale: .91 + random() * .13,
      rotation: (random() - .5) * .12, variant: random() < .5 ? 0 : 1 });
  }
  return particles;
}

export function liveTrail(particles, now) {
  return particles.filter(particle => now - particle.born < particle.life).slice(-MAX_TRAIL_STAMPS);
}

export function particlePose(particle, now) {
  const age = clamp((now - particle.born) / particle.life);
  return { x: particle.x + particle.vx * age,
    y: particle.y + particle.vy * age - age * age * 5,
    alpha: .86 * (1 - smoothstep(.85, 1, age)), progress: age,
    scale: particle.scale * (1 + smoothstep(.35, 1, age) * .06), rotation: particle.rotation * age };
}
