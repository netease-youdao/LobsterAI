import { glassControl } from './GlassSurface';
import { ActivityIndicator } from './ActivityIndicator';
import { iconTint } from './IconTint';

// ArkUI supplies a drag bar for multi-detent sheets. Single-height sheets
// reserve the same space above the entire header, including both hit targets.
@Builder
export function sheetHandle(height:number = 16) {
  Row() {
    Row().width(36).height(4).borderRadius(2).backgroundColor($r('app.color.profile_tertiary'))
  }.width('100%').height(height).justifyContent(FlexAlign.Center)
    .hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
}

@Component
export struct SheetIconButton {
  icon:Resource = $r('app.media.close');
  pickerStyle:boolean = false;
  @Prop dimmed:boolean = false;
  label:string = '';
  controlId:string = '';
  @Prop busy:boolean = false;
  @Prop available:boolean = true;
  action:() => void = () => {};

  build() {
    Button({type:ButtonType.Circle}) {
      Stack() {
        if (this.busy && this.pickerStyle) { ActivityIndicator().scale({x:0.75,y:0.75}) }
        else if (this.busy) { LoadingProgress().width(15).height(15) }
        else { Image(this.icon).width(this.pickerStyle ? 15 : 15.5).height(this.pickerStyle ? 15 : 15.5).colorFilter(iconTint($r('app.color.ink'))) }
      }.width(this.pickerStyle ? 34 : 38).height(this.pickerStyle ? 34 : 38).borderRadius(19)
        .backgroundColor(this.pickerStyle ? $r('app.color.surface') : Color.Transparent)
        .border({width:this.pickerStyle ? 0.5 : 0,color:$r('app.color.border')})
        .attributeModifier(this.pickerStyle ? undefined : glassControl)
    }.width(44).height(44).padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(this.label).id(this.controlId).opacity(this.dimmed ? 0.45 : 1).enabled(this.available && (this.pickerStyle || !this.busy)).onClick(this.action)
  }
}
