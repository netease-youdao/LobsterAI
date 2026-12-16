import { iconTint } from './IconTint';

@Component
export struct ConversationChoiceMark {
  @Prop multiple:boolean = false;
  @Prop checked:boolean = false;

  build() {
    Stack() {
      if (this.checked) {
        Image($r('app.media.device_check')).width(12).height(12).colorFilter(iconTint($r('app.color.primary_action_text')))
      }
    }.width(this.multiple ? 22 : 24).height(this.multiple ? 22 : 24)
      .borderRadius(this.multiple ? 6 : 12)
      .border({width:1.5,color:this.checked ? $r('app.color.primary_action_surface') : $r('app.color.question_ring')})
      .backgroundColor(this.checked ? $r('app.color.primary_action_surface') : Color.Transparent)
      .margin({top:1}).flexShrink(0).accessibilityLevel('no-hide-descendants')
  }
}
