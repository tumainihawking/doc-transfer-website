const prepared = new WeakMap();
const attribute = (source, name) => source.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'))?.[2];

// Read geometry only. No uploaded SVG markup, scripts, or external resources
// are inserted into the document or executed.
export function parseLogoSvg(source) {
  const root = source.match(/<svg\b([^>]*)>/i)?.[1];
  const viewBox = (attribute(root || '', 'viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) throw new Error('Invalid SVG viewBox');
  const paths = [...source.matchAll(/<path\b([^>]*)>/gi)].map(match => {
    if (attribute(match[1], 'transform')) throw new Error('Unsupported SVG path transform');
    const d = attribute(match[1], 'd');
    if (!d) throw new Error('Missing SVG geometry');
    return { d, fillRule: attribute(match[1], 'fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero' };
  });
  if (!paths.length) throw new Error('SVG has no paths');
  return { viewBox, paths };
}

export function prepareVectorLogo(createCanvas, Path, vector) {
  if (prepared.has(vector)) return prepared.get(vector);
  const [vx, vy, vw, vh] = vector.viewBox;
  const paths = vector.paths.map(path => ({ path: new Path(path.d), fillRule: path.fillRule }));
  const scale = 512 / Math.max(vw, vh), width = Math.ceil(vw * scale), height = Math.ceil(vh * scale);
  const probe = createCanvas(width, height), paint = probe.getContext('2d', { willReadFrequently: true });
  paint.setTransform(scale, 0, 0, scale, -vx * scale, -vy * scale); paint.fillStyle = '#fff';
  for (const item of paths) paint.fill(item.path, item.fillRule);
  const pixels = paint.getImageData(0, 0, width, height).data;
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3] > 16) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (right <= left || bottom <= top) throw new Error('SVG has no visible silhouette');
  const boxWidth = right - left + 1, boxHeight = bottom - top + 1, squares = new Uint16Array(width * height);
  let focus = null, best = 0;
  for (let y = 1; y < height; y++) for (let x = 1; x < width; x++) {
    const index = y * width + x;
    if (pixels[index * 4 + 3] < 255) continue;
    const side = 1 + Math.min(squares[index - 1], squares[index - width], squares[index - width - 1]);
    squares[index] = side;
    const cx = x - side / 2, cy = y - side / 2, nx = (cx - left) / boxWidth, ny = (cy - top) / boxHeight;
    if (Math.abs(nx - .5) > .12 || ny < .4 || ny > .9) continue;
    const score = side / (1 + Math.abs(nx - .5) * 2);
    if (score > best) { best = score; focus = { x: (cx - left) / scale, y: (cy - top) / scale, size: (side - 4) / scale }; }
  }
  if (!focus || focus.size <= 0) throw new Error('SVG has no central solid region');
  // The tiny raster is used only to find an ink focus. All visible logo frames
  // below are drawn directly from the original vector paths at their new scale.
  const result = { paths, minX: vx + left / scale, minY: vy + top / scale,
    width: boxWidth / scale, height: boxHeight / scale, focus };
  prepared.set(vector, result); return result;
}

export function logoPlacement(logo, viewport, progress = 0) {
  const initial = Math.min(viewport.width * .82 / logo.width, viewport.height * .84 / logo.height);
  const final = Math.max(viewport.width, viewport.height) * 1.35 / logo.focus.size;
  const t = Math.pow(Math.max(0, Math.min(1, progress)), 2.35);
  const scale = initial * Math.pow(final / initial, t);
  return { scale, x: viewport.width / 2 - logo.focus.x * scale + (logo.focus.x - logo.width / 2) * initial * (1 - t),
    y: viewport.height / 2 - logo.focus.y * scale + (logo.focus.y - logo.height / 2) * initial * (1 - t) };
}

export function drawVectorLogo(context, logo, placement) {
  context.save(); context.translate(placement.x, placement.y); context.scale(placement.scale, placement.scale);
  context.translate(-logo.minX, -logo.minY); context.fillStyle = '#fff';
  for (const item of logo.paths) context.fill(item.path, item.fillRule);
  context.restore();
}
