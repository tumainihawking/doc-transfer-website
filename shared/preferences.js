export const TONES = [
  { id: 'cyan', name: '冰川蓝', accent: '#00BCDA', soft: '#B7E5F3' },
  { id: 'violet', name: '雾紫', accent: '#9B8BF5', soft: '#E9E4FF' },
  { id: 'mint', name: '松绿', accent: '#68B79A', soft: '#DEF1E8' },
  { id: 'rose', name: '柔粉', accent: '#DD9AB5', soft: '#F9E6EE' },
  { id: 'slate', name: '岩灰', accent: '#91A3B8', soft: '#E5EBF2' },
];

export const DEFAULT_PREFERENCES = {
  appearance: 'light', tone: 'cyan', accent: '#00BCDA', reduceMotion: false, sidebarCollapsed: false,
};

export function validatePreferences(patch, current = DEFAULT_PREFERENCES) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('偏好设置格式不正确。');
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULT_PREFERENCES, key)) throw new Error('存在不支持的设置项。');
    if (key === 'appearance' && !['light', 'dark', 'system'].includes(value)) throw new Error('请选择有效的外观模式。');
    if (key === 'tone' && ![...TONES.map(t => t.id), 'custom'].includes(value)) throw new Error('请选择有效的主题色。');
    if (key === 'accent' && (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value))) throw new Error('主题色需要是六位十六进制颜色。');
    if (['reduceMotion', 'sidebarCollapsed'].includes(key) && typeof value !== 'boolean') throw new Error('设置值不正确。');
    next[key] = key === 'accent' ? value.toUpperCase() : value;
  }
  return next;
}

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (hex, target, weight) => `#${rgb(hex).map((v, i) => Math.round(v * (1 - weight) + rgb(target)[i] * weight).toString(16).padStart(2, '0')).join('')}`;
const luminance = hex => rgb(hex).map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);

export function themeValues(preferences = DEFAULT_PREFERENCES, dark = false) {
  const tone = TONES.find(t => t.id === preferences.tone);
  const accent = tone?.accent || preferences.accent;
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  let ink = mix(accent, dark ? '#FFFFFF' : '#071922', dark ? .28 : .48);
  for (let step = 0; step < 12 && contrast(ink, dark ? '#111923' : '#FFFFFF') < 4.5; step++) ink = mix(ink, dark ? '#FFFFFF' : '#071922', .14);
  return {
    accent, soft: tone?.soft || mix(accent, '#FFFFFF', .78),
    ink,
    foreground: contrast(accent, '#10232B') >= 4.5 ? '#10232B' : contrast(accent, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#000000',
    rgb: rgb(accent).join(', '),
  };
}
