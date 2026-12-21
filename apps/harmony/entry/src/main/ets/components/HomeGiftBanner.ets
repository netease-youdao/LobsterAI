import { ActivityIndicator } from './ActivityIndicator';
import { iconTint } from './IconTint';

@Component
export struct HomeGiftBanner {
  @Prop title:string;
  @Prop action:string;
  @Prop closeLabel:string;
  @Prop loading:boolean;
  @Prop available:boolean;
  @Prop large:boolean;
  claim:() => void = () => {};
  dismiss:() => void = () => {};

  @Builder
  giftTitle() {
    Row({space:8}) {
      Stack() {
        if (this.loading) {
          ActivityIndicator({diameter:20})
        } else {
          Image($r('app.media.daily_check_in_gift')).width(24).height(24)
        }
      }.width(24).height(24)
      Text(this.title).fontSize(15).fontWeight(600).fontColor($r('app.color.gift_banner_title')).layoutWeight(1)
    }.layoutWeight(this.large ? 0 : 1).width(this.large ? '100%' : undefined)
  }

  @Builder
  giftAction() {
    Text(this.action).fontSize(14).fontWeight(600).fontColor($r('app.color.gift_banner_action'))
      .backgroundColor($r('app.color.gift_banner_pill')).borderRadius(24)
      .padding({left:12,right:12,top:6,bottom:6})
  }

  build() {
    Row() {
      Button({type:ButtonType.Normal,stateEffect:false}) {
        if (this.large) {
          Column({space:12}) {
            this.giftTitle()
            this.giftAction()
          }.alignItems(HorizontalAlign.Start).width('100%')
        } else {
          Row({space:12}) {
            this.giftTitle()
            this.giftAction()
          }.width('100%')
        }
      }.layoutWeight(1).constraintSize({minHeight:52}).padding({left:16,top:8,bottom:8})
        .backgroundColor(Color.Transparent).id('home.dailyCheckIn').accessibilityText(this.title+', '+this.action)
        .enabled(this.available).onClick(this.claim)
      Button({type:ButtonType.Circle,stateEffect:false}) {
        Image($r('app.media.close')).width(14).height(14).colorFilter(iconTint($r('app.color.gift_banner_close')))
      }.width(44).height(44).padding(0).backgroundColor(Color.Transparent)
        .id('home.dailyCheckIn.close').accessibilityText(this.closeLabel).onClick(this.dismiss)
    }.width('100%').backgroundColor($r('app.color.gift_banner_surface'))
      .border({width:0.5,radius:12,color:$r('app.color.gift_banner_border')})
  }
}
