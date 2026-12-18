import { AnimatorResult } from '@ohos.animator';

@Component
export struct LoginBrandMotion {
  @Prop @Watch('syncMotion') running:boolean = false;
  @Prop eyebrow:boolean = false;
  @Prop label:string = '';
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State phase:number = 0;
  @State entrance:number = 1;
  private pulse?:AnimatorResult;
  private reveal?:AnimatorResult;
  private mounted:boolean = false;

  aboutToAppear():void {
    this.mounted = true;
    if (this.running) {
      this.entrance = 0;
      this.reveal = this.getUIContext().createAnimator({
        duration:460,easing:'linear',delay:this.eyebrow ? 50 : 0,fill:'forwards',direction:'normal',iterations:1,begin:0,end:1
      });
      this.reveal.onFrame = (progress:number):void => {
        if (!this.mounted || !this.running) return;
        const x = 8 * progress;
        this.entrance = (1 - (1 + x) * Math.exp(-x)) / (1 - 9 * Math.exp(-8));
      };
      this.reveal.play();
    }
    this.syncMotion();
  }
  private syncMotion():void {
    if (!this.mounted) return;
    if (!this.running) {
      this.stopMotion();
    } else if (!this.pulse) {
      this.pulse = this.getUIContext().createAnimator({
        duration:this.eyebrow ? 2200 : 3200,easing:'ease-in-out',delay:0,fill:'none',
        direction:'alternate',iterations:-1,begin:0,end:1
      });
      this.pulse.onFrame = (progress:number):void => { if (this.mounted && this.running) this.phase = progress; };
      this.pulse.play();
    }
  }
  private stopMotion():void {
    this.pulse?.cancel(); this.pulse = undefined;
    this.reveal?.cancel(); this.reveal = undefined;
    this.entrance = 1; this.phase = 0;
  }
  aboutToDisappear():void { this.mounted = false; this.stopMotion(); }
  private scaleFactor():number {
    if (!this.running) return 1;
    return this.eyebrow ? .85 + .60 * this.phase : .94 + .14 * this.phase;
  }
  build() {
    if (this.eyebrow) {
      Row({space:7}) {
        Stack() {
          Circle().width(12).height(12).foregroundColor(this.dark ? '#47FF785A' : '#38EF5038')
            .scale({x:this.scaleFactor(),y:this.scaleFactor()}).opacity(this.running ? .9 - .75 * this.phase : 1)
          Circle().width(7).height(7).foregroundColor($r('app.color.coral'))
        }.width(12).height(12)
        Text(this.label).fontSize(13).lineHeight('16fp').fontWeight(FontWeight.Medium)
          .fontColor(this.dark ? '#D4D8E5' : '#4A4552')
      }.padding({left:13,right:15,top:6.5,bottom:6.5}).borderRadius(20)
        .backgroundColor(this.dark ? '#12FFFFFF' : '#D6FFFFFF')
        .border({width:.5,radius:20,color:this.dark ? '#3DFF785A' : '#2EEF5038'})
        .shadow({radius:this.dark ? 0 : 5,color:'#20EF5038'}).opacity(this.entrance).translate({y:8*(1-this.entrance)})
    } else {
      Stack() {
        Row().width(146.2).height(146.2)
          .radialGradient({center:['50%','50%'],radius:73.1,colors:[[this.dark ? '#38FF6B4D' : '#2EE7421A',0],[Color.Transparent,1]]})
          .scale({x:this.scaleFactor(),y:this.scaleFactor()}).opacity(this.running ? .72 + .28 * this.phase : 1)
        Image($r('app.media.login_brand')).width(68).height(68).borderRadius(19)
          .shadow({radius:12,color:this.dark ? '#50FF6B4D' : '#40E7421A'})
      }.width(68).height(68).clip(false).opacity(this.entrance).translate({y:10*(1-this.entrance)}).accessibilityLevel('no')
    }
  }
}
