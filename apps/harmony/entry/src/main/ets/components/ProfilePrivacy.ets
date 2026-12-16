import { analytics } from '../model/AppAnalytics';
import { ProfileSwitch } from './ProfileSwitch';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

const consentFile = 'lobster_rlog_preferences';
const analyticsKey = 'installation.rlog.usageAnalyticsEnabled';

@Component
export struct ProfilePrivacy {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @State microphone: string = '去设置';
  @State analytics: boolean = false;
  @State savingAnalytics:boolean = false;
  @State analyticsUnavailable:boolean = false;

  private ctx(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private status(permission: Permissions): string {
    try {
      const token = this.ctx().applicationInfo.accessTokenId;
      return abilityAccessCtrl.createAtManager().checkAccessTokenSync(token,permission) ===
        abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED ? '已开启' : '未开启';
    } catch (_) { return '去设置'; }
  }
  private refresh(): void {
    this.microphone = this.status('ohos.permission.MICROPHONE');
  }
  private onForeground = ():void => { this.refresh(); if (!this.savingAnalytics) this.readAnalytics(); };
  aboutToDisappear(): void {
    this.ctx().getApplicationContext().eventHub.off('lobsterForeground',this.onForeground);
  }
  aboutToAppear(): void {
    this.ctx().getApplicationContext().eventHub.on('lobsterForeground',this.onForeground);
    this.refresh();
    this.readAnalytics();
  }
  private readAnalytics():void {
    try {
      const value = preferences.getPreferencesSync(this.ctx(),{name:consentFile}).getSync(analyticsKey,true);
      this.analytics = value === true;
      this.analyticsUnavailable = false;
      if (!this.savingAnalytics) analytics.permissionChanged(this.analytics);
    } catch (_) {
      this.analytics = false;
      this.analyticsUnavailable = true;
      analytics.permissionChanged(false);
    }
  }
  private openingSettings:boolean = false;
  private async openSettings(): Promise<void> {
    if (this.openingSettings) return;
    const ctx = this.ctx();
    this.openingSettings = true;
    const operation = analytics.begin('help_action',{operation:'open_system_settings',page:'privacy'});
    try {
      await ctx.startAbility({bundleName:'com.huawei.hmos.settings',abilityName:'com.huawei.hmos.settings.MainAbility',
        uri:'application_info_entry',parameters:{pushParams:ctx.abilityInfo.bundleName}});
      operation.finish('accepted');
    } catch (_) {
      operation.finish('failed');
      this.getUIContext().getPromptAction().showToast({message:this.tr('无法打开应用权限设置')});
    } finally { this.openingSettings = false; }
  }
  private async setAnalytics(value: boolean): Promise<void> {
    if (this.savingAnalytics || this.analyticsUnavailable || value === this.analytics) return;
    this.savingAnalytics = true;
    const previous = this.analytics;
    this.analytics = value;
    if (!value) analytics.permissionChanged(false);
    try {
      const store = preferences.getPreferencesSync(this.ctx(),{name:consentFile});
      store.putSync(analyticsKey,value);
      try { await store.flush(); }
      catch (error) {
        // putSync updates the shared in-memory store before flush commits it.
        if (store.getSync(analyticsKey,previous) === value) store.putSync(analyticsKey,previous);
        throw error as Error;
      }
    } catch (_) {
      this.analytics = previous;
      this.getUIContext().getPromptAction().showToast({message:this.tr('统计设置保存失败')});
    } finally { this.savingAnalytics = false; analytics.permissionChanged(this.analytics); }
  }
  @Builder
  permission(label: string, description: string, image: Resource, id: string) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:12}) {
        Stack() { Image(image).width(19).height(19).colorFilter(iconTint($r('app.color.ink'))).opacity(0.86) }.width(20).height(20)
        Column({space:3}) {
          Text(this.tr(label)).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
          Text(this.tr(description)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        Text(this.tr(id === 'album' ? '系统选取' : id === 'camera' ? '系统相机' : this.microphone)).fontSize(14).lineHeight('20fp')
          .fontColor($r('app.color.secondary'))
        Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.profile_tertiary')))
      }.width('100%').constraintSize({minHeight:56}).padding({left:18,right:18,top:12,bottom:12})
    }.id('privacy-' + id).width('100%').padding(0).borderRadius(0).backgroundColor(Color.Transparent)
      .accessibilityGroup(true).onClick(() => this.openSettings())
  }
  @Builder
  section(title: string) {
    Text(this.tr(title)).fontSize(13).lineHeight('20fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary')).margin({left:6,bottom:8})
  }
  build() {
    Scroll() {
      Column() {
        this.section('系统权限')
        Column() {
          this.permission('相册','发送图片、视频与反馈截图',$r('app.media.profile_photo'),'album')
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52})
          this.permission('相机','拍摄并发送照片',$r('app.media.camera'),'camera')
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52})
          this.permission('麦克风','语音输入与转文字',$r('app.media.mic'),'microphone')
        }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
        Text(this.tr('前往系统设置可随时开启或关闭各项权限。')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
          .margin({left:6,right:6,top:10,bottom:16})
        this.section('数据与隐私')
        Column({space:8}) {
          Row({space:12}) {
            Text(this.tr('帮助改进 LobsterAI')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink')).layoutWeight(1)
            ProfileSwitch({checked:this.analytics,controlId:'privacy-analytics',label:this.tr('帮助改进 LobsterAI'),
              onChanged:(on:boolean) => this.setAnalytics(on)}).enabled(!this.savingAnalytics && !this.analyticsUnavailable)
          }.width('100%').constraintSize({minHeight:48})
          if (this.analyticsUnavailable) {
            Button(this.tr('重新加载'),{stateEffect:false}).id('privacy-analytics-retry').fontSize(14).fontColor($r('app.color.profile_retry'))
              .backgroundColor(Color.Transparent).constraintSize({minHeight:48}).onClick(() => this.readAnalytics())
          }
          Text(this.tr('允许发送基础使用统计，帮助我们改进功能体验。不会上传对话内容、文件内容或 API Key。'))
            .width('100%').fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
        }.width('100%').padding({left:18,right:18,top:12,bottom:12}).backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
      }.width('100%').constraintSize({maxWidth:720}).alignItems(HorizontalAlign.Start)
        .padding({left:16,right:16,top:12,bottom:28})
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
