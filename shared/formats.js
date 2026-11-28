export const FORMATS = [
  { id: 'mp3', category: 'audio', name: 'MP3', description: '通用音频，小巧易分享' },
  { id: 'wav', category: 'audio', name: 'WAV', description: '未压缩音频，适合后期' },
  { id: 'flac', category: 'audio', name: 'FLAC', description: '无损压缩，保留音质' },
  { id: 'm4a', category: 'audio', name: 'M4A', description: 'AAC 编码，兼顾音质与体积' },
  { id: 'aac', category: 'audio', name: 'AAC', description: '高效编码的音频流' },
  { id: 'ogg', category: 'audio', name: 'OGG', description: 'Vorbis 音频，适合网页与分享' },
  { id: 'opus', category: 'audio', name: 'Opus', description: '高效音频编码，适合语音与音乐' },
  { id: 'aiff', category: 'audio', name: 'AIFF', description: '未压缩音频，适合音频制作' },
  { id: 'wma', category: 'audio', name: 'WMA', description: 'Windows Media 音频' },
  { id: 'm4b', category: 'audio', name: 'M4B', description: 'AAC 有声读物容器，不保留章节' },
  { id: 'caf', category: 'audio', name: 'CAF', description: 'Apple Core Audio，导出无损 ALAC' },
  { id: 'ac3', category: 'audio', name: 'AC3', description: 'Dolby Digital 音频，导出双声道' },
  { id: 'wv', category: 'audio', name: 'WavPack', description: '无损音频压缩，扩展名 .wv' },
  { id: 'mp4', category: 'video', name: 'MP4', description: 'H.264 视频，广泛兼容' },
  { id: 'mov', category: 'video', name: 'MOV', description: 'QuickTime 视频容器' },
  { id: 'mkv', category: 'video', name: 'MKV', description: 'Matroska 容器，导出 H.264 视频' },
  { id: 'webm', category: 'video', name: 'WebM', description: 'VP9 与 Opus，适合网页播放' },
  { id: 'avi', category: 'video', name: 'AVI', description: 'MPEG-4 与 MP3，兼容传统播放器' },
  { id: 'm4v', category: 'video', name: 'M4V', description: 'MPEG-4 容器，不支持受 DRM 保护的视频' },
  { id: 'wmv', category: 'video', name: 'WMV', description: 'Windows Media 视频与音频' },
  { id: 'flv', category: 'video', name: 'FLV', description: 'H.264 与 AAC 的视频容器' },
  { id: 'mpg', category: 'video', name: 'MPEG', description: 'MPEG-2 视频，导出为 .mpg / 25 fps' },
  { id: 'ts', category: 'video', name: 'TS', description: 'MPEG-TS 容器，支持 MTS / M2TS 导入' },
  { id: '3gp', category: 'video', name: '3GP', description: '3GPP 视频容器，导出 H.264 与 AAC' },
  { id: 'jpg', category: 'image', name: 'JPG', description: '小体积图片，适合照片' },
  { id: 'jpeg', category: 'image', name: 'JPEG', description: '与 JPG 相同的图片格式' },
  { id: 'png', category: 'image', name: 'PNG', description: '无损图片，支持透明背景' },
  { id: 'tiff', category: 'image', name: 'TIFF', description: '无损图片，适合印刷与存档' },
  { id: 'webp', category: 'image', name: 'WebP', description: '轻量网页图片，支持透明背景' },
  { id: 'avif', category: 'image', name: 'AVIF', description: '高效图片压缩，支持透明背景' },
  { id: 'gif', category: 'image', name: 'GIF', description: '导入动图取首帧；导出静态 GIF' },
  { id: 'bmp', category: 'image', name: 'BMP', description: '通用位图，导出使用白色背景' },
  { id: 'ico', category: 'image', name: 'ICO', description: '透明图标，导出为 256 × 256 像素' },
  { id: 'heic', category: 'image', name: 'HEIC', description: '手机照片，读取主图；导出 8 位静态图片' },
  { id: 'heif', category: 'image', name: 'HEIF', description: 'HEVC 图片容器，支持透明背景' },
  { id: 'raw', category: 'image', name: 'RAW', description: '相机原始文件，仅支持导入', inputOnly: true },
  { id: 'psd', category: 'image', name: 'PSD', description: '读取合成图，导出为单图层' },
  { id: 'svg', category: 'image', name: 'SVG', description: '矢量图导入；导出为嵌入式图片' },
  { id: 'pdf', category: 'document', name: 'PDF', description: '图片与文本转文档；可导出 Word、文本和图片' },
  { id: 'docx', category: 'document', name: 'Word', description: 'PDF / Markdown / TXT 导出 DOCX', outputOnly: true },
  { id: 'txt', category: 'document', name: 'TXT', description: '最多 5 MB，可转 PDF、Word 或 Markdown' },
  { id: 'md', category: 'document', name: 'Markdown', description: '.md / .markdown，最多 5 MB，可转 PDF、Word 或 TXT' },
];

