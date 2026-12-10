/** Electron's bitmap is premultiplied BGRA. Keep genuine alpha bytes untouched. */
export function preparePortraitBitmap(bitmap: Buffer, width: number, height: number, checkInsetPanel = false): boolean {
  const pixels = width * height;
  if (!pixels || bitmap.length !== pixels * 4) throw new Error('Invalid companion image');
  let transparent = 0;
  let visible = 0;
  for (let i = 3; i < bitmap.length; i += 4) {
    if (bitmap[i] <= 16) transparent++;
    if (bitmap[i] >= 96) visible++;
  }
  if (visible < pixels * 0.015) throw new Error('The companion portrait contains no visible character');
  if (!checkInsetPanel && transparent >= pixels * 0.05) return false;

  const border: number[] = [];
  // Some models leave transparent gutters around twelve solid chroma-key rectangles.
  // Probe just inside each cropped pose on all four sides, never the transparent gutter.
  const dx = checkInsetPanel ? Math.floor(width * 0.07) : 0;
  const dy = checkInsetPanel ? Math.floor(height * 0.07) : 0;
  for (let x = dx; x < width - dx; x += Math.max(1, Math.floor(width / 96))) {
    border.push(dy * width + x, (height - dy - 1) * width + x);
  }
  for (let y = dy; y < height - dy; y += Math.max(1, Math.floor(height / 96))) {
    border.push(y * width + dx, y * width + width - dx - 1);
  }
  const bg = [0, 1, 2].map(c => border.map(i => bitmap[4 * i + c]).sort((a, b) => a - b)[border.length >> 1]);
  const distance = (p: number) => Math.max(Math.abs(bitmap[p] - bg[0]), Math.abs(bitmap[p + 1] - bg[1]), Math.abs(bitmap[p + 2] - bg[2]));
  const invalid = 'The background is not reliably removable. Keep the original sheets and request transparent PNG or a uniform contrasting matte before saving.';
  const matches = (index: number) => bitmap[index * 4 + 3] >= 224 && distance(index * 4) <= 24;
  const cornerPixels = [dy * width + dx, (dy + 1) * width - dx - 1, (height - dy - 1) * width + dx, (height - dy) * width - dx - 1];
  if (checkInsetPanel && cornerPixels.filter(matches).length < 3) return false;
  if (border.filter(matches).length < border.length * (checkInsetPanel ? 0.74 : 0.78)) {
    if (checkInsetPanel) return false;
    throw new Error(invalid);
  }

  const mask = new Uint8Array(pixels);
  const queue = new Int32Array(pixels);
  let end = 0;
  // A model can shift the requested key or darken it under the feet. Match hue across those
  // shades while keeping neutral, low-saturation colors and the character's other hues.
  const isKey = (bg[2] > 150 && bg[0] - bg[1] > 65 && bg[2] - bg[1] > 100)
    || (bg[1] > 135 && bg[1] - Math.max(bg[0], bg[2]) > 85);
  if (checkInsetPanel && !isKey) return false;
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
  if (checkInsetPanel && (end < pixels * 0.16 || visible - end < pixels * 0.05)) return false;
  if (end < pixels * 0.07) throw new Error(invalid);
  if (pixels - end < pixels * 0.015) throw new Error('The companion portrait contains no visible character');

  // For edge pixels, estimate coverage against a nearby solid interior along the edge normal.
  // Reject poor color fits (e.g. an unrelated dark outline) instead of eroding them.
  const offsets = [-1, 1, -width, width];
  for (let i = 0; i < pixels; i++) {
    if (mask[i] || bitmap[4 * i + 3] < 224) continue;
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
  if (isKey) {
    const greenKey = bg[1] > bg[2];
    for (let i = width + 1; i < pixels - width - 1; i++) {
      if (mask[i] || !(mask[i - 1] || mask[i + 1] || mask[i - width] || mask[i + width])) continue;
      const p = i * 4, b = bitmap[p], g = bitmap[p + 1], r = bitmap[p + 2];
      const spill = greenKey ? g - Math.max(r, b) : Math.min(r - g, b - g);
      if (spill <= Math.max(6, bitmap[p + 3] * 0.08)) continue;
      if (greenKey) bitmap[p + 1] -= Math.round(spill * 0.85);
      else {
        bitmap[p] -= Math.round(spill * 0.7);
        bitmap[p + 2] -= Math.round(spill * 0.7);
        bitmap[p + 1] = Math.min(bitmap[p + 3], g + Math.round(spill * 0.2));
      }
    }
  }
  for (const i of queue.subarray(0, end)) bitmap.fill(0, i * 4, i * 4 + 4);
  return true;
}

/** Solid key-colored corners on three sides indicate a painted cell, even when the PNG has alpha. */
export function assertCleanPortraitPose(pixels: Buffer, width: number, height: number): void {
  const patchW = Math.max(1, Math.floor(width * 0.17));
  const patchH = Math.max(1, Math.floor(height * 0.17));
  let pinkCorners = 0, greenCorners = 0;
  for (const [x0, y0] of [[0, 0], [width - patchW, 0], [0, height - patchH], [width - patchW, height - patchH]]) {
    let pink = 0, green = 0;
    for (let y = y0; y < y0 + patchH; y++) {
      for (let x = x0; x < x0 + patchW; x++) {
        const i = 4 * (y * width + x);
        if (pixels[i + 3] < 224) continue;
        const b = pixels[i], g = pixels[i + 1], r = pixels[i + 2];
        if (r > 145 && r - g > 78 && b - g > 60) pink++;
        if (g > 145 && g - Math.max(r, b) > 80) green++;
      }
    }
    if (pink > patchW * patchH * 0.56) pinkCorners++;
    if (green > patchW * patchH * 0.56) greenCorners++;
  }
  if (Math.max(pinkCorners, greenCorners) >= 3) throw new Error('A pose still has a solid colored tile around it. Keep the original sheets and revise this sheet before applying.');
}
