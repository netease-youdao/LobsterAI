import { ActivityIndicator } from './ActivityIndicator';
import { common } from '@kit.AbilityKit';
import { iconTint } from './IconTint';

// The list or scroll container supplies the available height and centres the state.
@Component
export struct ReadStateContent {
  @Prop icon:Resource = $r('app.media.reply_alert_circle');
  @Prop badge?:Resource = undefined;
  @Prop showRetry:boolean = true;
  @Prop deviceLabel:string = '';
  @Prop title:string = '';
  @Prop message:string = '';
  @Prop controlId:string = '';
  @Prop retryLabel:string = '';
  @Prop retryEnabled:boolean = true;
  retry?:()=>void;

  private largeText():boolean {
    const host = this.getUIContext().getHostContext() as common.UIAbilityContext;
    return (host?.config.fontSizeScale ?? 1) >= 1.5;
  }

  build() {
    Column() {
      Stack() {
        Image(this.icon).width(this.badge ? 30 : 32).height(this.badge ? 30 : 32).colorFilter(iconTint($r('app.color.history_neutral')))
          .accessibilityLevel('no')
        if (this.badge) {
          Stack() {
            Image(this.badge).width(11).height(11).colorFilter(iconTint($r('app.color.history_neutral')))
          }.width(22).height(22).borderRadius(11).backgroundColor($r('app.color.session_modal_surface'))
            .border({width:0.75,color:$r('app.color.border')}).translate({x:25,y:25}).accessibilityLevel('no-hide-descendants')
        }
      }.width(64).height(64).borderRadius(20).backgroundColor($r('app.color.device_error_icon_surface'))
      Text(this.title).margin({top:16}).fontSize(15.5).lineHeight('22fp').fontWeight(600)
        .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
      if (this.deviceLabel) {
        Row({space:6}) {
          Circle().width(6).height(6).foregroundColor($r('app.color.history_neutral'))
          Text(this.deviceLabel).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral')).flexShrink(1)
            .maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
        }.margin({top:10}).backgroundColor($r('app.color.context')).borderRadius(30)
          .border({width:0.5,color:$r('app.color.border')}).padding({left:10,right:10,top:5,bottom:5})
      }
      Text(this.message).margin({top:8}).fontSize(14).lineHeight('20fp')
        .fontColor($r('app.color.history_neutral')).textAlign(TextAlign.Center)
      if (this.retry && this.showRetry && this.badge) {
        Row({space:8}) {
          if (!this.retryEnabled) { ActivityIndicator().scale({x:0.7,y:0.7}) }
          Text(this.retryLabel).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
        }.id(this.controlId).margin({top:24}).width('100%').justifyContent(FlexAlign.Center)
          .constraintSize({maxWidth:this.largeText() ? '100%' : 168,minHeight:44})
          .border({width:0.75,color:$r('app.color.border'),radius:12}).padding({left:16,right:16,top:10,bottom:10})
          .backgroundColor($r('app.color.context')).enabled(this.retryEnabled).opacity(this.retryEnabled ? 1 : 0.72)
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.retryLabel).onClick(()=>{ if (this.retryEnabled) this.retry?.(); })
      } else if (this.retry && this.showRetry) {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Text(this.retryLabel).fontSize(15.5).lineHeight('22fp').fontWeight(600)
            .fontColor($r('app.color.primary_action_text')).textAlign(TextAlign.Center)
            .opacity(this.retryEnabled ? 1 : 0.45)
        }.id(this.controlId).margin({top:24}).width('100%').height('auto')
          .constraintSize({maxWidth:this.largeText() ? '100%' : 180,minHeight:44})
          .borderRadius(12).padding({left:12,right:12,top:8,bottom:8})
          .backgroundColor($r('app.color.primary_action_surface')).enabled(this.retryEnabled)
          .accessibilityText(this.retryLabel).onClick(() => this.retry?.())
      }
    }.width('100%').constraintSize({maxWidth:360}).padding(32)
  }
}

@Component
export struct ReadRetryRow {
  @Prop controlId:string = '';
  @Prop label:string = '';
  @Prop retryEnabled:boolean = true;
  retry:()=>void = () => {};

  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:7}) {
        Image($r('app.media.device_refresh')).width(14).height(14)
          .colorFilter(iconTint($r('app.color.history_active'))).accessibilityLevel('no')
        Text(this.label).fontSize(16).lineHeight('24fp').fontColor($r('app.color.history_active'))
          .textAlign(TextAlign.Center).flexShrink(1)
      }.justifyContent(FlexAlign.Center).width('100%')
    }.id(this.controlId).backgroundColor(Color.Transparent).accessibilityText(this.label)
      .width('100%').height('auto').constraintSize({minHeight:48}).padding({left:12,right:12,top:8,bottom:8})
      .enabled(this.retryEnabled).onClick(() => this.retry())
  }
}
