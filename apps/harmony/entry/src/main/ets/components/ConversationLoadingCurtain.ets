import { interfaceText } from '../model/InterfaceText';
import { ActivityIndicator } from './ActivityIndicator';

@Component
export struct ConversationLoadingCurtain {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  cached:boolean = false;
  @State private showSpinner:boolean = false;
  private timer:number = -1;

  aboutToAppear():void {
    if (this.cached) {
      this.timer = setTimeout(() => { this.showSpinner = true; },160);
    } else {
      this.showSpinner = true;
    }
  }

  aboutToDisappear():void { clearTimeout(this.timer); }

  build() {
    Stack() {
      if (this.showSpinner) { ActivityIndicator({diameter:26}) }
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
      .hitTestBehavior(HitTestMode.Block).accessibilityGroup(true)
      .accessibilityText(interfaceText('正在加载对话…',this.language))
  }
}
