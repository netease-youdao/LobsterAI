import { iconTint } from './IconTint';

// Keep the Android text-button touch target even where only a small caption is visible.
@Component
export struct ProfileRetryAction {
  @Prop controlId:string = '';
  @Prop label:string = '';
  @Prop appearance:string = 'link';
  @Prop available:boolean = true;
  action:()=>void = () => {};

  private tint():Resource {
    if (this.appearance === 'balance') return $r('app.color.profile_retry');
    if (this.appearance === 'usage') return $r('app.color.history_active');
    if (this.appearance === 'footer') return $r('app.color.secondary');
    if (this.appearance === 'pricing') return $r('app.color.pricing_primary');
    return $r('app.color.ink');
  }
  private prominent():boolean { return this.appearance === 'balance' || this.appearance === 'usage'; }

  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:6}) {
        if (this.appearance === 'plans') {
          Image($r('app.media.profile_retry')).width(13).height(13).colorFilter(iconTint(this.tint()))
        }
        Text(this.label).fontSize(this.prominent() ? 15.5 : this.appearance === 'footer' ? 12.5 : 14)
          .lineHeight(this.prominent() ? '22fp' : this.appearance === 'footer' ? '17fp' : '20fp')
          .fontWeight(this.prominent() ? 600 : this.appearance === 'footer' ? 400 : 500)
          .fontColor(this.tint()).flexShrink(1)
      }.justifyContent(FlexAlign.Center)
    }.id(this.controlId).backgroundColor(Color.Transparent).height('auto').constraintSize({minHeight:48,minWidth:48})
      .padding({left:this.appearance === 'footer' ? 8 : 12,right:this.appearance === 'footer' ? 8 : 12})
      .enabled(this.available).accessibilityText(this.label).onClick(() => { if (this.available) this.action(); })
  }
}
