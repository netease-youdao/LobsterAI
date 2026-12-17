import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';

@CustomDialog
export struct CompactConfirmationDialog {
  bars:SystemBarLayer = new SystemBarLayer();
  destructive:boolean = false;
  showBrand:boolean = false;
  title:string = '';
  message:string = '';
  cancelLabel:string = '';
  confirmLabel:string = '';
  cancelId:string = '';
  confirmId:string = '';
  controller?:CustomDialogController;
  cancelAction:() => void = () => {};
  confirmAction:() => void = () => {};
  @State stacked:boolean = false;
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  aboutToAppear():void { this.bars.nativeDialog(this.host()); }
  aboutToDisappear():void { this.bars.hide(); }

  @Builder
  action(confirm:boolean) {
    Button(confirm ? this.confirmLabel : this.cancelLabel,{type:ButtonType.Normal,stateEffect:false})
      .id(confirm ? this.confirmId : this.cancelId).width('100%').constraintSize({minHeight:48})
      .fontSize(15.5).fontWeight(600).borderRadius(this.destructive ? 100 : 12).padding({left:8,right:8,top:4,bottom:4})
      .backgroundColor(this.destructive ? $r('app.color.session_secondary_surface') : confirm ? $r('app.color.primary_action_surface') : $r('app.color.modal_button_surface'))
      .fontColor(confirm && this.destructive ? $r('app.color.notification_red') : confirm ? $r('app.color.primary_action_text') : $r('app.color.ink'))
      .onClick(() => { this.controller?.close(); if (confirm) this.confirmAction(); else this.cancelAction(); })
  }
  build() {
    Scroll() {
      Column({space:16}) {
        if (this.showBrand) {
          Image($r('app.media.login_brand')).width(64).height(64).borderRadius(18).accessibilityLevel('no')
        }
        Text(this.title).width('100%').fontSize(17).lineHeight('24fp').fontWeight(600)
          .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
        Text(this.message).width('100%')
          .fontSize(this.showBrand ? 14 : 13).lineHeight(this.showBrand ? '21fp' : '20fp').fontColor($r('app.color.secondary')).textAlign(TextAlign.Center)
        if (this.stacked) {
          Column({space:10}) { this.action(false); this.action(true) }.width('100%')
        } else {
          Row({space:12}) {
            Column() { this.action(false) }.layoutWeight(1)
            Column() { this.action(true) }.layoutWeight(1)
          }.width('100%').padding({top:8})
        }
      }.width('100%').padding(24)
    }.width('calc(100% - 48vp)').constraintSize({maxWidth:340,maxHeight:'calc(100% - 48vp)'})
      .backgroundColor($r('app.color.surface')).borderRadius(24).border({width:0.5,color:$r('app.color.border'),radius:24})
      .onAreaChange((_,area) => { this.stacked = Number(area.width) < 302 || (this.host()?.config?.fontSizeScale ?? 1) >= 1.4; })
  }
}
