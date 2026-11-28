import { smoothstep } from './spectrum-trail.js';

export const CLICK_RIPPLE_DURATION_MS = 1660;
export const MAX_CLICK_RIPPLES = 5;
export const RIPPLE_HUE_STEP = 18;
const ECHO_DELAY = 130;

export function createClickRipple(point, viewport, index, now, color) {
  const x = Math.max(0, Math.min(viewport.width, point.x));
  const y = Math.max(0, Math.min(viewport.height, point.y));
  // The origin may be anywhere, including a corner. Size against the farthest
  // corner rather than the screen center so every click can cross the screen.
  const radius = Math.hypot(Math.max(x, viewport.width - x), Math.max(y, viewport.height - y));
  return { x, y, radius, index, born: now, life: CLICK_RIPPLE_DURATION_MS,
    hue: index % 20 * RIPPLE_HUE_STEP, color };
}

export function liveClickRipples(ripples, now) {
  return ripples.filter(ripple => now - ripple.born < ripple.life).slice(-MAX_CLICK_RIPPLES);
}

export function clickRipplePose(ripple, now, echo = 0) {
  const elapsed = now - ripple.born - echo * ECHO_DELAY;
  const duration = ripple.life - ECHO_DELAY;
  if (elapsed <= 0 || elapsed >= duration) return { radius: 0, alpha: 0 };
  const progress = elapsed / duration;
  const travel = 1 - Math.pow(1 - progress, 2.25);
  return { radius: ripple.radius * 1.12 * travel,
    alpha: smoothstep(0, .055, progress) * (1 - smoothstep(.3, 1, progress)) * (echo ? .4 : .74) };
}

// Older color parsers retain a theme-relative, softly saturated fallback.
export function fallbackRippleColor(accent, index) {
  const hex = /^#[0-9a-f]{6}$/i.test(accent) ? accent : '#00bcda';
  const [r, g, b] = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), difference = high - low;
  let hue = 188;
  if (difference) {
    hue = high === r ? (g - b) / difference : high === g ? (b - r) / difference + 2 : (r - g) / difference + 4;
    hue = (hue * 60 + 360) % 360;
  }
  return `hsl(${(hue + index * RIPPLE_HUE_STEP) % 360} 44% 70%)`;
}

export function paintClickRipple(context, ripple, now, viewport, gain = 1) {
  const ink = alpha => `rgba(${ripple.color.join(',')},${alpha})`;
  context.save();
  for (let echo = 0; echo < 2; echo++) {
    const pose = clickRipplePose(ripple, now, echo);
    if (pose.alpha < .001 || pose.radius < .5) continue;
    const { x, y } = ripple, radius = pose.radius;
    const water = context.createRadialGradient(x, y, 0, x, y, radius);
    // A clear center, broad translucent shoulders, and paired fine highlights
    // give the wave depth without an opaque flash or a saturated color wash.
    for (const [stop, color] of [
      [0, ink(0)], [.45, ink(0)], [.57, ink(.015)], [.64, ink(.08)],
      [.668, ink(.17)], [.69, ink(.025)], [.73, ink(0)], [.79, ink(.025)],
      [.824, ink(.19)], [.831, 'rgba(255,255,255,.32)'], [.842, ink(.04)],
      [.88, ink(0)], [.938, ink(.04)], [.966, ink(.28)],
      [.971, 'rgba(255,255,255,.46)'], [.978, ink(.13)], [.994, ink(.02)], [1, ink(0)],
    ]) water.addColorStop(stop, color);
    context.globalAlpha = pose.alpha * gain;
    context.fillStyle = water;
    const left = Math.max(0, x - radius), top = Math.max(0, y - radius);
    const right = Math.min(viewport.width, x + radius), bottom = Math.min(viewport.height, y + radius);
    context.fillRect(left, top, right - left, bottom - top);
  }
  context.restore();
}
