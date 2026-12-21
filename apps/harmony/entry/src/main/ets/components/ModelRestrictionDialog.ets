import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';
import { localPreview } from '../auth/LocalPreview';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { interfaceText } from '../model/InterfaceText';

// A dynamically created dialog needs its own observable price state. The
// controller's builder can outlive the row that opened it.
@Observed
export class ModelRestrictionState {
  priority:boolean = false;
}

@CustomDialog
export struct ModelRestrictionDialog {
  bars:SystemBarLayer = new SystemBarLayer();
  controller?:CustomDialogController;
  modelName:string = '';
  @ObjectLink restriction:ModelRestrictionState;
  openPlans:()=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('overlayWindowWidth') windowWidth:number = 640;
  @StorageProp('appFontScale') fontScale:number = 1;
  private tr(value:string):string { return interfaceText(value,this.language); }
  private showPlans():boolean { return localPreview || !!businessFormsConnection(); }
  private title():string { return this.tr(this.restriction.priority ? '订阅解锁此模型' : '模型暂不可用'); }
  private message():string {
    if (this.restriction.priority) { return this.tr('此模型仅限有效订阅用户使用，也可以切换其他可用模型继续。'); }
    return this.tr(this.showPlans() ? '当前账号暂时无法使用「%s」。你可以查看订阅套餐，或选择其他可用模型。' :
      '当前账号暂时无法使用「%s」。请选择其他可用模型。').replace('%s',() => this.modelName);
  }
  private context():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  aboutToAppear():void { this.bars.nativeDialog(this.context()); }
  aboutToDisappear():void { this.bars.hide(); }
  @Builder
  action(primary:boolean) {
    Button(this.tr(primary ? this.showPlans() ? '查看订阅' : '确定' : '换个模型'),{stateEffect:false})
      .id(primary ? 'model-restriction-confirm' : 'model-restriction-cancel').width('100%')
      .constraintSize({minHeight:this.showPlans() ? 48 : 56}).borderRadius(this.showPlans() ? 12 : 14)
      .fontSize(15.5).fontWeight(600).padding({left:8,right:8,top:4,bottom:4})
      .backgroundColor(primary ? $r('app.color.primary_action_surface') : $r('app.color.modal_button_surface'))
      .fontColor(primary ? $r('app.color.primary_action_text') : $r('app.color.ink'))
      .onClick(() => { this.controller?.close(); if (primary && this.showPlans()) { this.openPlans(); } })
  }
  build() {
    Scroll() {
      Column({space:this.showPlans() ? 16 : 20}) {
        Text(this.title()).id('model-restriction-title').width('100%').textAlign(this.showPlans() ? TextAlign.Center : TextAlign.Start)
          .fontSize(this.showPlans() ? 17 : 22).fontWeight(600).fontColor($r('app.color.ink'))
        Text(this.message()).width('100%').fontSize(this.showPlans() ? 13 : 16)
          .lineHeight(this.showPlans() ? '20fp' : '24fp').textAlign(this.showPlans() ? TextAlign.Center : TextAlign.Start)
          .fontColor(this.showPlans() ? $r('app.color.secondary') : $r('app.color.ink'))
        if (this.showPlans() && this.windowWidth >= 350 && this.fontScale < 1.4) {
          Row({space:12}) {
            Column() { this.action(false) }.layoutWeight(1)
            Column() { this.action(true) }.layoutWeight(1)
          }.width('100%').padding({top:8})
        } else {
          Column({space:10}) {
            if (this.showPlans()) { this.action(false) }
            this.action(true)
          }.width('100%').padding({top:this.showPlans() ? 8 : 0})
        }
      }.width('100%').padding(24)
    }.width('calc(100% - 48vp)').constraintSize({maxWidth:this.showPlans() ? 340 : 400,maxHeight:'calc(100% - 48vp)'})
      .backgroundColor($r('app.color.surface')).borderRadius(24).border({width:0.5,color:$r('app.color.session_modal_border'),radius:24})
  }
}
