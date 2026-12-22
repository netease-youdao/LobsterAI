// Same fitted-image coordinates as Android's RemoteImageTransform, in viewport units.
export class ImageTransform {
  zoom = 1;
  x = 0;
  y = 0;
  private width = 0;
  private height = 0;
  private fittedWidth = 0;
  private fittedHeight = 0;

  layout(width: number, height: number, imageWidth: number, imageHeight: number): void {
    this.width = width;
    this.height = height;
    const fit = Math.min(width / Math.max(1,imageWidth),height / Math.max(1,imageHeight));
    this.fittedWidth = imageWidth * fit;
    this.fittedHeight = imageHeight * fit;
    this.zoom = 1;
    this.x = this.y = 0;
  }

  scale(factor: number, focusX: number, focusY: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(focusX) || !Number.isFinite(focusY)) { return; }
    const next = Math.max(1,Math.min(4,this.zoom * factor));
    const ratio = next / this.zoom;
    this.x = (focusX - this.width / 2) * (1 - ratio) + this.x * ratio;
    this.y = (focusY - this.height / 2) * (1 - ratio) + this.y * ratio;
    this.zoom = next;
    this.pan(0,0);
  }

  pan(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) { return; }
    const limitX = Math.max(0,(this.fittedWidth * this.zoom - this.width) / 2);
    const limitY = Math.max(0,(this.fittedHeight * this.zoom - this.height) / 2);
    this.x = Math.max(-limitX,Math.min(limitX,this.x + dx));
    this.y = Math.max(-limitY,Math.min(limitY,this.y + dy));
  }
}

export interface PreviewDimensions {width:number; height:number}
export function previewDecodeSize(width:number,height:number,maxEdge:number = 4096):PreviewDimensions {
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1) throw new Error('Invalid image size limit');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1) throw new Error('无效的图片尺寸');
  let w = width, h = height;
  while (w>maxEdge || h>maxEdge || w*h>4194304) {
    w = Math.max(1,Math.floor(w/2));
    h = Math.max(1,Math.floor(h/2));
  }
  return {width:w,height:h};
}
