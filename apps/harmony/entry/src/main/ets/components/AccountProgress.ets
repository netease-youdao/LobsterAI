import { ActivityIndicator } from './ActivityIndicator';

@Component
export struct AccountProgress {
  @Prop label:string;

  build() {
    Stack() {
      Row({space:10}) {
        ActivityIndicator()
        Text(this.label).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
      }.padding({left:20,right:20,top:14,bottom:14}).borderRadius(48)
        .backgroundBlurStyle(BlurStyle.Thick).backgroundColor($r('app.color.account_surface'))
        .shadow({radius:8,offsetY:3,color:'#18000000'}).accessibilityGroup(true)
    }.width('100%').height('100%').backgroundColor('#26000000').hitTestBehavior(HitTestMode.Block)
  }
}
