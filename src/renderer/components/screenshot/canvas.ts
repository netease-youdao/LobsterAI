import { type Mark, type Rect, ScreenshotColorSpace, type ScreenshotFrame, ScreenshotTool as Tool } from '../../../shared/screenshot/constants';
import { outputPlan } from './geometry';
import { textFontFamily, textInset, textLeading } from './textLayout';

export function decodeFrame(frame: ScreenshotFrame) {
  const { width, height } = frame.display;
  if (width <= 0 || height <= 0 || width * height * 4 !== frame.pixels.byteLength) {
    throw new Error('Invalid screenshot bitmap');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pixels = new Uint8ClampedArray(frame.pixels.buffer as ArrayBuffer, frame.pixels.byteOffset, frame.pixels.byteLength);
  // NativeImage bitmaps on macOS and Windows are BGRA. Swap in place in the overlay, off the main thread.
  for (let i = 0; i < pixels.length; i += 4) {
    const blue = pixels[i];
    pixels[i] = pixels[i + 2];
    pixels[i + 2] = blue;
  }
  // Keep the original gamut for display. Convert only the sampled or exported region,
  // avoiding a full-screen color transform before the overlay can appear.
  const data = new ImageData(pixels, width, height, { colorSpace: frame.colorSpace });
  canvas.getContext('2d', { colorSpace: frame.colorSpace })!.putImageData(data, 0, 0);
  return canvas;
}

export function drawMark(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  mark: Mark, mosaic: HTMLCanvasElement, bounds: Rect) {
  const { points, tool, color, scale } = mark;
  const weight = mark.weight * scale;
  const a = points[0];
  const b = points[points.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  ctx.save();
  ctx.beginPath();
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = weight;
  ctx.lineCap = ctx.lineJoin = 'round';
  switch (tool) {
    case Tool.Rectangle:
      ctx.strokeRect(a.x, a.y, dx, dy);
      break;
    case Tool.Ellipse:
      ctx.ellipse(a.x + dx / 2, a.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case Tool.Arrow: {
      const length = Math.hypot(dx, dy);
      const head = Math.min(length / 2, weight * 4 + 7);
      ctx.translate(b.x, b.y);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.moveTo(-length, 0);
      ctx.lineTo(-head * 0.83, -weight * 0.74);
      ctx.lineTo(-head, -head * 0.38);
      ctx.lineTo(0, 0);
      ctx.lineTo(-head, head * 0.38);
      ctx.lineTo(-head * 0.83, weight * 0.74);
      ctx.fill();
      break;
    }
    case Tool.Text: {
      const size = 14 * scale + weight * 2;
      ctx.font = `500 ${size}px ${textFontFamily}`;
      ctx.textBaseline = 'middle';
      const inset = textInset * scale;
      mark.text?.split('\n').forEach((line, i) => ctx.fillText(line, a.x + inset, a.y + inset + (i + 0.5) * size * textLeading));
      break;
    }
    case Tool.Mosaic:
    case Tool.Pen:
      ctx.moveTo(a.x, a.y);
      for (const point of points) ctx.lineTo(point.x, point.y);
      if (tool === Tool.Mosaic) {
        const pattern = ctx.createPattern(mosaic, 'no-repeat')!;
        pattern.setTransform(new DOMMatrix().translate(bounds.x, bounds.y).scale(bounds.width / mosaic.width, bounds.height / mosaic.height));
        ctx.imageSmoothingEnabled = false;
        ctx.strokeStyle = pattern;
        ctx.lineWidth = weight * 8;
      }
      ctx.stroke();
      break;
  }
  ctx.restore();
}

export function pixelated(source: HTMLCanvasElement, bounds: Rect) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bounds.width / 9));
  canvas.height = Math.max(1, Math.round(bounds.height / 9));
  const ctx = canvas.getContext('2d', { colorSpace: ScreenshotColorSpace.SRGB })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function encodePng(canvas: OffscreenCanvas): Promise<Blob> {
  let worker: Worker | undefined;
  let bitmap: ImageBitmap | undefined;
  let timer: number | undefined;
  try {
    const encoder = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' });
    worker = encoder;
    const encoded = new Promise<Blob | null>(resolve => {
      timer = window.setTimeout(() => resolve(null), 10000);
      encoder.onmessage = ({ data }: MessageEvent<Blob | null>) => resolve(data);
      encoder.onerror = encoder.onmessageerror = () => resolve(null);
    });
    bitmap = await createImageBitmap(canvas);
    encoder.postMessage(bitmap, [bitmap]);
    const blob = await encoded;
    if (blob) return blob;
  } catch {
    // A sandbox or packaging policy may prevent starting a worker.
  } finally {
    clearTimeout(timer);
    worker?.terminate();
    bitmap?.close();
  }
  return canvas.convertToBlob({ type: 'image/png' });
}

export async function exportPng(frame: Pick<ScreenshotFrame, 'display' | 'displays'>,
  source: HTMLCanvasElement, selection: Rect, marks: Mark[]) {
  const plan = outputPlan(selection, frame.displays);
  if (!plan.tiles.length || plan.width > 16384 || plan.height > 16384 || plan.width * plan.height > 48_000_000) return null;
  // HTMLCanvasElement.toBlob can wait for an idle task for seconds in a topmost overlay.
  const output = new OffscreenCanvas(plan.width, plan.height);
  const ctx = output.getContext('2d', { colorSpace: ScreenshotColorSpace.SRGB })!;
  for (const tile of plan.tiles) {
    const { x, y, width, height } = tile.bounds;
    const image = tile.id === frame.display.id ? source : decodeFrame(await window.electron.screenshot.frame(tile.id));
    // Round common edges once, so no seams appear when monitors have different scales.
    const left = Math.round((x - plan.x) * plan.sx);
    const top = Math.round((y - plan.y) * plan.sy);
    const w = Math.round((x + width - plan.x) * plan.sx) - left;
    const h = Math.round((y + height - plan.y) * plan.sy) - top;
    ctx.save();
    ctx.drawImage(image, left, top, w, h);
    if (marks.length) {
      ctx.beginPath();
      ctx.rect(left, top, w, h);
      ctx.clip();
      ctx.scale(plan.sx, plan.sy);
      ctx.translate(-plan.x, -plan.y);
      const mosaic = marks.some(mark => mark.tool === Tool.Mosaic) ? pixelated(image, tile.bounds) : image;
      for (const mark of marks) drawMark(ctx, mark, mosaic, tile.bounds);
    }
    ctx.restore();
    if (image !== source) image.width = 0;
  }
  try {
    const blob = await encodePng(output);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    output.width = 0;
  }
}
