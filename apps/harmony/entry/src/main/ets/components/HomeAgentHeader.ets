import { glassControl } from './GlassSurface';
import { LengthMetrics } from '@kit.ArkUI';
import { AgentAvatar } from './AgentAvatar';
import { ActivityIndicator } from './ActivityIndicator';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { ComposerAgent } from '../model/DrawerAgents';
import { HomeAgentLayout, homeAgentLayout } from '../model/HomeAgentLayout';

@Component
export struct HomeAgentHeader {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop agent:ComposerAgent = {label:'',icon:'',main:false};
  @Prop viewportHeight:number = 720;
  @Prop fontScale:number = 1;
  @State private titleHeight:number = 0;
  @Prop warning:string = '';
  @Prop refreshing:boolean = false;
  @Prop switchable:boolean = false;
  refresh:() => void = () => {};
  pick:() => void = () => {};

  private headerLayout():HomeAgentLayout {
    return homeAgentLayout(this.viewportHeight,this.fontScale,this.titleHeight);
  }

  @Builder
  action(reload:boolean) {
    Row({space:5}) {
      if (reload && this.refreshing) {
        Stack() { ActivityIndicator().scale({x:0.6,y:0.6}) }.width(12).height(12)
      } else if (reload) {
        Image($r('app.media.device_refresh')).width(11.5).height(11.5).colorFilter(iconTint($r('app.color.ink')))
      }
      Text(interfaceText(reload ? '刷新状态' : '切换 Agent',this.language)).fontSize(13).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.ink')).textAlign(TextAlign.Center).flexShrink(1)
    }.constraintSize({minHeight:32}).padding({left:12,right:12}).borderRadius(24)
      .attributeModifier(glassControl).enabled(!reload || !this.refreshing)
      .id(reload ? 'home-agent-refresh' : 'home-agent-switch').accessibilityGroup(true)
      .onClick(() => { if (reload) this.refresh(); else this.pick(); })
  }
  build() {
    Column() {
      if (this.headerLayout().halo > 0) {
        Stack() {
          AgentAvatar({icon:this.agent.icon,main:false,diameter:56})
        }.width(this.headerLayout().halo).height(this.headerLayout().halo)
          .radialGradient({center:['50%','50%'],radius:this.headerLayout().halo / 2,
            colors:[[$r('app.color.home_agent_glow'),0.18],[$r('app.color.home_agent_glow_edge'),1]]})
          .margin({bottom:this.headerLayout().gap})
      }
      Text(this.agent.label).id('home-agent-name').fontSize(24).fontWeight(600).lineHeight('30fp').letterSpacing(-0.3)
        .fontColor($r('app.color.ink')).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis}).textAlign(TextAlign.Center)
        .onAreaChange((_,area:Area) => {
          const height = Number(area.height);
          if (height > 0 && height !== this.titleHeight) this.titleHeight = height;
        })
      if (this.warning) {
        Column({space:10}) {
          Row({space:6}) {
            Image($r('app.media.notice_info_circle')).width(13).height(13).margin({top:2}).colorFilter(iconTint($r('app.color.history_warning')))
            Text(interfaceText(this.warning,this.language)).fontSize(13).lineHeight('17fp').layoutWeight(1).fontColor($r('app.color.history_warning'))
          }.id('home-agent-warning').alignItems(VerticalAlign.Top).width('100%').constraintSize({maxWidth:320}).padding({left:14,right:14,top:9,bottom:9})
            .backgroundColor($r('app.color.home_agent_warning_fill')).border({width:0.5,radius:14,color:$r('app.color.home_agent_warning_border')})
          Flex({direction:FlexDirection.Row,wrap:FlexWrap.Wrap,justifyContent:FlexAlign.Center,space:{main:LengthMetrics.vp(10),cross:LengthMetrics.vp(10)}}) {
            this.action(true)
            if (this.switchable) { this.action(false) }
          }
        }.width('100%').margin({top:14})
      }
    }.width('100%').padding({top:this.headerLayout().inset,bottom:this.headerLayout().inset})
  }
}
