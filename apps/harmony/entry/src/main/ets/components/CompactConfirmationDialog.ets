import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';
import { iconTint } from './IconTint';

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
  confirmAction:(checked:boolean) => void = () => {};
  checkboxLabel:string = '';
  @State checked:boolean = false;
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
      .onClick(() => {
        const checked = this.checkboxLabel ? this.checked : false;
        this.controller?.close();
        if (confirm) this.confirmAction(checked);
        else this.cancelAction();
      })
  }
  build() {
    Scroll() {
      Column({space:16}) {
        if (this.showBrand) {
          Image($r('app.media.login_brand')).width(64).height(64).borderRadius(18).accessibilityLevel('no')
        }
        Text(this.title).width('100%').fontSize(17).lineHeight('24fp').fontWeight(600)
          .fontColor($r('app.color.ink')).textAlign(this.checkboxLabel ? TextAlign.Start : TextAlign.Center)
        Text(this.message).width('100%')
          .fontSize(this.showBrand ? 14 : 13).lineHeight(this.showBrand ? '21fp' : '20fp').fontColor($r('app.color.secondary'))
          .textAlign(this.checkboxLabel ? TextAlign.Start : TextAlign.Center)
        if (this.checkboxLabel) {
          Row({space:8}) {
            Stack() {
              if (this.checked) {
                Image($r('app.media.device_check')).width(15).height(15)
                  .colorFilter(iconTint($r('app.color.primary_action_text')))
              }
            }.width(18).height(18).border({width:1.5,radius:4,color:$r('app.color.ink')})
              .backgroundColor(this.checked ? $r('app.color.primary_action_surface') : Color.Transparent)
            Text(this.checkboxLabel).fontSize(15).fontColor($r('app.color.ink')).layoutWeight(1)
          }.width('100%').constraintSize({minHeight:44}).onClick(() => { this.checked = !this.checked; })
            .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.CHECKBOX)
            .accessibilityChecked(this.checked).accessibilityText(this.checkboxLabel)
        }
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
      .backgroundColor($r('app.color.surface')).borderRadius(24).border({width:0.5,color:$r('app.color.session_modal_border'),radius:24})
      .onAreaChange((_,area) => { this.stacked = Number(area.width) < 302 || (this.host()?.config?.fontSizeScale ?? 1) >= 1.4; })
  }
}
