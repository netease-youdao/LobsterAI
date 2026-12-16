import { glassControl, glassPanel } from './GlassSurface';
import { common } from '@kit.AbilityKit';
import { HomeDesktopState,homeDesktopSubtitle } from '../model/HomeDesktopAvailability';
import { interfaceText } from '../model/InterfaceText';
import { ActivityIndicator } from './ActivityIndicator';
import { iconTint } from './IconTint';

@Component
export struct HomeDesktopStatusBanner {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop status:HomeDesktopState = {kind:'ready',title:'',placeholder:''};
  @Prop cloud:boolean = false;
  @Prop other:boolean = false;
  @Prop highlighted:boolean = false;
  @Prop retrying:boolean = false;
  choose:()=>void = () => {};
  connect:()=>void = () => {};
  retry:()=>void = () => {};
  @State largeText:boolean = false;
  @Builder
  label() {
    Row({space:10}) {
      Stack() {
        if (this.status.kind === 'missing' || this.status.kind === 'network') {
          Image(this.status.kind === 'missing' ? $r('app.media.drawer_computer') : $r('app.media.device_wifi_off'))
            .width(19).height(19).colorFilter(iconTint(this.status.kind === 'missing' ? $r('app.color.secondary') : $r('app.color.drawer_attention_dot')))
        } else { Image($r('app.media.home_status_alert_filled')).width(19).height(19) }
      }.width(24).height(24).accessibilityLevel('no-hide-descendants')
      Column({space:2}) {
        Text(interfaceText(this.status.title,this.language)).fontSize(14.5).lineHeight(18).fontWeight(600)
          .fontColor($r('app.color.ink')).maxLines(this.largeText ? undefined : 1).textOverflow({overflow:TextOverflow.Ellipsis})
        Text(interfaceText(homeDesktopSubtitle(this.status.kind,this.cloud,this.other),this.language)).fontSize(13)
          .fontColor($r('app.color.secondary')).maxLines(this.largeText ? undefined : 2).textOverflow({overflow:TextOverflow.Ellipsis})
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }.width('100%')
  }
  @Builder
  actions() {
    Row({space:8}) {
      if (this.status.kind !== 'network' && (this.cloud || this.other)) {
        Button(interfaceText('切换',this.language),{stateEffect:false}).type(ButtonType.Capsule).id('home-status-switch')
          .fontSize(13).height(32).padding({left:12,right:12}).fontColor($r('app.color.ink')).backgroundColor(Color.Transparent)
          .borderRadius(16).attributeModifier(glassControl).onClick(this.choose)
      }
      Button({type:ButtonType.Capsule,stateEffect:false}) {
        if (this.retrying && this.status.kind !== 'missing') { ActivityIndicator().scale({x:0.65,y:0.65}) }
        else { Text(interfaceText(this.status.kind === 'missing' ? '去连接' : '重试',this.language)).fontSize(13).fontWeight(600).fontColor($r('app.color.primary_action_text')) }
      }.height(32).padding({left:13,right:13}).backgroundColor($r('app.color.primary_action_surface')).id('home-status-action')
        .enabled(this.status.kind === 'missing' || !this.retrying).accessibilityText(interfaceText(this.status.kind === 'missing' ? '去连接' : this.retrying ? '检查中…' : '重试',this.language))
        .onClick(() => { if (this.status.kind === 'missing') this.connect(); else this.retry(); })
    }
  }
  build() {
    Column() {
      if (this.largeText) { Column({space:10}) { this.label(); this.actions() }.width('100%').alignItems(HorizontalAlign.Start) }
      else {
        Row({space:10}) { Column() { this.label() }.layoutWeight(1); this.actions() }.width('100%')
      }
    }.width('100%').constraintSize({maxWidth:720}).padding({left:14,right:14,top:12,bottom:12}).id('home-desktop-status')
      .borderRadius(16).attributeModifier(glassPanel)
      .border({width:this.highlighted ? 1.25 : 0.75,color:this.highlighted ? $r('app.color.drawer_attention_dot') : $r('app.color.glass_panel_edge')})
      .animation({duration:this.highlighted ? 140 : 280}).margin({top:4,bottom:4})
      .onAreaChange(() => { this.largeText = ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5; })
  }
}
