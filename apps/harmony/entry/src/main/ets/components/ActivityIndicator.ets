import { curves } from '@kit.ArkUI';
import { interfaceText } from '../model/InterfaceText';

@Component
export struct ActivityIndicator {
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  @Prop onPrimary:boolean = false;
  @Prop diameter: number = 20;
  @State angle: number = 0;
  private spokes: number[] = [0, 1, 2, 3, 4, 5, 6, 7];

  build() {
    Stack() {
      ForEach(this.spokes, (index: number) => {
        Stack({ alignContent: Alignment.Top }) {
          Row().width(this.diameter / 8).height(this.diameter * 0.275).borderRadius(this.diameter / 16).margin({ top: this.diameter / 40 })
            .backgroundColor(this.onPrimary ? $r('app.color.primary_action_text') : $r('app.color.secondary'))
            .opacity(1 - index * 0.12)
        }.width(this.diameter).height(this.diameter).rotate({ angle: -index * 45 })
      }, (index: number) => index.toString())
    }.width(this.diameter).height(this.diameter).rotate({ angle: this.angle })
      .accessibilityGroup(true).accessibilityText(interfaceText('正在加载', this.language))
      .onAppear(() => {
        this.getUIContext().animateTo({ duration: 800, curve: curves.stepsCurve(8, true), iterations: -1 },
          () => { this.angle = 360; });
      }).onDisAppear(() => { this.angle = 0; })
  }
}

@Builder
export function refreshIndicator() {
  Row() { ActivityIndicator() }.width('100%').justifyContent(FlexAlign.Center).clip(true)
}
