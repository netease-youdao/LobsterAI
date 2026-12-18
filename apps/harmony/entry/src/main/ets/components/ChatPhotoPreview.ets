import { SheetIconButton } from './SheetIconButton';
import { interfaceText } from '../model/InterfaceText';
import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';
import { image } from '@kit.ImageKit';
import { window } from '@kit.ArkUI';
import { PreviewImage } from './PreviewImage';

@Component
export struct ChatPhotoPreview {
  private bars = new SystemBarLayer();
  uri: string | image.PixelMap = '';
  close: () => void = () => {};
  private viewportWidth: number = 1;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State backOffset: number = 0;
  @State systemTop: number = 0;
  @State globalTop: number = 0;

  aboutToAppear(): void {
    this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,'#000000');
    const ctx = this.getUIContext().getHostContext();
    if (ctx) {
      window.getLastWindow(ctx).then(w => {
        this.systemTop = this.getUIContext().px2vp(w.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height);
      }).catch(() => {});
    }
  }

  aboutToDisappear(): void { this.bars.hide(); }

  build() {
    Stack({alignContent:Alignment.TopStart}) {
      Column() {
        Row() {
          SheetIconButton({controlId:'chat-photo-close',label:interfaceText('关闭',this.language),action:this.close})
        }.width('100%').justifyContent(FlexAlign.End).padding({top:8,right:12,bottom:4})
        Column() { PreviewImage({uri:this.uri}) }.width('100%').layoutWeight(1)
      }.width('100%').height('100%').backgroundColor(Color.Black).translate({x:this.backOffset})
        .padding({top:Math.max(0,this.systemTop - this.globalTop)})
      Column() {}.margin({top:56}).width(28).height('100%').gesture(
        PanGesture({direction:PanDirection.Horizontal}).onActionUpdate(e => {
          this.backOffset = Math.max(0,Math.min(this.viewportWidth,e.offsetX));
        }).onActionEnd(e => {
          if (this.backOffset >= this.viewportWidth * 0.23 || e.velocityX >= 900) { this.close(); }
          else { animateTo({duration:180},() => { this.backOffset = 0; }); }
        }).onActionCancel(() => { this.backOffset = 0; }))
    }.width('100%').height('100%').clip(true).onAreaChange((_old:Area,area:Area) => {
      this.viewportWidth = Number(area.width) || 1;
      this.globalTop = Number(area.globalPosition.y) || 0;
    })
  }
}
