export interface SharePreviewRegion {
  top: number;
  height: number;
}

// Coordinates are in viewport units. Regions sent to the image decoder use source pixels.
export class SharePreviewGeometry {
  viewportWidth = 0;
  viewportHeight = 0;
  imageWidth = 1;
  imageHeight = 1;
  zoom = 1;
  offsetX = 0;
  offsetY = 0;
  private readonly margin = 20;
  private readonly maxPixels = 4000000;
  readonly top = 4;
  readonly bottom = 20;

  get scale(): number {
    const available = Math.max(1, this.viewportWidth - 2 * this.margin);
    const fitHeight = (this.viewportHeight - this.top - this.bottom) * this.imageWidth / this.imageHeight;
    // Show a short card in full when it fits. Keep long conversations readable and scrollable.
    const paperWidth = Math.min(available, 360, Math.max(320, fitHeight));
    return paperWidth * this.zoom / this.imageWidth;
  }

  get side(): number {
    return Math.max(this.margin, (this.viewportWidth - this.imageWidth * this.scale) / 2);
  }

  layout(width: number, height: number, imageWidth: number, imageHeight: number): void {
    const hadViewport = this.viewportWidth > 0 && this.viewportHeight > 0;
    const oldScale = this.scale;
    const centerX = (this.viewportWidth / 2 - this.side - this.offsetX) / oldScale;
    const centerY = (this.viewportHeight / 2 - this.top - this.offsetY) / oldScale;
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.imageWidth = Math.max(1, imageWidth);
    this.imageHeight = Math.max(1, imageHeight);
    if (hadViewport && this.zoom > 1) {
      this.offsetX = width / 2 - this.side - centerX * this.scale;
      this.offsetY = height / 2 - this.top - centerY * this.scale;
    } else if (hadViewport) {
      this.offsetY *= this.scale / oldScale;
    }
    this.pan(0, 0);
  }

  pan(dx: number, dy: number): void {
    const minX = Math.min(0, this.viewportWidth - 2 * this.margin - this.imageWidth * this.scale);
    const minY = Math.min(0, this.viewportHeight - this.top - this.bottom - this.imageHeight * this.scale);
    this.offsetX = Math.max(minX, Math.min(0, this.offsetX + dx));
    this.offsetY = Math.max(minY, Math.min(0, this.offsetY + dy));
  }

  setZoom(value: number, x: number, y: number): void {
    const next = Math.max(1, Math.min(4, value));
    const ratio = next / this.zoom;
    const fromLeft = x - this.side - this.offsetX;
    this.zoom = next;
    this.offsetX = x - this.side - fromLeft * ratio;
    this.offsetY = y - this.top - (y - this.top - this.offsetY) * ratio;
    this.pan(0, 0);
  }

  region(overscan: number): SharePreviewRegion {
    const margin = overscan * this.viewportHeight;
    const top = Math.max(0, Math.min(this.imageHeight - 1, Math.floor((-this.top - this.offsetY - margin) / this.scale)));
    const end = Math.min(this.imageHeight, Math.ceil((this.viewportHeight - this.top - this.offsetY + margin) / this.scale));
    return { top: top, height: Math.max(1, end - top) };
  }

  sample(region: SharePreviewRegion): number {
    let sample = 1;
    while (Math.floor(this.imageWidth / sample) * Math.floor(region.height / sample) > this.maxPixels) {
      sample *= 2;
    }
    return sample;
  }

  bufferedRegion(): SharePreviewRegion {
    // Spare rows smooth out scrolling, but must not force a blurrier preview.
    const visible = this.region(0);
    const buffered = this.region(0.35);
    const sample = this.sample(visible);
    const rows = Math.floor(this.maxPixels / Math.max(1, Math.floor(this.imageWidth / sample))) * sample;
    if (buffered.height <= rows) return buffered;
    const extra = Math.max(0, Math.floor((rows - visible.height) / 2));
    const top = Math.max(buffered.top, visible.top - extra);
    const end = Math.min(buffered.top + buffered.height, visible.top + visible.height + extra);
    return { top: top, height: end - top };
  }
}
