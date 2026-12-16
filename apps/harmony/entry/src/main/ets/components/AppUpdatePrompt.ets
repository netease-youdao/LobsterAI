import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hasActiveOverlay, SystemBarLayer } from '../model/AppTheme';
import { openUpdatePage } from '../model/AppUpdate';
import { interfaceText } from '../model/InterfaceText';
import { CompactConfirmationDialog } from './CompactConfirmationDialog';

@Component
export struct AppUpdatePrompt {
  @Prop version:string = '';
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private dialog?:CustomDialogController;
  private main?:window.Window;
  private timer:number = -1;
  private tr(text:string):string { return interfaceText(text,this.language); }

  aboutToAppear():void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      this.main = ctx.windowStage.getMainWindowSync();
      this.main.on('windowEvent',this.schedule);
      this.main.on('keyboardHeightChange',this.schedule);
      this.schedule();
    } catch (_) { this.detachWindow(); }
  }
  private detachWindow():void {
    clearTimeout(this.timer);
    const main = this.main;
    this.main = undefined;
    if (main) {
      // The host may already have destroyed the window during a navigation or restart.
      try { main.off('windowEvent',this.schedule); } catch (_) {}
      try { main.off('keyboardHeightChange',this.schedule); } catch (_) {}
    }
  }
  aboutToDisappear():void {
    this.detachWindow();
    this.dialog?.close();
    this.dialog = undefined;
  }
  private ready():boolean {
    try {
      return !!this.main && !this.dialog && this.main.isFocused() &&
        !this.main.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height;
    } catch (_) { return false; }
  }
  private schedule = ():void => {
    clearTimeout(this.timer);
    if (!this.ready()) return;
    this.timer = setTimeout(() => {
      if (!this.ready()) return;
      if (hasActiveOverlay()) { this.schedule(); return; }
      this.show();
    },250);
  };
  private show():void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const prompt = this.getUIContext().getPromptAction();
    const dismiss = ():void => { AppStorage.setOrCreate('dismissedAppVersion',this.version); };
    const dialogBars = new SystemBarLayer();
    this.dialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:CompactConfirmationDialog({bars:dialogBars,showBrand:true,
        title:this.tr('发现新版本'),message:this.tr('LobsterAI %s 已发布，可前往更新。').replace('%s',this.version),
        cancelLabel:this.tr('暂不更新'),confirmLabel:this.tr('立即更新'),
        cancelId:'app-update-later',confirmId:'app-update-now',cancelAction:dismiss,confirmAction:() => {
          dismiss();
          openUpdatePage(ctx,() => prompt.showToast({message:this.tr('暂时无法打开应用市场')}));
        }}),
      cancel:dismiss,alignment:DialogAlignment.Center,customStyle:true,autoCancel:false,maskColor:$r('app.color.modal_scrim')
    });
    this.dialog.open();
  }

  build() {
    Stack().height(0).width(0).accessibilityLevel('no')
  }
}
