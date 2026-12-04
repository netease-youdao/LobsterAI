/** Electron's bitmap is premultiplied BGRA. Keep genuine alpha bytes untouched. */
export function preparePortraitBitmap(bitmap: Buffer, width: number, height: number): void {
  const pixels = width * height;
  if (!pixels || bitmap.length !== pixels * 4) throw new Error('Invalid companion image');
  let transparent = 0;
  let visible = 0;
  for (let i = 3; i < bitmap.length; i += 4) {
    if (bitmap[i] <= 16) transparent++;
    if (bitmap[i] >= 96) visible++;
  }
  if (visible < pixels * 0.015) throw new Error('The companion portrait contains no visible character');
  if (transparent >= pixels * 0.05) return;

  const border: number[] = [];
  for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 96))) border.push(x, pixels - width + x);
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 96))) border.push(y * width, y * width + width - 1);
  const bg = [0, 1, 2].map(c => border.map(i => bitmap[4 * i + c]).sort((a, b) => a - b)[border.length >> 1]);
  const distance = (p: number) => Math.max(Math.abs(bitmap[p] - bg[0]), Math.abs(bitmap[p + 1] - bg[1]), Math.abs(bitmap[p + 2] - bg[2]));
  const invalid = 'The background is not reliably removable. Keep the original sheets and request transparent PNG or a uniform contrasting matte before saving.';
  if (border.filter(i => distance(i * 4) <= 20).length < border.length * 0.78) throw new Error(invalid);

  const mask = new Uint8Array(pixels);
  const queue = new Int32Array(pixels);
  let end = 0;
  // A model can shift the requested key or darken it under the feet. Match hue across those
  // shades while keeping neutral, low-saturation colors and the character's other hues.
  const isKey = (bg[2] > 150 && bg[0] - bg[1] > 65 && bg[2] - bg[1] > 100)
    || (bg[1] > 135 && bg[1] - Math.max(bg[0], bg[2]) > 85);
  const bgMin = Math.min(...bg), bgMax = Math.max(...bg), bgChroma = bgMax - bgMin;
  const hue = bg.map(c => (c - bgMin) / Math.max(1, bgChroma));
  const keyShade = (p: number) => {
    const b = bitmap[p], g = bitmap[p + 1], r = bitmap[p + 2];
    const lo = Math.min(b, g, r), hi = Math.max(b, g, r), chroma = hi - lo;
    if (lo > bgMin + 10 || chroma < 35 || chroma < hi * (bgChroma / Math.max(1, bgMax)) * 0.76) return false;
    return Math.max(Math.abs(b - lo - hue[0] * chroma), Math.abs(g - lo - hue[1] * chroma),
      Math.abs(r - lo - hue[2] * chroma)) <= chroma * 0.20;
  };
  const visit = (i: number) => {
    if (!mask[i] && (distance(i * 4) <= 24 || (isKey && keyShade(i * 4)))) {
      mask[i] = 1;
      queue[end++] = i;
    }
  };
  // Only a reserved chroma key can clear enclosed negative space.
  if (isKey) {
    for (let i = 0; i < pixels; i++) visit(i);
  } else {
    for (let x = 0; x < width; x++) { visit(x); visit(pixels - width + x); }
    for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1); }
    for (let n = 0; n < end; n++) {
      const i = queue[n];
      if (i % width) visit(i - 1);
      if (i % width < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i + width < pixels) visit(i + width);
    }
  }
  if (end < pixels * 0.07) throw new Error(invalid);
  if (pixels - end < pixels * 0.015) throw new Error('The companion portrait contains no visible character');

  // For edge pixels, estimate coverage against a nearby solid interior along the edge normal.
  // Reject poor color fits (e.g. an unrelated dark outline) instead of eroding them.
  const offsets = [-1, 1, -width, width];
  for (let i = 0; i < pixels; i++) {
    if (mask[i]) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) continue;
    const p = i * 4;
    for (const step of offsets) {
      if (!mask[i - step] || mask[i + step] || mask[i + 2 * step]) continue;
      const f = (i + 2 * step) * 4;
      const b = bitmap[f] - bg[0], g = bitmap[f + 1] - bg[1], r = bitmap[f + 2] - bg[2];
      const norm = b * b + g * g + r * r;
      if (norm < 1600) continue;
      const a = ((bitmap[p] - bg[0]) * b + (bitmap[p + 1] - bg[1]) * g + (bitmap[p + 2] - bg[2]) * r) / norm;
      if (a < 0.05 || a > 0.95) continue;
      const residual = Math.max(Math.abs(bitmap[p] - bg[0] - a * b), Math.abs(bitmap[p + 1] - bg[1] - a * g), Math.abs(bitmap[p + 2] - bg[2] - a * r));
      if (residual > 14) continue;
      for (let c = 0; c < 3; c++) bitmap[p + c] = Math.max(0, Math.min(255 * a, Math.round(bitmap[p + c] - (1 - a) * bg[c])));
      bitmap[p + 3] = Math.round(255 * a);
      break;
    }
  }
  for (const i of queue.subarray(0, end)) bitmap.fill(0, i * 4, i * 4 + 4);
}
