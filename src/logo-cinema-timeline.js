import { smoothstep } from './spectrum-trail.js';

export const TYPE_PREFIX = '努力不是为了万无一失，而是为了';
export const TYPE_SUFFIX = '不留遗憾！';
export const CINEMA_QUOTE = TYPE_PREFIX + TYPE_SUFFIX;
export const TYPE_PREFIX_MS = 2000;
export const TYPE_PAUSE_MS = 2000;
export const TYPE_SUFFIX_MS = 1000;
export const TYPE_TOTAL_MS = TYPE_PREFIX_MS + TYPE_PAUSE_MS + TYPE_SUFFIX_MS;
export const WORKSPACE_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
export const CINEMA_DARK = '#000000';
export const CINEMA_PAPER = '#ffffff';
export const CINEMA_PHASES = [
  { name: 'darken', duration: 650 },
  { name: 'logo', duration: 900 },
  { name: 'zoom', duration: 800 },
  { name: 'type', duration: TYPE_TOTAL_MS },
  { name: 'dissolve', duration: 2500 },
  { name: 'return', duration: 2000 },
];
export const CINEMA_TOTAL_MS = CINEMA_PHASES.reduce((total, phase) => total + phase.duration, 0);

export function cinemaPhase(elapsed) {
  let start = 0;
  for (const phase of CINEMA_PHASES) {
    if (elapsed < start + phase.duration) return { ...phase, start, progress: Math.max(0, (elapsed - start) / phase.duration) };
    start += phase.duration;
  }
  return { name: 'done', start, duration: 0, progress: 1 };
}

export function typewriterState(elapsed) {
  const first = [...TYPE_PREFIX].length, last = [...TYPE_SUFFIX].length;
  if (elapsed < TYPE_PREFIX_MS) return { prefixCount: Math.max(0, Math.floor(elapsed / TYPE_PREFIX_MS * first)), suffixCount: 0,
    caretGroup: 'prefix', caretVisible: true, part: 'prefix' };
  const pauseEnd = TYPE_PREFIX_MS + TYPE_PAUSE_MS;
  if (elapsed < pauseEnd) return { prefixCount: first, suffixCount: 0, caretGroup: 'prefix',
    caretVisible: Math.floor((elapsed - TYPE_PREFIX_MS) / 450) % 2 === 0, part: 'pause' };
  return { prefixCount: first, suffixCount: Math.min(last, Math.floor((elapsed - pauseEnd) / (TYPE_SUFFIX_MS / last)) + 1),
    caretGroup: 'suffix', caretVisible: elapsed < TYPE_TOTAL_MS, part: elapsed < TYPE_TOTAL_MS ? 'suffix' : 'done' };
}

export function visibleRowText(row, state) {
  const count = row.group === 'prefix' ? state.prefixCount : state.suffixCount;
  return [...row.text].slice(0, Math.max(0, count - row.start)).join('');
}

export function quoteLayout(width, height, measure = (text, size) => [...text].length * size) {
  const comma = TYPE_PREFIX.indexOf('，') + 1;
  const parts = width < 700 ? [TYPE_PREFIX.slice(0, comma), TYPE_PREFIX.slice(comma)] : [TYPE_PREFIX];
  let start = 0;
  const rows = parts.map(text => { const row = { text, group: 'prefix', start }; start += [...text].length; return row; });
  rows.push({ text: TYPE_SUFFIX, group: 'suffix', start: 0 });
  const maxChars = Math.max(...rows.map(row => [...row.text].length));
  let size = Math.min(64, width * .83 / maxChars, height * .115);
  let widths = rows.map(row => measure(row.text, size));
  if (Math.max(...widths) > width * .83) { size *= width * .83 / Math.max(...widths); widths = rows.map(row => measure(row.text, size)); }
  const padding = Math.ceil(size * .2 + 3), boxWidth = Math.ceil(Math.max(...widths) + padding * 2);
  const lineHeight = size * 1.5, boxHeight = Math.ceil((rows.length - 1) * lineHeight + size * 1.3);
  return { width: boxWidth, height: boxHeight, size, rows: rows.map((row, index) => ({ ...row, width: widths[index],
    x: (boxWidth - widths[index]) / 2, y: index * lineHeight + size * .08 })),
    x: (width - boxWidth) / 2, y: (height - boxHeight) / 2 };
}

export function windParticlePose(seed, progress, viewportWidth) {
  const local = Math.max(0, Math.min(1, (progress - seed.release) / (1 - seed.release)));
  const travel = Math.pow(local, 1.45);
  return { x: seed.x + viewportWidth * (.3 + seed.speed * .65) * travel,
    y: seed.y + seed.lift * local + Math.sin(seed.phase + local * 7) * seed.curl * local,
    alpha: seed.opacity * smoothstep(0, .09, local) * Math.pow(1 - smoothstep(.15, 1, local), 1.2),
    size: seed.size * (1 + local * .65) };
}
