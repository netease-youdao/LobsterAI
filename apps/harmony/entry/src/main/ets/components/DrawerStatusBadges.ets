import { iconTint } from './IconTint';

@Builder
export function drawerAttentionBadge(label: string) {
  Row({ space: 4 }) {
    Circle().width(4.5).height(4.5).foregroundColor($r('app.color.drawer_attention_dot'))
    Text(label).fontSize(11).lineHeight('17fp').fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.drawer_attention')).maxLines(1)
  }.padding({ left: 6.5, right: 6.5, top: 3, bottom: 3 }).borderRadius(16)
    .backgroundColor($r('app.color.drawer_attention_surface'))
}

@Builder
export function drawerFailureBadge(label: string, size: number = 13) {
  Stack() {
    Circle().width(size).height(size).foregroundColor($r('app.color.drawer_failure'))
    Image($r('app.media.drawer_failure_mark')).width(size).height(size)
  }.width(size).height(size).accessibilityText(label)
}

@Component
export struct DrawerRunningIndicator {
  @State angle: number = 0;
  label: string = '';
  build() {
    Image($r('app.media.drawer_task_arc')).width(15).height(15).colorFilter(iconTint($r('app.color.ink')))
      .rotate({ angle: this.angle }).accessibilityText(this.label)
      .onAppear(() => {
        this.getUIContext().animateTo({ duration: 800, curve: Curve.Linear, iterations: -1 }, () => { this.angle = 360; });
      })
  }
}
