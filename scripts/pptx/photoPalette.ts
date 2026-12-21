import { appearance } from '../../src/shared/pptCreation/style';

/** A small sRGB sample only. Near-neutral shadows, blank borders and highlights should not dominate. */
export function subjectHue(pixels: Uint8Array) {
  let x = 0, y = 0, weight = 0;
  for (let i = 0; i + 2 < pixels.length; i += 3) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    if (hi < 24 || lo > 230 || hi - lo < 12) continue;
    const angle = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
    x += (hi - lo) * Math.cos(angle);
    y += (hi - lo) * Math.sin(angle);
    weight += hi - lo;
  }
  if (!weight || Math.hypot(x, y) < weight / 5) return;
  return (Math.round(Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
}

/** Derive a family from the photo hue, keeping the luminance for each text role independent. */
export function photoPalette(hue: number) {
  function color(s: number, l: number) {
    const a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map(index => {
      const k = (index + hue / 30) % 12;
      const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(value * 255).toString(16).padStart(2, '0');
    }).join('').toUpperCase();
  }
  return appearance.parse({
    paper: color(0.23, 0.976), ink: color(0.34, 0.114), muted: color(0.17, 0.334), accent: color(0.63, 0.233),
    tint: color(0.36, 0.901), highlight: color(0.8, 0.8), series: ['42655D', 'AC4228', '815990'],
    darkOpeners: true, darkPhotos: true,
  });
}
