import { common } from '@kit.AbilityKit';
import { ConversationMessageSpacing } from '../model/ConversationMessageSpacing';
import { iconTint } from './IconTint';

@Component
export struct DesktopRunNotice {
  @Prop title:string = '';
  @Prop detail:string = '';
  @Prop informational:boolean = false;
  @Prop retryLabel:string = '';
  @Prop retryEnabled:boolean = true;
  @Prop actionId:string = 'detail-stop-retry';
  retryStop:()=>void = () => {};

  private stacked():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5;
  }
  @Builder
  retryAction() {
    if (this.retryLabel) {
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Text(this.retryLabel).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.history_active'))
      }.constraintSize({minWidth:48,minHeight:48}).padding({left:4,right:4}).backgroundColor(Color.Transparent)
        .id(this.actionId).enabled(this.retryEnabled)
        .onClick(() => { if (this.retryEnabled) this.retryStop(); })
    }
  }
  build() {
    Row({space:8}) {
      Row({space:8}) {
        Image(this.informational ? $r('app.media.notice_info_circle') : $r('app.media.reply_alert_circle'))
          .width(16.8).height(16.8).margin({top:2}).accessibilityLevel('no')
          .colorFilter(iconTint(this.informational ? $r('app.color.history_neutral') : $r('app.color.history_warning')))
        Column({space:3}) {
          Text(this.title).fontSize(15).lineHeight('21fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          if (this.detail) {
            Text(this.detail).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
          }
          if (this.stacked()) { this.retryAction() }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).alignItems(VerticalAlign.Top)
      if (!this.stacked()) { this.retryAction() }
    }.width('100%').alignItems(VerticalAlign.Center).padding({left:12,right:12,top:10,bottom:10})
      .border({width:0.5,radius:10,color:this.informational ? $r('app.color.run_info_border') : $r('app.color.run_warning_border')})
      .backgroundColor(this.informational ? $r('app.color.run_info_fill') : $r('app.color.run_warning_fill'))
      .margin({top:ConversationMessageSpacing.noticeVertical,bottom:ConversationMessageSpacing.noticeVertical})
  }
}
