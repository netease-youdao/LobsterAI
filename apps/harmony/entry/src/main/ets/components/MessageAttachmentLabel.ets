import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';
import { common } from '@kit.AbilityKit';
import { ToolBlock } from '../model/ToolCalls';
import { isDirectoryAttachment } from '../model/InputAttachment';
import { ArtifactIcon } from './ArtifactIcon';

@Component
export struct MessageAttachmentLabel {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop file: ToolBlock = {type:'attachment'};
  @Prop busy: boolean = false;
  @Prop failed: boolean = false;
  @Prop interactive: boolean = false;
  openFile: () => void = () => {};
  @State largeText: boolean = false;

  private updateScale(): void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.largeText = (ctx?.config?.fontSizeScale ?? 1) >= 1.5;
  }

  aboutToAppear(): void { this.updateScale(); }

  @Builder
  desktopHint() {
    Text(this.language === 'en' ? 'View on computer' : '电脑查看').fontSize(12.5).lineHeight(17).fontColor($r('app.color.secondary')).maxLines(1).flexShrink(0)
  }

  @Builder
  label() {
    Column({space:4}) {
      Row({space:8}) {
        if (isDirectoryAttachment(this.file.mimeType)) {
          Image($r('app.media.message_attachment_folder')).width(16).height(16).flexShrink(0)
        } else {
          ArtifactIcon({file:this.file,iconSize:18,foldedOnly:true})
        }
        Text(this.file.name ?? interfaceText(isDirectoryAttachment(this.file.mimeType) ? '文件夹' :
          this.file.mimeType?.startsWith('image/') ? '图片' : '文件',this.language))
          .fontSize(14).lineHeight(20).fontColor($r('app.color.ink')).flexShrink(1)
          .maxLines(this.file.availability === 'desktop_only' && !this.largeText ? 1 : 2)
          .textOverflow({overflow:TextOverflow.Ellipsis})
        if (this.file.availability === 'desktop_only') {
          if (!this.largeText) { this.desktopHint() }
        } else if (this.busy) {
          ActivityIndicator({diameter:16}).accessibilityText(this.language === 'en' ? 'Downloading' : '正在下载')
        } else if (this.failed) {
          Text(interfaceText('重试',this.language)).fontSize(14).fontColor($r('app.color.login_error'))
        } else if (this.file.availability !== 'ready' && this.file.reason?.trim()) {
          Text(this.file.reason).fontSize(12.5).lineHeight(17).fontColor($r('app.color.secondary'))
        }
      }
      if (this.file.availability === 'desktop_only' && this.largeText) {
        Row() { this.desktopHint() }.padding({left:22})
      }
    }.alignItems(HorizontalAlign.Start)
      .justifyContent(FlexAlign.Center)
      .padding(10)
      .constraintSize({minHeight:44})
      .backgroundColor($r('app.color.chat_attachment'))
      .border({width:0.5,color:$r('app.color.border'),radius:12})
      .onAreaChange(() => this.updateScale())
  }

  build() {
    if (this.interactive) {
      Column() { this.label() }.onClick(this.openFile)
    } else { this.label() }
  }
}
