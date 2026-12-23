import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';

@CustomDialog
export struct NoticeDialog {
  bars:SystemBarLayer = new SystemBarLayer();
  controlId:string = 'notice';
  title: string = '';
  message: string = '';
  confirmLabel: string = '';
  controller?: CustomDialogController;

  aboutToAppear(): void {
    this.bars.nativeDialog(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }
  aboutToDisappear(): void {
    this.bars.hide();
  }
  build() {
    Column({ space: 20 }) {
      Scroll() {
        Column({ space: 20 }) {
          Text(this.title).id(this.controlId+'-title').width('100%')
            .fontSize(22).lineHeight('29fp').fontWeight(600).fontColor($r('app.color.ink'))
            .accessibilityGroup(true).accessibilityLevel('yes')
          Text(this.message).id(this.controlId+'-message').width('100%')
            .fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink'))
        }.width('100%')
      }.width('100%').flexShrink(1)
      Button(this.confirmLabel, { type: ButtonType.Normal, stateEffect: false }).id(this.controlId+'-confirm')
        .width('100%').constraintSize({ minHeight: 56 }).padding({ left: 12, right: 12, top: 4, bottom: 4 })
        .fontSize(15.5).fontWeight(600).fontColor($r('app.color.primary_action_text')).borderRadius(14)
        .backgroundColor($r('app.color.primary_action_surface')).onClick(() => this.controller?.close())
    }.id(this.controlId+'-card').width('calc(100% - 48vp)').constraintSize({ maxWidth: 400, maxHeight: 'calc(100% - 32vp)' })
      .padding(24).backgroundColor($r('app.color.surface')).borderRadius(24)
      .border({ width: 0.5, color: $r('app.color.session_modal_border'), radius: 24 })
      .shadow({ radius: 22, offsetY: 10, color: '#2E000000' })
  }
}
