import { interfaceText } from '../model/InterfaceText';
import { image } from '@kit.ImageKit';
import { ImageTransform } from '../model/ImageTransform';

@Component
export struct PreviewImage {
  uri: string | image.PixelMap = '';
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  onFailure: () => void = () => {};
  private geometry: ImageTransform = new ImageTransform();
  private widthVp: number = 0;
  private heightVp: number = 0;
  private imageWidth: number = 1;
  private imageHeight: number = 1;
  private previousScale: number = 1;
  private panX: number = 0;
  private panY: number = 0;
  @State zoom: number = 1;
  @State x: number = 0;
  @State y: number = 0;

  private sync(): void {
    this.x = this.geometry.x;
    this.y = this.geometry.y;
    this.zoom = this.geometry.zoom;
  }
  private reset(): void {
    this.geometry.layout(this.widthVp,this.heightVp,this.imageWidth,this.imageHeight);
    this.sync();
  }
  build() {
    Stack() {
      Image(this.uri).width('100%').height('100%').objectFit(ImageFit.Contain)
        .scale({x:this.zoom,y:this.zoom}).translate({x:this.x,y:this.y}).accessibilityText(interfaceText('图片预览',this.language))
        .onComplete(e => {
          if (e && (e.width !== this.imageWidth || e.height !== this.imageHeight)) {
            this.imageWidth = e.width; this.imageHeight = e.height; this.reset();
          }
        }).onError(this.onFailure)
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_old: Area, area: Area) => {
        this.widthVp = Number(area.width); this.heightVp = Number(area.height); this.reset();
      })
      .gesture(GestureGroup(GestureMode.Exclusive,
        PinchGesture().onActionStart(() => { this.previousScale = 1; }).onActionUpdate(e => {
          this.geometry.scale(e.scale / this.previousScale,e.pinchCenterX,e.pinchCenterY);
          this.previousScale = e.scale; this.sync();
        }),
        TapGesture({count:2}).onAction(e => {
          const f = e.fingerList[0];
          if (f) { this.geometry.scale((this.zoom > 1.01 ? 1 : 2.5) / this.zoom,f.localX,f.localY); this.sync(); }
        }),
        PanGesture({fingers:1}).onActionStart(() => { this.panX = this.panY = 0; }).onActionUpdate(e => {
          this.geometry.pan(e.offsetX - this.panX,e.offsetY - this.panY);
          this.panX = e.offsetX; this.panY = e.offsetY; this.sync();
        })))
  }
}
