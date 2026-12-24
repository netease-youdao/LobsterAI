import { common } from '@kit.AbilityKit';
import { iconTint } from './IconTint';

@Component
export struct TrialEntry {
  @Prop english:boolean = false;
  @Prop compact:boolean = false;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  onOpen:() => void = () => {};

  private accent():string { return this.dark ? '#B69BFF' : '#7039F5'; }
  private terms():string {
    return this.english ? '7 days of Standard, then renews monthly' : '体验 7 天标准版，之后按月自动续订';
  }
  private showCrown():boolean {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    return (ctx.config.fontSizeScale || 1) <= 1.25;
  }

  build() {
    if (this.compact) {
      Row({space:4}) {
        Text(this.english ? '1,000 credits for ¥0.01' : '¥0.01 解锁 1000 积分')
          .fontSize(14).fontWeight(600).fontColor(this.accent()).flexShrink(1)
        Image($r('app.media.profile_disclosure')).width(14).height(14).colorFilter(iconTint(this.accent()))
      }.padding({left:14,right:10,top:9,bottom:9}).borderRadius(22)
        .border({width:0.5,radius:22,color:this.dark ? '#38B69BFF' : '#387039F5'})
        .linearGradient({angle:90,colors:[[this.dark ? '#29255A' : '#DEE4FF',0],[this.dark ? '#402141' : '#FFE3F4',1]]})
        .accessibilityGroup(true).accessibilityDescription(this.terms()).accessibilityRole(AccessibilityRoleType.BUTTON)
        .id('usage-trial-entry').onClick(this.onOpen)
    } else {
      Row({space:10}) {
        if (this.showCrown()) {
          Image($r('app.media.trial_crown')).width(36).height(30).objectFit(ImageFit.Contain)
        }
        Column({space:3}) {
          Text() {
            if (this.english) { Span('1,000 credits for ') }
            Span('¥0.01').fontColor(this.accent())
            if (!this.english) { Span(' 解锁 1000 积分') }
          }.fontSize(16).lineHeight('22fp').fontWeight(700).fontColor(this.dark ? Color.White : '#19182D')
          Text(this.terms()).fontSize(12.5).lineHeight('17fp').fontColor(this.dark ? '#B5B4CC' : '#565573')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Stack() {
          Image($r('app.media.device_action_arrow')).width(18).height(18).colorFilter(iconTint(Color.White))
        }.width(28).height(28).borderRadius(14).linearGradient({angle:90,colors:[['#6A50F4',0],['#8651FB',0.5],['#C27EFF',1]]})
      }.width('100%').padding({left:16,right:16,top:12,bottom:12})
        .linearGradient({angle:90,colors:[[this.dark ? '#29255A' : '#DEE4FF',0],
          [this.dark ? '#221B35' : '#F2ECFF',0.5],[this.dark ? '#402141' : '#FFE3F4',1]]})
        .id('trial-entry').accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onOpen)
    }
  }
}