// Keep JPG and JPEG as distinct choices, matching the requested extensions.
export const RAW_EXTENSIONS = ['raw', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'rw2', 'orf', 'pef', 'srw'];
const EXTENSION_ALIASES = { tif: 'tiff', jfif: 'jpg', jpe: 'jpg', wave: 'wav', aif: 'aiff', aifc: 'aiff', oga: 'ogg',
  mpeg: 'mpg', mts: 'ts', m2ts: 'ts', markdown: 'md', mdown: 'md', mkd: 'md' };
export const ALL_EXTENSIONS = [...FORMATS.filter(f => !f.outputOnly).map(f => f.id), ...Object.keys(EXTENSION_ALIASES), ...RAW_EXTENSIONS.filter(f => f !== 'raw')];
export const ACCEPT = ALL_EXTENSIONS.map(x => `.${x}`).join(',');
export const MAX_FILE_SIZE_MB = 150;
export const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;
export const MAX_TEXT_FILE_SIZE_MB = 5;
export const MAX_TEXT_FILE_SIZE = MAX_TEXT_FILE_SIZE_MB * 1024 * 1024;
export const MAX_FILES = 10;
export const RETENTION_MINUTES = 10;
export const CATEGORY_LABELS = { all: '全部文件', audio: '音频', video: '视频', image: '图片', document: '文档' };

export function formatFromName(name) {
  let extension = name.split('.').pop()?.toLowerCase();
  extension = EXTENSION_ALIASES[extension] || extension;
  if (RAW_EXTENSIONS.includes(extension)) extension = 'raw';
  return FORMATS.find(f => !f.outputOnly && f.id === extension) ?? null;
}

export function acceptForCategory(category = 'all') {
  return ALL_EXTENSIONS.filter(extension => category === 'all' || formatFromName(`file.${extension}`)?.category === category)
    .map(extension => `.${extension}`).join(',');
}

export function maxInputSize(format) {
  return ['txt', 'md'].includes(typeof format === 'string' ? format : format?.id) ? MAX_TEXT_FILE_SIZE : MAX_FILE_SIZE;
}

export function targetsFor(input) {
  const source = typeof input === 'string' ? FORMATS.find(f => f.id === input) : input;
  if (!source || source.outputOnly) return [];
  return FORMATS.filter(f => {
    if (f.inputOnly) return false;
    if (source.category === 'video') return ['audio', 'video'].includes(f.category);
    if (source.category === 'audio') return f.category === 'audio';
    if (source.category === 'image') return f.category === 'image' || f.id === 'pdf';
    if (source.id === 'pdf') return f.category === 'image' || ['docx', 'txt', 'md'].includes(f.id);
    if (['txt', 'md'].includes(source.id)) return ['pdf', 'docx', 'txt', 'md'].includes(f.id);
    return false;
  });
}

export function defaultTarget(input) {
  if (input.category === 'video') return input.id === 'mp4' ? 'mov' : 'mp4';
  if (input.category === 'audio') return 'mp3';
  if (['txt', 'md'].includes(input.id)) return 'pdf';
  return input.id === 'png' ? 'jpg' : 'png';
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export const DEFAULT_OPTIONS = {
  quality: 'balanced', audioBitrate: '192', resolution: 'original',
  imageWidth: 'original', pdfPages: 'all', pdfDpi: '144', keepMetadata: false,
};
