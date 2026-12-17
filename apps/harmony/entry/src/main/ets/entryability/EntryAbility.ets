import { installationAccepted } from '../auth/InstallationConsent';
import { interfaceText } from '../model/InterfaceText';
import { serviceOrigin } from '../model/ServiceEnvironment';
import { restoreEnvironment } from '../model/ServiceEnvironmentStore';
import { checkAppUpdate } from '../model/AppUpdate';
import { restoreLanguage } from '../model/AppLanguageStore';
import { InputConnection } from '../model/RemoteInputFile';
import { applyFont, readFont } from '../model/AppFont';
import { bindThemeWindow, releaseThemeWindow, updateSystemBars, restoreTheme } from '../model/AppTheme';
import { accountService } from '../auth/provider';
import { localPreview } from '../auth/LocalPreview';
import { Configuration, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { uiObserver, window } from '@kit.ArkUI';
import { AdaptiveOrientation } from './AdaptiveOrientation';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    this.updateAvatarTheme(this.context.config);
    restoreEnvironment(this.context);
    AppStorage.setOrCreate('showAboutAfterSwitch',want.parameters?.['showAboutAfterSwitch'] === true);
    restoreLanguage(this.context);
    this.pendingWant = want;
    this.context.getApplicationContext().eventHub.on('lobsterInstallationConsent',this.startConsentedServices);
    if (localPreview || installationAccepted(this.context)) this.startConsentedServices();
    if (localPreview && want.parameters?.['remoteHistorySample'] === true) {
      const connection:InputConnection = {origin:'http://127.0.0.1:18743',owner:'local-history-test',headers:{}};
      AppStorage.setOrCreate('remoteInputConnection',connection);
    }
    AppStorage.setOrCreate('businessFormsSample',localPreview && want.parameters?.['businessFormsSample'] === true);
    AppStorage.setOrCreate('billingSample',localPreview && want.parameters?.['billingSample'] === true);
    AppStorage.setOrCreate('desktopCatalogSample', localPreview && want.parameters?.['desktopCatalogSample'] === true);
    AppStorage.setOrCreate('originalDownloadSample', localPreview && want.parameters?.['originalDownloadSample'] === true);
  }
  private pendingWant?:Want;
  private servicesStarted = false;
  private startConsentedServices = ():void => {
    if (this.servicesStarted) return;
    this.servicesStarted = true;
    if (!localPreview) {
      checkAppUpdate();
      accountService.onSessionExpiry?.((owner:string,origin:string) => {
        this.expiredOwner = owner;
        this.expiredOrigin = origin;
        this.showExpiry();
      });
      accountService.browser?.restore(this.context);
      if (this.pendingWant) this.receiveCallback(this.pendingWant);
      if (this.foreground) this.startSessionMonitor();
    }
    this.pendingWant = undefined;
  };
  onNewWant(want:Want):void {
    if (this.servicesStarted) this.receiveCallback(want);
    else if (want.uri) this.pendingWant = want;
  }
  private receiveCallback(want:Want):void {
    if (!localPreview && want.uri && want.action === 'ohos.want.action.viewData') {
      accountService.browser?.receive(this.context,want.uri).catch(() => console.warn('Browser sign-in incomplete'));
    }
  }
  private updateAvatarTheme(config:Configuration):void {
    if (config.colorMode !== undefined) {
      AppStorage.setOrCreate('avatarDarkMode',config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
    }
  }
  private restoreFont():void {
    try { applyFont(this.context,readFont(this.context)); } catch (_) { console.warn('Unable to restore font scale'); }
  }
  onConfigurationUpdate(config:Configuration):void {
    this.orientation.refresh();
    this.refreshOverlaySize?.();
    if (config.fontSizeScale !== undefined) this.restoreFont();
    this.updateAvatarTheme(config);
    updateSystemBars(this.context);
    restoreLanguage(this.context);
  }
  private ui?:UIContext;
  private activeStage?:window.WindowStage;
  private refreshOverlaySize?:()=>void;
  private stopOverlayWatch?:()=>void;
  private foreground = false;
  private expiredOwner = '';
  private expiredOrigin = '';
  private routingExpiry = false;
  private async showExpiry():Promise<void> {
    const ui = this.ui;
    if (!ui || !this.foreground || !this.expiredOwner || this.routingExpiry) return;
    const owner = this.expiredOwner, origin = this.expiredOrigin;
    this.routingExpiry = true;
    try {
      if (await accountService.currentAccountId?.() || origin !== serviceOrigin(AppStorage.get<boolean>('testEnvironment') === true)) {
        this.expiredOwner = '';
        return;
      }
      if (!this.foreground || this.ui !== ui) return;
      const nav = ui.getRouter();
      const page = nav.getState().name;
      const target = page === 'Billing' || page === 'TokenActivity' ? page :
        page === 'Profile' && AppStorage.get<string>('profileSection') === '积分与用量' ? 'Usage' : '';
      const alreadyMandatory = page === 'LoginMethod' && AppStorage.get<boolean>('mandatoryLogin') === true;
      AppStorage.setOrCreate('mandatoryLogin',true);
      if (!alreadyMandatory) {
        nav.clear();
        await nav.replaceUrl({url:'pages/LoginMethod',params:{expiredOwner:owner,expiredOrigin:origin,returnPage:target}});
      }
      this.expiredOwner = '';
      ui.getPromptAction().showToast({message:interfaceText('登录状态已失效，请重新登录',AppStorage.get<string>('appLanguage') || 'zh-Hans')});
    } catch (_) { console.warn('Unable to present expired session'); }
    finally { this.routingExpiry = false; }
  }
  onDestroy():void {
    clearInterval(this.sessionTimer);
    this.context.getApplicationContext().eventHub.off('lobsterInstallationConsent',this.startConsentedServices);
    if (this.servicesStarted) accountService.onSessionExpiry?.();
  }
  private readonly orientation = new AdaptiveOrientation();
  onWindowStageDestroy():void {
    this.orientation.detach();
    this.releaseStageUI();
  }
  private releaseStageUI():void {
    this.activeStage = undefined;
    this.stopOverlayWatch?.();
    this.stopOverlayWatch = undefined;
    this.refreshOverlaySize = undefined;
    this.ui = undefined;
    releaseThemeWindow();
  }
  private sessionTimer: number = -1;
  private syncSession(): void {
    if (!localPreview) accountService.syncConnections?.().catch(() => console.warn('Business session unavailable')).finally(() => this.showExpiry());
  }
  private startSessionMonitor():void {
    clearInterval(this.sessionTimer);
    this.syncSession();
    this.sessionTimer = setInterval(() => this.syncSession(),60000);
  }
  onBackground(): void { this.foreground = false; clearInterval(this.sessionTimer); this.context.getApplicationContext().eventHub.emit('lobsterBackground'); }
  onForeground(): void {
    updateSystemBars(this.context,true);
    this.orientation.refresh();
    this.refreshOverlaySize?.();
    this.foreground = true;
    this.showExpiry();
    if (this.servicesStarted && !localPreview) this.startSessionMonitor();
    restoreLanguage(this.context);
    this.restoreFont();
    this.context.getApplicationContext().eventHub.emit('lobsterForeground');
  }
  onWindowStageCreate(stage: window.WindowStage): void {
    if (this.activeStage) this.releaseStageUI();
    this.activeStage = stage;
    try { restoreTheme(this.context); } catch (_) { console.warn('Unable to restore theme'); }
    const main = stage.getMainWindowSync();
    bindThemeWindow(main,this.context);
    this.orientation.attach(main);
    this.restoreFont();
    this.loadInitialPage(stage);
  }

  private async loadInitialPage(stage: window.WindowStage): Promise<void> {
    let loginRequired = false;
    if (this.servicesStarted && !localPreview && accountService.currentAccountId) {
      try { loginRequired = !(await accountService.currentAccountId()); }
      catch (_) { loginRequired = true; }
    }
    if (this.activeStage !== stage) return;
    AppStorage.setOrCreate('mandatoryLogin',loginRequired);
    await stage.loadContent(!this.servicesStarted ? 'pages/InstallationPrivacy' : loginRequired ? 'pages/LoginMethod' : 'pages/Index');
    if (this.activeStage !== stage) return;
    const main = stage.getMainWindowSync();
    const ui = main.getUIContext();
    this.ui = ui;
    this.watchOverlaySize(main,ui);
    this.showExpiry();
  }

  private watchOverlaySize(main:window.Window,ui:UIContext):void {
    // A fold or display move can change vp without changing the window's pixel bounds.
    const update = (size?:window.Size,density:number = 0):void => {
      if (this.ui !== ui) return;
      try {
        const rect = size ?? main.getWindowProperties().windowRect;
        const width = density > 0 ? rect.width/density : ui.px2vp(rect.width);
        const height = density > 0 ? rect.height/density : ui.px2vp(rect.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
        AppStorage.setOrCreate('overlayWindowWidth',width);
        AppStorage.setOrCreate('overlayWindowHeight',height);
        AppStorage.setOrCreate('overlayLandscape',rect.width > rect.height);
      } catch (_) { /* Window properties can be unavailable during a display switch. */ }
    };
    const resize = (size:window.Size):void => update(size);
    const densityChanged = (info:uiObserver.DensityInfo):void => {
      if (this.ui !== ui) return;
      this.orientation.refresh();
      update(undefined,info.density);
    };
    // A focused editor can use a hardware keyboard. Only an actual IME inset hides the notice.
    const keyboardChanged = (height:number):void => {
      if (this.ui === ui) AppStorage.setOrCreate('keyboardVisible',height > 0);
    };
    this.refreshOverlaySize = () => {
      update();
      try { keyboardChanged(main.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height); }
      catch (_) { /* Retain the last inset during a display switch. */ }
    };
    this.stopOverlayWatch = () => {
      try { main.off('keyboardHeightChange',keyboardChanged); } catch (_) { /* Window destroyed. */ }
      try { main.off('windowSizeChange',resize); } catch (_) { /* Window destroyed. */ }
      try { ui.getUIObserver().off('densityUpdate',densityChanged); } catch (_) { /* UI context destroyed. */ }
    };
    this.refreshOverlaySize();
    try { main.on('keyboardHeightChange',keyboardChanged); }
    catch (_) { console.warn('Unable to observe keyboard height changes'); }
    try { main.on('windowSizeChange',resize); }
    catch (_) { console.warn('Unable to observe window size changes'); }
    // UIObserver is scoped to this window and supports densityUpdate from API 12.
    try { ui.getUIObserver().on('densityUpdate',densityChanged); }
    catch (_) { console.warn('Unable to observe window density changes'); }
  }
}
