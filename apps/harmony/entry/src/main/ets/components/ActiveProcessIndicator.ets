import { settings } from '@kit.BasicServicesKit';
import { elapsedLabel, processLabel } from '../model/CloudProcess';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct ActiveProcessIndicator {
  @Prop label: string = '';
  @Prop @Watch('syncClock') waiting: boolean = false;
  @Prop @Watch('syncClock') start: string = '';
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  @State private now: number = Date.now();
  @State private reduced: boolean = true;
  @State private pulse: number = 0;
  @State private sweep: number = -0.85;
  private began: number = Date.now();
  private timer: number = -1;
  private mounted: boolean = false;

  private syncClock(): void {
    clearInterval(this.timer);
    this.began = Date.now();
    this.now = this.began;
    if (this.mounted && (this.waiting || this.start)) {
      this.timer = setInterval(() => { this.now = Date.now(); }, this.waiting ? 200 : 1000);
    }
  }

  aboutToAppear(): void {
    this.mounted = true;
    this.syncClock();
    settings.getValue(this.getUIContext().getHostContext()!, settings.display.ANIMATOR_DURATION_SCALE)
      .catch(() => '1').then((scale: string) => {
        if (!this.mounted || (scale.trim() && Number(scale) === 0)) return;
        this.reduced = false;
      });
  }

  aboutToDisappear(): void {
    this.mounted = false;
    clearInterval(this.timer);
  }

  private title(): string {
    return interfaceText(processLabel(this.label, this.waiting, this.now - this.began, this.reduced), this.language);
  }

  private animate(): void {
    const context = this.getUIContext();
    context.animateTo({duration:900, curve:Curve.EaseInOut, playMode:PlayMode.Alternate, iterations:-1},
      () => { this.pulse = 1; });
    context.animateTo({duration:2400, curve:Curve.Linear, iterations:-1}, () => { this.sweep = 0.85; });
  }

  build() {
    Row({space:8}) {
      Circle().width(8).height(8).foregroundColor($r('app.color.running_indicator'))
        .opacity(this.reduced ? 0.7 : 0.35 + 0.55 * this.pulse)
        .scale({x:this.reduced ? 1 : 0.8 + 0.2 * this.pulse, y:this.reduced ? 1 : 0.8 + 0.2 * this.pulse})
        .accessibilityLevel('no')
      Stack() {
        Text(this.title()).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          .accessibilityText(this.waiting && this.now - this.began < 30000 ?
            interfaceText('正在思考', this.language) : this.title())
        if (!this.reduced) {
          Row().width('100%').height('20fp').position({x:0,y:0})
            .linearGradient({direction:GradientDirection.Right, colors:[
              [Color.Transparent,0.32],[$r('app.color.conversation_text'),0.5],[Color.Transparent,0.68]]})
            .translate({x:this.sweep * 100 + '%'}).blendMode(BlendMode.SRC_ATOP)
            .hitTestBehavior(HitTestMode.None).onAppear(() => this.animate())
        }
      }.blendMode(BlendMode.SRC_OVER,BlendApplyType.OFFSCREEN).clip(true).flexShrink(1)
      if (elapsedLabel(this.start,this.now)) {
        Text(elapsedLabel(this.start,this.now)).accessibilityLevel('no').fontSize(12).fontColor($r('app.color.secondary'))
      }
    }.width('100%').padding({top:6,bottom:6})
  }
}
