type Rect = { x: number; y: number; width: number; height: number };

const GUTTER = 12;
const MAX_ATTEMPTS = 5;
const CELL = 6;

// Keep a small strip outside every copied slice. Normally it is above the
// slice. If a transcript starts at row zero, reserve the bottom strip instead.
export function exportSegmentHeight(viewportHeight: number): number {
  return Math.max(1, viewportHeight - GUTTER);
}

export function planExportSegment(viewportHeight: number, maxScroll: number, offset: number, end: number) {
  const top = Math.min(Math.max(offset - GUTTER, 0), maxScroll);
  const sourceYOffset = offset - top;
  const first = sourceYOffset < GUTTER;
  const markerY = first ? viewportHeight - GUTTER / 2 : GUTTER / 2;
  const drawableHeight = Math.min(end - offset, viewportHeight - sourceYOffset - (first ? GUTTER : 0));
  if (drawableHeight <= 0) throw new Error('Invalid export segment');
  return { top, sourceYOffset, drawableHeight, markerY };
}

// Three opaque grey cells encode up to 512 different frames (the export cap
// is 400). Sample their centres, allowing minor colour-space round trips.
export function exportFrameShades(segment: number): number[] {
  return [0, 3, 6].map(shift => 24 + 28 * ((segment >> shift) & 7));
}

function matchesFrame(image: HTMLImageElement, rect: Rect, marker: HTMLElement, shades: number[]): boolean {
  const box = marker.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  canvas.width = shades.length;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.imageSmoothingEnabled = false;
  const x = (box.left - rect.x) * image.naturalWidth / rect.width;
  const y = (box.top - rect.y + box.height / 2) * image.naturalHeight / rect.height;
  ctx.drawImage(image, x, Math.floor(y), box.width * image.naturalWidth / rect.width, 1, 0, 0, shades.length, 1);
  const pixels = ctx.getImageData(0, 0, shades.length, 1).data;
  return shades.every((shade, i) => Math.abs(pixels[i * 4] - shade) <= 10
    && Math.abs(pixels[i * 4 + 1] - shade) <= 10 && Math.abs(pixels[i * 4 + 2] - shade) <= 10);
}

export async function captureExportSegment(options: {
  container: HTMLElement;
  rect: Rect;
  segment: number;
  offset: number;
  end: number;
  capture: (rect: Rect) => Promise<HTMLImageElement>;
  waitForImages: (container: HTMLElement) => Promise<void>;
  throwIfAborted: () => void;
}) {
  const { container, rect, segment, offset, end, capture, waitForImages, throwIfAborted } = options;
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const { top, sourceYOffset, drawableHeight, markerY } = planExportSegment(rect.height, maxScroll, offset, end);
  const shades = exportFrameShades(segment);
  const marker = document.createElement('div');
  marker.setAttribute('aria-hidden', 'true');
  Object.assign(marker.style, {
    position: 'absolute', left: '8px', top: (top + markerY - CELL / 2) + 'px',
    display: 'flex', pointerEvents: 'none', zIndex: '100',
  });
  for (const shade of shades) {
    const cell = document.createElement('div');
    cell.style.cssText = `width:${CELL}px;height:${CELL}px;background:rgb(${shade},${shade},${shade})`;
    marker.append(cell);
  }
  // capturePage may return the previous compositor frame even when scrollTop
  // and the DOM are correct. Stamp the same scrolling layer, then verify the
  // pixels of the actual returned image before copying the slice.
  container.append(marker);
  try {
    container.scrollTop = top;
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await nextFrame();
    await waitForImages(container);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      throwIfAborted();
      await nextFrame();
      const chunkImage = await capture(rect);
      if (matchesFrame(chunkImage, rect, marker, shades)) {
        return { chunkImage, sourceYOffset, drawableHeight };
      }
    }
    throw new Error('Failed to capture the requested conversation frame');
  } finally {
    marker.remove();
  }
}
