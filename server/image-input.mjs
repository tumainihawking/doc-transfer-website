import { open } from 'node:fs/promises';

const guarded = new Set(['jpg', 'jpeg', 'png', 'tiff', 'webp', 'gif', 'avif']);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function hasRasterSignature(source, header) {
  if (source === 'jpg' || source === 'jpeg') return header.length >= 3 && header[0] === 255 && header[1] === 216 && header[2] === 255;
  if (source === 'png') return header.length >= 8 && header.subarray(0, 8).equals(pngSignature);
  if (source === 'tiff') return header.length >= 8 && ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(header.subarray(0, 4).toString('hex'));
  if (source === 'gif') return ['GIF87a', 'GIF89a'].includes(header.toString('ascii', 0, 6));
  if (source === 'webp') return header.length >= 12 && header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP';
  if (source === 'avif') {
    if (header.length < 16 || header.toString('ascii', 4, 8) !== 'ftyp') return false;
    const end = Math.min(header.length, header.readUInt32BE(0));
    const offsets = [8, ...Array.from({ length: Math.max(0, Math.floor((end - 16) / 4)) }, (_, i) => 16 + i * 4)];
    return end >= 16 && offsets.some(offset => ['avif', 'avis'].includes(header.toString('ascii', offset, offset + 4)));
  }
  return false;
}

export async function validateRasterInput(file, source) {
  if (!guarded.has(source)) return;
  const input = await open(file, 'r');
  const header = Buffer.alloc(512);
  try {
    const { bytesRead } = await input.read(header, 0, header.length, 0);
    if (!hasRasterSignature(source, header.subarray(0, bytesRead))) throw new Error('图片内容与文件格式不符，或文件已经损坏。');
  } finally { await input.close(); }
}
