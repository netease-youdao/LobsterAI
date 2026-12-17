import { ActivityIndicator } from './ActivityIndicator';
import { glassMenu } from './GlassSurface';
import { iconTint } from './IconTint';
import { processLabel,elapsedLabel } from '../model/CloudProcess';
import { pasteboard,settings } from '@kit.BasicServicesKit';
import { RunNotice } from '../model/CloudTasks';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct CloudRunNotice {
  @Prop @Watch('syncClock') notice:RunNotice = {label:''};
  historical:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State now:number = Date.now();
  private began:number = Date.now();
  private timer:number = -1;
  @State reduced:boolean = false;
  @State age:number = 0;
  private wasWaiting:boolean = false;
  private mounted:boolean = false;
  private syncClock():void {
    if (!this.mounted) return;
    const waiting = !!this.notice.waiting;
    if (waiting!==this.wasWaiting) { this.began = Date.now(); this.age = 0; }
    this.wasWaiting = waiting;
    clearInterval(this.timer);
    this.now = Date.now();
    if (this.notice.process || this.notice.until) {
      this.timer = setInterval(() => {
        this.now = Date.now();
        this.age = Math.max(0,this.now-this.began);
      },this.notice.process ? 200 : 1000);
    }
  }
  aboutToAppear():void {
    this.mounted = true;
    this.syncClock();
    if (this.notice.process) {
      settings.getValue(this.getUIContext().getHostContext()!,settings.display.ANIMATOR_DURATION_SCALE).then((v:string) => {
        if (this.mounted) this.reduced = v.trim()!=='' && Number(v)===0;
      }).catch(() => {});
    }
  }
  aboutToDisappear():void { this.mounted = false; clearInterval(this.timer); }
  private tr(s:string):string { return interfaceText(s,this.language); }
  private label():string {
    return this.tr(processLabel(this.notice.label,!!this.notice.waiting,this.age,this.reduced));
  }
  private pulse():number {
    return (1-Math.cos(Math.PI*this.age/900))/2;
  }
  private hint():string {
    if (this.notice.hint) return this.tr(this.notice.hint);
    const seconds = Math.floor((Date.parse(this.notice.until || '')-this.now)/1000);
    return seconds>0 ? this.tr('预计最多约 %d 分钟内完成核对').replace('%d',String(Math.ceil(seconds/60))) : '';
  }
  @Builder
  copyMenu() {
    Menu() {
      MenuItem({content:this.tr('复制诊断信息')}).onClick(() => {
        pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,this.notice.diagnostics || '')).catch(() => {});
      })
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
      Column() { this.failure() }.alignItems(HorizontalAlign.Start).width('100%').bindContextMenu(this.copyMenu(),ResponseType.LongPress,{placement:Placement.BottomLeft})
    } else if (this.notice.diagnostics!==undefined) {
      Column() { this.failure() }.alignItems(HorizontalAlign.Start).width('100%')
    } else {
      Column({space:4}) {
        Row({space:8}) {
          if (this.notice.process) {
            Circle().width(8).height(8).foregroundColor($r('app.color.running_indicator'))
              .opacity(this.reduced ? 0.7 : 0.35+0.55*this.pulse())
              .scale({x:this.reduced ? 1 : 0.8+0.2*this.pulse(),y:this.reduced ? 1 : 0.8+0.2*this.pulse()})
          } else if (this.notice.active) { ActivityIndicator({diameter:14}) }
          Text(this.label()).fontSize(14).fontColor($r('app.color.secondary')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
            .accessibilityText(this.notice.waiting && this.age<30000 ? this.tr('正在思考') : this.label())
          if (elapsedLabel(this.notice.start,this.now)) { Text(elapsedLabel(this.notice.start,this.now)).accessibilityLevel('no').fontSize(12).fontColor($r('app.color.secondary')) }
        }.width('100%')
        if (this.hint()) { Text(this.hint()).fontSize(12).fontColor($r('app.color.secondary')) }
      }.alignItems(HorizontalAlign.Start).width('100%').padding({top:this.notice.process ? 6 : 8,bottom:this.notice.process ? 6 : 8})
    }
  }
}
