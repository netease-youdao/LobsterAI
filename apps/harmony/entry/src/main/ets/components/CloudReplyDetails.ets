import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudReplyDetails {
  @Prop model:string = '';
  @Prop credits:string = '';
  @State open:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private textWidth(text:string,size:string):number {
    const ui = this.getUIContext();
    const measured = ui.getMeasureUtils().measureTextSize({textContent:text,fontSize:size});
    return ui.px2vp(Number(measured.width));
  }
  private panelWidth():number {
    const model = this.textWidth(interfaceText('模型',this.language),'12fp') + this.textWidth(this.model,'13fp');
    const credits = this.textWidth(interfaceText('积分',this.language),'12fp') +
      this.textWidth(interfaceText(this.credits,this.language),'13fp');
    return Math.min(260,Math.max(168,65+Math.ceil(Math.max(model,credits))));
  }
  @Builder
  detail(icon:Resource,title:string,value:string) {
    Row({space:6}) {
      Image(icon).width(13).height(13).colorFilter(iconTint($r('app.color.secondary')))
      Text(interfaceText(title,this.language)).fontSize(12).fontColor($r('app.color.secondary'))
      Text(value).fontSize(13).fontColor($r('app.color.ink')).layoutWeight(1).margin({left:10}).textAlign(TextAlign.End)
    }.width('100%')
  }
  @Builder
  panel() {
    Column({space:10}) {
      if (this.model) { this.detail($r('app.media.cloud_reply_model'),'模型',this.model) }
      if (this.model && this.credits) { Divider().strokeWidth(0.5) }
      if (this.credits) { this.detail($r('app.media.cloud_credits_consumed'),'积分',interfaceText(this.credits,this.language)) }
    }.width(this.panelWidth()).padding({left:14,right:14,top:12,bottom:12})
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:16})
  }
  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:2}) {
        ForEach([0,1,2],(n:number) => { Circle().width(2).height(2).foregroundColor($r('app.color.secondary')) })
      }
    }.width(32).height(44).padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(interfaceText('更多信息',this.language)).onClick(() => { this.open = true; })
      .bindPopup(this.open,{builder:this.panel,placement:Placement.Top,enableArrow:false,autoCancel:true,targetSpace:6,
        radius:16,popupColor:$r('app.color.action_menu_fill'),backgroundBlurStyle:BlurStyle.Thin,onStateChange:e => { this.open = e.isVisible; }})
  }
}
