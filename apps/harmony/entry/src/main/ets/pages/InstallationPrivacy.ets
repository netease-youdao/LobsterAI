import { common } from '@kit.AbilityKit';
import { acceptInstallationPrivacy } from '../auth/InstallationConsent';
import { accountService } from '../auth/provider';
import { SystemBarLayer } from '../model/AppTheme';
import { interfaceText } from '../model/InterfaceText';

@Entry
@Component
struct InstallationPrivacy {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State private availableHeight:number = 640;
  @State private saving:boolean = false;

  private tr(value:string):string { return interfaceText(value,this.language); }
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private toast(message:string):void { this.getUIContext().getPromptAction().showToast({message:this.tr(message)}); }
  private bars:SystemBarLayer = new SystemBarLayer();
  private overlayBars:SystemBarLayer = new SystemBarLayer();
  onPageShow():void {
    this.bars.page(this.host(),$r('app.color.device_auxiliary'));
    this.overlayBars.dialog(this.host());
  }
  onPageHide():void { this.overlayBars.hide(); this.bars.hide(); }
  onBackPress():boolean { this.decline(); return true; }
  private decline():void { if (!this.saving) this.host().terminateSelf().catch(() => {}); }

  private openPolicy(filename:string):void {
    if (this.saving) return;
    this.host().startAbility({action:'ohos.want.action.viewData',entities:['entity.system.browsable'],
      uri:'https://c.youdao.com/dict/hardware/law/'+filename})
      .catch(() => this.toast('暂时无法打开链接，请稍后重试。'));
  }
  private async accept():Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await acceptInstallationPrivacy(this.host());
      let loginRequired = false;
      if (accountService.currentAccountId) {
        try { loginRequired = !(await accountService.currentAccountId()); }
        catch (_) { loginRequired = true; }
      }
      AppStorage.setOrCreate('mandatoryLogin',loginRequired);
      await this.getUIContext().getRouter().replaceUrl({url:loginRequired ? 'pages/LoginMethod' : 'pages/Index'});
    } catch (_) { this.toast('保存失败，请重试。'); }
    finally { this.saving = false; }
  }
  @Builder
  paragraph(label:string) {
    Text(this.tr(label)).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink')).width('100%')
  }

  build() {
    Stack() {
      Column() {
        Text('LobsterAI').fontSize(34).fontWeight(700).fontColor($r('app.color.ink')).margin({top:64})
      }.width('100%').height('100%').backgroundColor($r('app.color.device_auxiliary')).accessibilityLevel('no-hide-descendants')
      Rect().width('100%').height('100%').foregroundColor($r('app.color.modal_scrim')).accessibilityLevel('no')
      Column({space:24}) {
        Scroll() {
          Column({space:16}) {
            Text(this.tr('欢迎使用 LobsterAI')).id('installation-title').fontSize(22).fontWeight(600)
              .fontColor($r('app.color.ink')).textAlign(TextAlign.Center).width('100%').padding({bottom:8})
            this.paragraph('感谢您选择 LobsterAI。我们重视您的隐私与个人信息安全。')
            Text() {
              Span(this.tr('开始使用前，请阅读并了解'))
              Span(this.tr('《LobsterAI服务协议》')).fontWeight(600).decoration({type:TextDecorationType.Underline})
                .onClick(() => this.openPolicy('service_agreement.html'))
              Span(this.tr('与'))
              Span(this.tr('《LobsterAI个人信息处理规则》')).fontWeight(600).decoration({type:TextDecorationType.Underline})
                .onClick(() => this.openPolicy('personal_information_processing.html'))
              Span(this.tr('。'))
            }.fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink')).width('100%').enabled(!this.saving)
            this.paragraph('这两份文件介绍了 LobsterAI 的服务内容和使用规则，以及个人信息的收集、使用、存储、保护和对外提供方式。您也可以从中了解如何管理个人信息、行使相关权利。')
            this.paragraph('点击“同意”，表示您接受上述协议与政策，并同意我们在提供基本服务所必需的范围内处理您的个人信息。涉及额外的信息处理或设备权限时，我们会在您使用相应功能前说明用途，并另行征求您的同意。')
          }.width('100%')
        }.width('100%').constraintSize({maxHeight:Math.max(64,Math.min(680,this.availableHeight-32)-128)}).scrollBar(BarState.Auto)
        Row({space:12}) {
          Button(this.tr('不同意'),{type:ButtonType.Normal,stateEffect:false}).id('installation-decline').layoutWeight(1)
            .height(56).borderRadius(14).fontSize(16).fontWeight(600)
            .fontColor($r('app.color.ink')).backgroundColor($r('app.color.modal_button_surface')).onClick(() => this.decline())
          Button(this.tr('同意'),{type:ButtonType.Normal,stateEffect:false}).id('installation-accept').layoutWeight(1)
            .height(56).borderRadius(14).fontSize(16).fontWeight(600)
            .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface')).onClick(() => this.accept())
        }.width('100%').enabled(!this.saving)
      }.padding(24).width('calc(100% - 32vp)').constraintSize({maxWidth:480})
        .backgroundColor($r('app.color.session_modal_surface')).borderRadius(28)
        .border({width:1,color:$r('app.color.session_modal_border'),radius:28})
    }.width('100%').height('100%').onAreaChange((_,area) => { this.availableHeight = Number(area.height); })
  }
}
