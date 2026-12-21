import { playTapFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct ConversationBottomButton {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  onReturn:()=>void = () => {};
  build() {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Row() {
        Image($r('app.media.conversation_arrow_up')).width(21).height(21).rotate({angle:180}).colorFilter(iconTint($r('app.color.ink')))
      }.width(36).height(36).justifyContent(FlexAlign.Center).borderRadius(18)
        .backgroundColor($r('app.color.return_button_fill'))
        .border({width:0.75,color:$r('app.color.return_button_rim'),radius:18})
    }.width(48).height(48).padding(0).margin({bottom:4}).backgroundColor(Color.Transparent)
      .accessibilityText(interfaceText('滚动到底部',this.language)).onClick(() => { playTapFeedback(); this.onReturn(); })
  }
}
