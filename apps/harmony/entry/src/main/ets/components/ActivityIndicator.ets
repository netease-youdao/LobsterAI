import { AnimatorResult } from '@ohos.animator';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct ActivityIndicator {
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  @Prop onPrimary:boolean = false;
  @State phase: number = 0;
  private phaseAnimator?: AnimatorResult;
  private spokes: number[] = [0, 1, 2, 3, 4, 5, 6, 7];

  aboutToAppear(): void {
    this.phaseAnimator = this.getUIContext().createAnimator({
      duration: 800, easing: 'linear', delay: 0, fill: 'none',
      direction: 'normal', iterations: -1, begin: 0, end: 1
    });
    this.phaseAnimator.onFrame = (phase: number) => { this.phase = phase; };
    this.phaseAnimator.play();
  }

  aboutToDisappear(): void {
    this.phaseAnimator?.cancel();
    this.phaseAnimator = undefined;
  }

  build() {
    Stack() {
      ForEach(this.spokes, (index: number) => {
        Stack({ alignContent: Alignment.Top }) {
          Row().width(2.5).height(5.5).borderRadius(1.25).margin({ top: 0.5 })
            .backgroundColor(this.onPrimary ? $r('app.color.primary_action_text') : $r('app.color.secondary'))
            .opacity(0.18 + 0.82 * (1 - ((this.phase - index / 8 + 1) % 1)))
        }.width(20).height(20).rotate({ angle: index * 45 })
      }, (index: number) => index.toString())
    }.width(20).height(20).accessibilityGroup(true).accessibilityText(interfaceText('正在加载', this.language))
  }
}
