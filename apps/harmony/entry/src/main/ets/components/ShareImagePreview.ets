import { image } from '@kit.ImageKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileUri } from '@kit.CoreFileKit';
import { SharePreviewGeometry, SharePreviewRegion } from '../model/SharePreviewGeometry';

@Component
export struct ShareImagePreview {
  path: string = '';
  label: string = '';
  pixelWidth: number = 1;
  pixelHeight: number = 1;
  failed: (path:string)=>void = () => {};
  private geometry: SharePreviewGeometry = new SharePreviewGeometry();
  private active: boolean = false;
  private decoding: boolean = false;
  private epoch: number = 0;
  private previousScale: number = 1;
  private panX: number = 0;
  private panY: number = 0;
  private regionSample: number = 1;
  @State pixels?: image.PixelMap = undefined;
  @State regionTop: number = 0;
  @State regionHeight: number = 0;
  @State paperWidth: number = 1;
  @State scaleFactor: number = 1;
  @State x: number = 20;
  @State y: number = 4;
  @State fallback: boolean = false;

  aboutToAppear(): void {
    this.epoch++;
    this.active = true;
    this.decoding = false;
    this.fallback = false;
    this.regionHeight = 0;
    this.geometry = new SharePreviewGeometry();
    this.geometry.layout(0, 0, this.pixelWidth, this.pixelHeight);
  }

  aboutToDisappear(): void {
    this.active = false;
    this.epoch++;
    const old = this.pixels;
    this.pixels = undefined;
    old?.release().catch(() => {});
  }

  private covered(region: SharePreviewRegion): boolean {
    return this.regionHeight > 0 && this.regionSample <= this.geometry.sample(region) && this.regionTop <= region.top &&
      this.regionTop + this.regionHeight >= region.top + region.height;
  }

  private async decode(): Promise<void> {
    if (!this.active || this.fallback || this.decoding || !this.geometry.viewportWidth ||
      !this.geometry.viewportHeight || this.covered(this.geometry.region(0))) return;
    this.decoding = true;
    const epoch = this.epoch;
    let source: image.ImageSource | undefined;
    try {
      const region = this.geometry.bufferedRegion();
      const sample = this.geometry.sample(region);
      source = image.createImageSource(this.path);
      const options: image.DecodingOptions = {
        desiredRegion: { x: 0, y: region.top, size: { width: this.geometry.imageWidth, height: region.height } }
      };
      if (sample > 1) {
        // Only the preview is sampled. The exported PNG remains full resolution.
        options.desiredSize = { width: Math.floor(this.geometry.imageWidth / sample), height: Math.floor(region.height / sample) };
        if (deviceInfo.sdkApiVersion >= 18) options.cropAndScaleStrategy = image.CropAndScaleStrategy.CROP_FIRST;
      }
      const pixels = await source.createPixelMap(options);
      if (!this.active || epoch!==this.epoch) { await pixels.release(); return; }
      const visible = this.geometry.region(0);
      if (region.top+region.height<=visible.top || visible.top+visible.height<=region.top) {
        // A fling or rotation moved beyond the pending strip. Never publish
        // that strip over the new viewport.
        await pixels.release();
      } else {
        const old = this.pixels;
        this.regionSample = sample;
        this.regionTop = region.top;
        this.regionHeight = region.height;
        this.pixels = pixels;
        old?.release().catch(() => {});
      }
    } catch (_) { if (this.active && epoch===this.epoch) this.fallback = true; }
    finally {
      if (source) { try { await source.release(); } catch (_) {} }
      if (epoch===this.epoch) this.decoding = false;
    }
    if (this.active && epoch===this.epoch && !this.fallback && !this.covered(this.geometry.region(0))) this.decode();
  }

  private sync(): void {
    this.scaleFactor = this.geometry.scale;
    this.paperWidth = this.geometry.imageWidth * this.scaleFactor;
    this.x = this.geometry.side + this.geometry.offsetX;
    this.y = this.geometry.top + this.geometry.offsetY;
    this.decode();
  }

  build() {
    Stack({alignContent: Alignment.TopStart}) {
      if (this.fallback) {
        Image(fileUri.getUriFromPath(this.path)).width(this.paperWidth).aspectRatio(this.geometry.imageWidth / this.geometry.imageHeight)
          .objectFit(ImageFit.Fill).borderRadius(16*this.geometry.zoom).position({ x: this.x, y: this.y })
          .onError(() => { if (this.active && this.fallback) this.failed(this.path); })
      } else if (this.pixels) {
        Image(this.pixels).width(this.paperWidth).height(this.regionHeight * this.scaleFactor).objectFit(ImageFit.Fill)
          .borderRadius({
            topLeft: this.regionTop === 0 ? 16 * this.geometry.zoom : 0,
            topRight: this.regionTop === 0 ? 16 * this.geometry.zoom : 0,
            bottomLeft: this.regionTop + this.regionHeight === this.geometry.imageHeight ? 16 * this.geometry.zoom : 0,
            bottomRight: this.regionTop + this.regionHeight === this.geometry.imageHeight ? 16 * this.geometry.zoom : 0
          }).position({ x: this.x, y: this.y + this.regionTop * this.scaleFactor })
      }
      if (this.fallback || this.pixels) {
        Row().width(this.paperWidth).height(this.geometry.imageHeight * this.scaleFactor)
          .border({ width: 1, color: '#1E000000', radius: 16 * this.geometry.zoom })
          .position({ x: this.x, y: this.y }).hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').clip(true).id('share-preview-image')
      .accessibilityGroup(true).accessibilityText(this.label)
      .onAreaChange((_old: Area, area: Area) => {
        if (!this.active || !(Number(area.width)>0 && Number(area.height)>0)) return;
        this.geometry.layout(Number(area.width), Number(area.height), this.geometry.imageWidth, this.geometry.imageHeight);
        this.sync();
      })
      .gesture(GestureGroup(GestureMode.Exclusive,
        PinchGesture().onActionStart(() => { this.previousScale = 1; }).onActionUpdate(event => {
          if (!Number.isFinite(event.scale) || event.scale<=0) return;
          this.geometry.setZoom(this.geometry.zoom * event.scale / this.previousScale, event.pinchCenterX, event.pinchCenterY);
          this.previousScale = event.scale; this.sync();
        }),
        TapGesture({count: 2}).onAction(event => {
          const finger = event.fingerList[0];
          if (finger) { this.geometry.setZoom(this.geometry.zoom > 1.1 ? 1 : 2.5, finger.localX, finger.localY); this.sync(); }
        }),
        PanGesture({fingers: 1}).onActionStart(() => { this.panX = 0; this.panY = 0; }).onActionUpdate(event => {
          this.geometry.pan(event.offsetX - this.panX, event.offsetY - this.panY);
          this.panX = event.offsetX; this.panY = event.offsetY; this.sync();
        })))
  }
}
