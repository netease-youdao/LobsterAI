import { ActivityIndicator } from './ActivityIndicator';
import { glassMenu } from './GlassSurface';
import { iconTint } from './IconTint';
import { moreHorizontalIcon } from './MoreHorizontalIcon';
import { ActiveProcessIndicator } from './ActiveProcessIndicator';
import { pasteboard } from '@kit.BasicServicesKit';
import { RunNotice } from '../model/CloudTasks';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudRunNotice {
  @Prop @Watch('syncClock') notice:RunNotice = {label:''};
  historical:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State now:number = Date.now();
  private timer:number = -1;
  private syncClock():void {
    clearInterval(this.timer);
    if (this.notice.until) {
      this.now = Date.now();
      this.timer = setInterval(() => { this.now = Date.now(); },1000);
    }
  }
  aboutToAppear():void { this.syncClock(); }
  aboutToDisappear():void { clearInterval(this.timer); }
  private tr(s:string):string { return interfaceText(s,this.language); }
  private hint():string {
    if (this.notice.hint) return this.tr(this.notice.hint);
    const seconds = Math.floor((Date.parse(this.notice.until || '')-this.now)/1000);
    return seconds>0 ? this.tr('预计最多约 %d 分钟内完成核对').replace('%d',String(Math.ceil(seconds/60))) : '';
  }
  private async copy(value?:string):Promise<void> {
    if (!value) return;
    let message = '已复制';
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,value));
    } catch (_) {
      message = '复制失败';
    }
    try {
      this.getUIContext().getPromptAction().showToast({message:this.tr(message)});
    } catch (_) {
      // The page may have closed while the clipboard write was pending.
    }
  }
  @Builder
  copyMenu() {
    Menu() {
      if (this.notice.runId) {
        MenuItem({content:this.tr('复制运行 ID')}).onClick(() => this.copy(this.notice.runId))
      }
      MenuItem({content:this.tr('复制诊断信息')}).onClick(() => this.copy(this.notice.diagnostics))
    }.attributeModifier(glassMenu)
  }
  @Builder
  failure() {
    if (this.notice.credit) {
      Row({space:this.historical ? 7 : 12}) {
        Image($r('app.media.reply_points_stack')).width(this.historical ? 15 : 26).height(this.historical ? 15 : 26).colorFilter(iconTint($r('app.color.credit_gold')))
        Column({space:6}) {
          Text(this.tr('积分不足')).fontSize(this.historical ? 12.5 : 15.5).fontColor($r('app.color.conversation_text'))
          if (!this.historical) { Text(this.tr(this.notice.label)).fontSize(14).fontColor($r('app.color.process_text')) }
        }.alignItems(HorizontalAlign.Start)
      }.width(this.historical ? 'auto' : '100%').padding(this.historical ? 10 : 16).borderRadius(this.historical ? 10 : 16)
        .backgroundColor($r('app.color.credit_surface')).border({width:0.75,color:$r('app.color.credit_border')})
    } else {
      Text(this.tr(this.notice.label)).fontSize(14).lineHeight(20).fontColor($r('app.color.secondary')).margin({top:this.notice.budget ? 12 : 0})
    }
  }
  build() {
    if (this.notice.diagnostics) {
      Column() {
        Column() { this.failure() }.alignItems(HorizontalAlign.Start).width('100%')
          .bindContextMenu(this.copyMenu(),ResponseType.LongPress,{placement:Placement.BottomLeft})
        if (this.notice.runId) {
          Row() {
            Text(this.tr('运行 ID：%s').replace('%s',this.notice.runId!))
              .fontSize(12).fontColor($r('app.color.secondary')).wordBreak(WordBreak.BREAK_ALL).flexShrink(1)
            Button({type:ButtonType.Normal,stateEffect:false}) {
              moreHorizontalIcon(16,$r('app.color.secondary'))
            }.width(44).height(44).padding(0).backgroundColor(Color.Transparent).flexShrink(0)
              .accessibilityText(this.tr('更多信息'))
              .bindMenu(this.copyMenu(),{placement:Placement.BottomRight,showInSubWindow:false})
          }.width('100%')
        }
      }.alignItems(HorizontalAlign.Start).width('100%')
    } else if (this.notice.diagnostics!==undefined) {
      Column() { this.failure() }.alignItems(HorizontalAlign.Start).width('100%')
    } else if (this.notice.process) {
      ActiveProcessIndicator({label:this.notice.label,waiting:!!this.notice.waiting,start:this.notice.start || ''})
    } else {
      Column({space:4}) {
        Row({space:8}) {
          if (this.notice.active) { ActivityIndicator({diameter:14}) }
          Text(this.tr(this.notice.label)).fontSize(14).fontColor($r('app.color.secondary')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        }.width('100%')
        if (this.hint()) { Text(this.hint()).fontSize(12).fontColor($r('app.color.secondary')) }
      }.alignItems(HorizontalAlign.Start).width('100%').padding({top:8,bottom:8})
    }
  }
}
