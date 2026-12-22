import { AccountProgress } from '../components/AccountProgress';
import { WorkspaceTeam } from '../auth/AccountService';
import { analytics } from '../model/AppAnalytics';
import { LoginBrandMotion } from '../components/LoginBrandMotion';
import { iconTint } from '../components/IconTint';
import { accessibility } from '@kit.AccessibilityKit';
import { settings, systemDateTime } from '@kit.BasicServicesKit';
import { LoginReturn } from '../auth/ProfileSignIn';
import { serviceOrigin } from '../model/ServiceEnvironment';
import { interfaceText } from '../model/InterfaceText';
import { AccountSessionError, UpstreamSms } from '../auth/AccountService';
import { accountService } from '../auth/provider';
import { LoginPhone } from '../components/LoginPhone';
import { LoginCode } from '../components/LoginCode';
import { loginNumber } from '../model/PhoneInput';
import { LoginCodeCooldowns } from '../model/VerificationCode';
import { common } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { SystemBarLayer } from '../model/AppTheme';

enum WorkspaceStage { Idle, Loading, Choosing, Entering, Failed }

interface LoginCapability {
  title: string;
  summary: string;
}

const cards: LoginCapability[] = [
  { title: '调研报告', summary: '从搜集资料，到完成汇报' },
  { title: '数据分析', summary: '把杂乱数据，变成清晰报告' },
  { title: '文档处理', summary: '成堆的资料，也能有条有理' },
  { title: '应用开发', summary: '一句需求，做出能用的应用' },
  { title: '定时任务', summary: '每天要看的，它会准时送到' },
  { title: '网页操作', summary: '重复的网页操作，让它代劳' },
  { title: '长期记忆', summary: '你的习惯，不用每次重说' },
];

enum Step { Method, Consent, Phone, Code }

@Component
struct LoginFlow {
  @StorageProp('appLanguage') loginLanguage:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.loginLanguage); }
  @Link step: Step;
  @Prop previewFlow: boolean = false;
  @Prop @Watch('readMotionPreference') visiblePage: boolean = true;
  @Prop mandatory: boolean = false;
  onSuccess: () => Promise<void> = async () => {};
  onClose: () => void = () => {};
  @Link methodsOpen:boolean;
  @Link regionMenuOpen:boolean;
  @State employeeTarget:boolean = false;
  @StorageProp('employeeWaiting') employeeWaiting:boolean = false;
  @StorageProp('employeeConfirmation') employeeConfirmation:string = '';
  @StorageProp('employeeFailed') employeeFailed:boolean = false;
  @State @Watch('destinationChanged') phone: string = '';
  @State @Watch('destinationChanged') prefix: string = '86';
  @State workspace:WorkspaceStage = WorkspaceStage.Idle;
  @State teams:WorkspaceTeam[] = [];
  @State code: string = '';
  @Link @Watch('announceError') error: string;
  @State agreed: boolean = false;
  @State @Watch('announceError') challengeError: string = '';
  @State seconds: number = 0;
  @Link busy: boolean;
  @Link sendingCode: boolean;
  @Link challenge: UpstreamSms | undefined;
  private cooldowns:LoginCodeCooldowns = new LoginCodeCooldowns();
  private challengeNumber:string = '';
  private timer: number = -1;
  private carousel: SwiperController = new SwiperController();

  private stopTimer(): void {
    clearInterval(this.timer);
    this.timer = -1;
  }

  @State touchGuide: boolean = false;
  @State reducedMotion: boolean = false;
  private active: boolean = false;
  private touchGuideChanged = (enabled: boolean): void => { this.touchGuide = enabled; };
  private announceError(): void {
    const message = this.challenge ? this.challengeError : this.error;
    if (!message || !this.touchGuide || !this.active || !this.visiblePage) return;
    const host = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const event = new accessibility.EventInfo('announceForAccessibility', host.abilityInfo.bundleName, 'common');
    event.textAnnouncedForAccessibility = this.tr(message);
    accessibility.sendAccessibilityEvent(event).catch(() => {});
  }
  private readMotionPreference(): void {
    if (!this.visiblePage) return;
    const host = this.getUIContext().getHostContext();
    if (!host) return;
    try { this.reducedMotion = Number(settings.getValueSync(host, settings.display.ANIMATOR_DURATION_SCALE, '1')) === 0; }
    catch (_) { this.reducedMotion = false; }
  }
  aboutToAppear(): void {
    this.active = true;
    this.touchGuide = accessibility.isOpenTouchGuideSync();
    accessibility.on('touchGuideStateChange', this.touchGuideChanged);
    this.readMotionPreference();
  }
  aboutToDisappear(): void {
    this.active = false;
    if (this.workspace !== WorkspaceStage.Idle) accountService.workspaces?.cancel();
    this.stopTimer();
    this.agreed = false;
    this.code = '';
    accessibility.off('touchGuideStateChange', this.touchGuideChanged);
  }

  private destinationChanged():void {
    this.stopTimer();
    this.seconds = 0;
    this.error = '';
    this.code = '';
    this.challenge = undefined;
    this.challengeNumber = '';
    this.challengeError = '';
  }

  private tick():void {
    const number = loginNumber(this.phone,this.prefix);
    this.seconds = this.cooldowns.remaining(number,systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
    if (this.seconds === 0) this.stopTimer();
  }

  private async enterCode(resend: boolean): Promise<void> {
    const number = loginNumber(this.phone,this.prefix);
    if (!number || this.busy || !this.agreed || (!this.previewFlow && !accountService.sms)) return;
    this.tick();
    if (this.seconds > 0 && resend) return;
    this.error = '';
    if (!this.seconds) {
      if (!this.previewFlow && accountService.sms) {
        const origin = this.step;
        const request = analytics.begin('auth_action',{operation:'send_code'});
        this.busy = true;
        this.sendingCode = true;
        try {
          const challenge = await accountService.sms.sendCode(number, this.getUIContext());
          request.success();
          if (!this.active || this.step !== origin || loginNumber(this.phone,this.prefix) !== number) return;
          if (challenge) {
            this.challengeNumber = number;
            this.challengeError = '';
            this.challenge = challenge;
            return;
          }
        } catch (e) {
          request.failure();
          if (!this.active || this.step !== origin || loginNumber(this.phone,this.prefix) !== number) return;
          this.error = e instanceof AccountSessionError ? e.message : '验证码发送失败，请重试';
          return;
        } finally {
          if (this.active) {
            this.sendingCode = false;
            this.busy = false;
          }
        }
      }
      this.cooldowns.record(number,systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
      this.code = '';
    }
    this.stopTimer();
    this.tick();
    this.timer = setInterval(() => { this.tick(); }, 250);
    this.step = Step.Code;
  }

  private async signedIn():Promise<void> {
    this.agreed = false;
    this.code = '';
    this.stopTimer();
    await this.onSuccess();
  }

  private async verify(code?: string): Promise<void> {
    if (this.previewFlow) {
      this.code = '';
      this.error = '预览模式，未校验验证码';
      return;
    }
    const number = loginNumber(this.phone,this.prefix);
    if (!accountService.sms || this.busy || !this.agreed || !number) return;
    if (code === undefined && (!this.challenge || this.challengeNumber !== number)) {
      this.dismissChallenge();
      return;
    }
    this.busy = true;
    this.error = '';
    this.challengeError = '';
    const verification = analytics.begin('auth_action',{operation:code === undefined ? 'verify_sent_sms' : 'verify_code'});
    try {
      // The account provider performs verification and session creation in the same call.
      await accountService.sms.verifyCode(number, code);
      verification.success();
      if (accountService.workspaces) {
        if (!this.active) { accountService.workspaces.cancel(); return; }
        this.challenge = undefined;
        this.code = '';
        this.stopTimer();
        this.step = Step.Method;
        await this.discoverWorkspaces();
        return;
      }
      analytics.begin('auth_action',{operation:'login'}).loginSucceeded();
      if (this.active) await this.signedIn();
    } catch (e) {
      if (e instanceof AccountSessionError) {
        verification.success();
        analytics.begin('auth_action',{operation:'login'}).failure();
      } else verification.failure();
      if (!this.active) return;
      if (code === undefined) {
        this.challengeError = e instanceof AccountSessionError ? e.message : '尚未确认收到您发送的短信，请确认发送成功后稍候重试。';
      } else {
        this.code = '';
        this.error = e instanceof AccountSessionError ? e.message : '验证失败，请重试';
      }
      return;
    } finally {
      if (this.active && this.workspace === WorkspaceStage.Idle) this.busy = false;
    }
  }

  private async discoverWorkspaces():Promise<void> {
    if (!accountService.workspaces || this.workspace === WorkspaceStage.Loading) return;
    this.workspace = WorkspaceStage.Loading;
    try {
      const teams = await accountService.workspaces.discover();
      if (!this.active) return;
      this.teams = teams;
      if (teams.length) this.workspace = WorkspaceStage.Choosing;
      else await this.enterWorkspace();
    } catch (_) {
      if (this.active) this.workspace = WorkspaceStage.Failed;
    }
  }

  private async enterWorkspace(id?:string):Promise<void> {
    if (!accountService.workspaces || this.workspace === WorkspaceStage.Entering) return;
    if (this.teams.length) this.workspace = WorkspaceStage.Entering;
    const operation = analytics.begin('auth_action',{operation:'login'});
    try {
      await accountService.workspaces.select(id);
      operation.loginSucceeded();
      if (this.active) await this.signedIn();
    } catch (_) {
      operation.failure();
      if (this.active) this.workspace = WorkspaceStage.Failed;
    }
  }

  private async leaveWorkspace():Promise<void> {
    if (this.workspace !== WorkspaceStage.Failed) return;
    this.workspace = WorkspaceStage.Loading;
    accountService.workspaces?.cancel();
    try {
      await accountService.signOut?.();
      this.teams = [];
      this.workspace = WorkspaceStage.Idle;
      this.busy = false;
      this.agreed = false;
    } catch (_) { this.workspace = WorkspaceStage.Failed; }
  }

  private openPolicy(file: string): void {
    router.pushUrl({url:'pages/Profile',params:{policyFile:file}})
      .catch(() => { this.getUIContext().getPromptAction().showToast({ message:this.tr('协议暂不可用，请稍后重试。') }); });
  }

  private proceedWithConsent(): void {
    if (this.previewFlow) { this.step = Step.Phone; return; }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    if (this.employeeTarget && accountService.browser) {
      this.step = Step.Method;
      accountService.browser.start(ctx);
    } else {
      accountService.browser?.cancel(ctx);
      this.step = Step.Phone;
    }
  }
  private chooseMethod(employee:boolean):void {
    this.employeeTarget = employee;
    this.methodsOpen = false;
    this.error = '';
    if (this.agreed) this.proceedWithConsent();
    else this.step = Step.Consent;
  }
  private dismissEmployeeError(): void {
    this.error = '';
    accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }
  private async confirmEmployee():Promise<void> {
    if (this.busy || !accountService.browser) return;
    this.busy = true;
    const login = analytics.begin('auth_action',{operation:'login'});
    try { await accountService.browser.confirm(); login.loginSucceeded(); if (this.active) await this.signedIn(); }
    catch (_) { login.failure(); if (this.active) this.error = '员工登录未完成，请重试。'; }
    finally { if (this.active) this.busy = false; }
  }
  @Builder
  otherMethods() {
    Column({space:12}) {
      Row() {
        Text(this.tr('其他登录方式')).layoutWeight(1).fontSize(20).fontWeight(600)
        Button(this.tr('取消'),{stateEffect:false}).backgroundColor(Color.Transparent).fontColor($r('app.color.secondary')).onClick(() => { this.methodsOpen = false; })
      }.width('100%')
      Button({ type: ButtonType.Normal, stateEffect: false }) {
        Row({ space: 12 }) {
          if (!this.employeeWaiting && accountService.browser) {
            Image(accountService.browser.logo).width(40).height(40).padding(9)
              .backgroundColor($r('app.color.surface')).borderRadius(12).accessibilityLevel('no')
          }
          Text(this.tr(this.employeeWaiting ? '取消等待登录' : '网易员工登录')).layoutWeight(1)
            .fontColor($r('app.color.ink')).fontSize(17).fontWeight(600)
          Image($r('app.media.next')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
        }.width('100%')
      }.id('employee-method').width('100%').constraintSize({ minHeight: 56 }).padding(14)
        .backgroundColor($r('app.color.drawer_canvas')).borderRadius(18)
        .accessibilityText(this.tr(this.employeeWaiting ? '取消等待登录' : '网易员工登录')).onClick(() => {
          if (this.employeeWaiting) {
            this.methodsOpen = false;
            accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext);
          } else this.chooseMethod(true);
        })
    }.width('100%').padding({left:20,right:20,top:24,bottom:32})
  }

  @State policySize:number = 13;
  @State splitPolicy:boolean = false;

  private measurePolicy(available:number,dialog:boolean):void {
    const label = this.tr('我已阅读并同意') + this.tr('个人信息处理规则') +
      (this.loginLanguage === 'en' ? ' and ' : '和') + this.tr('服务协议');
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({textContent:label,fontSize:'13fp'});
    const width = ui.px2vp(Number(size.width));
    if (dialog) this.splitPolicy = available > 0 && width > available;
    else this.policySize = this.loginLanguage !== 'en' && this.fontScale() <= 1.15 && available > 0 && width > available ?
      Math.max(11.5,13 * (available - 1) / width) : 13;
  }

  @Builder
  policyText(dialog:boolean = false) {
    Text() {
      Span(this.tr('我已阅读并同意') + (dialog && this.splitPolicy ? '\n' : '')).fontColor($r('app.color.login_secondary'))
        .onClick(() => { if (this.step === Step.Method) { this.agreed = !this.agreed; } })
      Span(this.tr('个人信息处理规则')).decoration({ type: TextDecorationType.Underline })
        .onClick(() => { this.openPolicy('personal_information_processing.html'); })
      Span(this.loginLanguage === 'en' ? ' and ' : '和').fontColor($r('app.color.login_secondary'))
        .onClick(() => { if (this.step === Step.Method) { this.agreed = !this.agreed; } })
      Span(this.tr('服务协议')).decoration({ type: TextDecorationType.Underline })
        .onClick(() => { this.openPolicy('service_agreement.html'); })
    }.fontSize(dialog ? 13 : this.policySize).lineHeight(dialog ? '20fp' : '18fp')
      .fontColor($r('app.color.login_ink')).textAlign(TextAlign.Center).flexShrink(1)
  }

  @State pageHeight: number = 0;
  @State split: boolean = false;
  @State dockHeight: number = 0;

  private fontScale(): number {
    return (this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1;
  }
  private carouselHeight(): number {
    const scale = this.fontScale();
    return Math.max(92, (this.loginLanguage === 'en' ? 124 : 92) * scale);
  }
  private brandMotionAllowed():boolean {
    return this.visiblePage && this.step === Step.Method && !this.methodsOpen && !this.employeeConfirmation &&
      !this.employeeFailed && !this.error && !this.touchGuide && !this.reducedMotion;
  }
  @Builder
  hero() {
    Column({ space: 12 }) {
      LoginBrandMotion({running:this.brandMotionAllowed()})
      Text('LobsterAI').fontSize(23).fontWeight(FontWeight.Bold)
      LoginBrandMotion({eyebrow:true,label:this.tr('百万用户都喜欢的办公 Agent'),running:this.brandMotionAllowed()})
      Swiper(this.carousel) {
        ForEach(cards, (card: LoginCapability) => {
          Column({ space: 12 }) {
            Text(this.tr(card.title)).fontColor($r('app.color.secondary')).letterSpacing(1.2).fontSize(12.5).fontWeight(FontWeight.Medium)
            Text(this.tr(card.summary)).fontFamily('serif').fontSize(24).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center)
          }.width('100%').justifyContent(FlexAlign.Center)
            .accessibilityGroup(true).accessibilityText(this.tr(card.title) + (this.loginLanguage === 'en' ? '. ' : '。') + this.tr(card.summary))
            .onClick(() => { this.carousel.showNext(); })
        }, (card: LoginCapability) => card.title)
      }.width('100%').margin({ top: 16 }).height(this.carouselHeight()).indicator(new DotIndicator().itemWidth(4).itemHeight(4).selectedItemWidth(16).selectedItemHeight(4).selectedColor($r('app.color.coral'))).loop(true).interval(3600).duration(this.reducedMotion ? 0 : 380)
      .autoPlay(this.brandMotionAllowed())
    }.width('100%').constraintSize({ maxWidth: 380 }).padding(16)
  }

  @Builder
  loginActions() {
    Column() {
      Column({ space: 6 }) {
        Button(this.tr('手机号登录'),{stateEffect:false}).backgroundColor($r('app.color.login_ink')).fontColor($r('app.color.home_canvas')).enabled(this.previewFlow || accountService.sms !== undefined).width('100%').constraintSize({ minHeight: 54 }).fontSize(16)
          .onClick(() => {
            this.chooseMethod(false);
          })
        if (!this.previewFlow && accountService.browser) {
          Button(this.tr('其他登录方式'),{stateEffect:false}).id('other-login-methods').width('100%').constraintSize({ minHeight: 48 }).fontSize(13).backgroundColor(Color.Transparent)
            .fontColor($r('app.color.secondary')).onClick(() => { this.methodsOpen = true; })
            .bindSheet($$this.methodsOpen,this.otherMethods(),{
              borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
              maskColor:$r('app.color.modal_scrim'),backgroundColor:$r('app.color.surface'),height:SheetSize.FIT_CONTENT,showClose:false,dragBar:false,preferType:SheetType.BOTTOM})

        }
        if (!this.previewFlow && !accountService.sms) {
          Text(this.tr(accountService.unavailableMessage)).fontSize(14).fontColor($r('app.color.login_error')).padding(12)
        }
      }.width('100%').constraintSize({ maxWidth: 408 }).padding({ left: 24, right: 24 })
      Row({ space: 6 }) {
        Stack({ alignContent: Alignment.End }) {
          if (this.agreed) {
            Image($r('app.media.login_consent_checked')).width(18).height(18).scale({ x: 1.05, y: 1.05 })
              .accessibilityLevel('no')
          } else {
            Image($r('app.media.login_consent_unchecked')).width(17).height(17).accessibilityLevel('no')
          }
        }.width(44).height(44).flexShrink(0).id('login-agreement-checkbox').accessibilityRole(AccessibilityRoleType.CHECKBOX).accessibilityChecked(this.agreed)
          .accessibilityText(this.tr(this.agreed ? '已同意协议' : '同意协议')).focusable(true).onClick(() => { this.agreed = !this.agreed; })
        this.policyText()
      }.justifyContent(FlexAlign.Center).width('100%').constraintSize({ maxWidth: 424 })
        .onAreaChange((_,area) => { this.measurePolicy(Number(area.width) - 16 - 36 - 44 - 6,false); })
        .padding({ left: 16, right: 36 }).margin({ top: !this.previewFlow && accountService.browser ? 4 : 14 })
    }.width('100%')
  }

  @Builder
  methodPage() {
    Stack({ alignContent: Alignment.TopEnd }) {
      Scroll() {
        if (this.split) {
          Row() {
            Column() { this.hero() }.layoutWeight(1)
            Column() { this.loginActions() }.layoutWeight(1)
          }.width('100%').constraintSize({ minHeight: this.pageHeight }).padding({ top: 56, bottom: 24 })
        } else {
          Column() {
            Column() { this.hero() }.width('100%').justifyContent(FlexAlign.Center)
              .constraintSize({ minHeight: Math.max(0, this.pageHeight - this.dockHeight - (this.mandatory ? 32 : 56) - 48) })
            Column() { this.loginActions() }.width('100%').margin({ top: 24 })
              .onAreaChange((_, area) => { this.dockHeight = Number(area.height); })
          }.width('100%').padding({ top: this.mandatory ? 32 : 56, bottom: 24 })
        }
      }.width('100%').height('100%').align(Alignment.Top)
      if (!this.mandatory) {
        Button({ type: ButtonType.Circle, stateEffect: false }) {
          Stack() {
            Image($r('app.media.close')).width(15).height(15).colorFilter(iconTint($r('app.color.ink')))
          }.width(40).height(40).borderRadius(20).backgroundColor($r('app.color.drawer_action'))
        }.width(48).height(48).padding(0).margin({ right: 16, top: 8 }).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('关闭')).onClick(this.onClose)
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
      .onAreaChange((_, area) => {
        this.pageHeight = Number(area.height);
        this.split = Number(area.width) >= 760 && Number(area.width) > this.pageHeight && this.fontScale() < 1.6;
      })
      .linearGradient({ angle: 180, colors: [[$r('app.color.login_top'), 0], [$r('app.color.login_mid'), 0.23], [$r('app.color.home_canvas'), 0.68]] })
  }

  @Builder
  consentDialog() {
    Scroll() {
      Column({ space: 16 }) {
        Text(this.tr('同意协议与隐私保护')).fontSize(17).fontWeight(600).lineHeight('24fp').textAlign(TextAlign.Center)
        this.policyText(true)
        this.dialogActions(this.tr('不同意'), this.tr('同意并登录'), () => { this.step = Step.Method; }, () => {
          if (this.step !== Step.Consent) return;
          this.agreed = true;
          this.proceedWithConsent();
        })
      }.width('100%').padding(24)
        .onAreaChange((_,area) => { this.measurePolicy(Number(area.width) - 48,true); })
    }.width('calc(100% - 48vp)').constraintSize({ maxWidth: 340, maxHeight: '90%' })
      .borderRadius(24).backgroundColor($r('app.color.surface')).border({ width: 0.5, color: $r('app.color.session_modal_border'), radius: 24 })
  }

  @State stackActions: boolean = false;
  @Builder
  dialogActions(cancel: string, confirm: string, onCancel: () => void, onConfirm: () => void) {
    Flex({ direction: this.stackActions ? FlexDirection.Column : FlexDirection.Row, justifyContent: FlexAlign.SpaceBetween }) {
      Button(cancel, { type: ButtonType.Normal, stateEffect: false }).width(this.stackActions ? '100%' : '48%')
        .constraintSize({ minHeight: 48 }).borderRadius(12).fontSize(15.5)
        .backgroundColor($r('app.color.modal_button_surface')).fontColor($r('app.color.ink'))
        .enabled(!this.busy).onClick(onCancel)
      Button(confirm, { type: ButtonType.Normal, stateEffect: false }).width(this.stackActions ? '100%' : '48%')
        .constraintSize({ minHeight: 48 }).borderRadius(12).fontSize(15.5).margin({ top: this.stackActions ? 8 : 0 })
        .backgroundColor($r('app.color.primary_action_surface')).fontColor($r('app.color.primary_action_text'))
        .enabled(!this.busy).onClick(onConfirm)
    }.width('100%').onAreaChange((_, area) => { this.stackActions = Number(area.width) < 244 || this.fontScale() >= 1.4; })
  }

  private dismissChallenge(): void {
    if (this.busy) return;
    this.challenge = undefined;
    this.error = '';
  }
  @Builder
  smsDialog(challenge: UpstreamSms) {
    Scroll() {
      Column({ space: 12 }) {
        Text(this.tr('短信验证')).fontSize(17).fontWeight(600).textAlign(TextAlign.Center)
        Text(this.smsInstructions(challenge)).fontSize(14).textAlign(TextAlign.Center).copyOption(CopyOptions.InApp)
        if (this.challengeError) { Text(this.tr(this.challengeError)).fontColor($r('app.color.login_error')).fontSize(14) }
        Divider().strokeWidth(0.5).color($r('app.color.border'))
        this.dialogActions(this.tr('取消'), this.tr(this.busy ? '正在验证…' : '我已发送'),
          () => this.dismissChallenge(), () => this.verify())
      }.width('100%').padding(16)
    }.width('calc(100% - 48vp)').constraintSize({ maxWidth: 280, maxHeight: '90%' })
      .borderRadius(14).backgroundColor($r('app.color.surface')).border({width:1,color:$r('app.color.session_modal_border'),radius:14})
  }
  private smsInstructions(challenge: UpstreamSms): string {
    const message = this.tr('验证码发送次数已达上限，请使用当前手机号向 %@ 发送短信“%@”，发送后点击“我已发送”继续验证。');
    return this.loginLanguage === 'en'
      ? message.replace('%1$s', () => challenge.number).replace('%2$s', () => challenge.body)
      : message.replace('%@', () => challenge.number).replace('%@', () => challenge.body);
  }

  @Builder
  loginForm() {
    if (this.step === Step.Phone) {
      LoginPhone({ busy: this.busy, phone: $phone, prefix: $prefix, menuOpen: $regionMenuOpen, error: $error, onBack: () => {
        this.error = '';
        this.step = Step.Method;
      }, onSend: () => { this.enterCode(false); } })
    } else if (this.step === Step.Code) {
      LoginCode({ reducedMotion: this.reducedMotion, busy: this.busy, phone: loginNumber(this.phone,this.prefix), code: $code, error: $error, seconds: this.seconds,
        onBack: () => { this.error = ''; this.step = Step.Phone; },
        onVerify: (code: string) => { this.verify(code); },
        onResend: () => { this.enterCode(true); } })
    }
  }

  @Builder
  workspaceRow(team?:WorkspaceTeam) {
    Row({space:12}) {
      if (team) {
        Text(Array.from(team.name)[0]).fontSize(17).fontWeight(600).textAlign(TextAlign.Center)
          .width(40).height(40).borderRadius(12).backgroundColor('#225853D1').fontColor($r('app.color.ink'))
      } else {
        Stack() {
          Image($r('app.media.settings_user')).width(21).height(21).colorFilter(iconTint($r('app.color.coral')))
        }.width(40).height(40).borderRadius(20).backgroundColor('#22EF6540')
      }
      Column({space:3}) {
        Text(team ? team.name : this.tr('个人空间')).fontSize(17).fontWeight(600).fontColor($r('app.color.ink'))
        if (team) {
          Text(this.tr(team.administrator ? '超级管理员' : '成员')).fontSize(13).fontColor($r('app.color.secondary'))
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.secondary')))
    }.width('100%').padding({left:14,right:14,top:12,bottom:12}).accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON).id(team ? 'login.team' : 'login.personal')
      .onClick(() => this.enterWorkspace(team?.id))
  }

  @Builder
  workspacePanel() {
    Column({space:12}) {
      Text(this.tr(this.workspace === WorkspaceStage.Failed ? '暂时无法进入空间' : '选择空间'))
        .fontSize(21).fontWeight(600).fontColor($r('app.color.ink')).padding(4)
      Scroll() {
        Column({space:10}) {
          if (this.workspace === WorkspaceStage.Failed) {
            Button(this.tr('重试')).width('100%').onClick(() => this.discoverWorkspaces())
            Button(this.tr('退出登录')).width('100%').backgroundColor(Color.Transparent)
              .fontColor($r('app.color.login_error')).onClick(() => this.leaveWorkspace())
          } else {
            Column() { this.workspaceRow() }.backgroundColor($r('app.color.surface')).borderRadius(18)
            Text(this.tr('企业空间')).fontSize(13).fontColor($r('app.color.secondary')).padding({left:4})
            Column() {
              ForEach(this.teams,(team:WorkspaceTeam,index:number) => {
                if (index > 0) { Divider().strokeWidth(0.5).margin({left:66}).color($r('app.color.profile_separator')) }
                this.workspaceRow(team)
              },(team:WorkspaceTeam) => team.id)
            }.backgroundColor($r('app.color.surface')).borderRadius(18)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.scrollBar(BarState.Off).constraintSize({maxHeight:Math.max(100,this.pageHeight*0.54-90)})
    }.width('100%').constraintSize({maxWidth:500}).alignItems(HorizontalAlign.Start).padding(16)
      .borderRadius(34).backgroundBlurStyle(BlurStyle.Thick).backgroundColor('#22566077')
      .border({radius:34,width:0.5,color:$r('app.color.session_modal_border')}).id('login.identitySheet')
  }

  build() {
    if (this.workspace !== WorkspaceStage.Idle) {
      Stack() {
        Column() {
          Scroll() { this.hero() }.layoutWeight(1).scrollBar(BarState.Off)
          if (this.workspace === WorkspaceStage.Loading) { Blank().height('44%') }
          else { this.workspacePanel() }
        }.width('100%').height('100%').padding({left:16,right:16,bottom:12})
          .enabled(this.workspace === WorkspaceStage.Choosing || this.workspace === WorkspaceStage.Failed)
          .accessibilityLevel(this.workspace === WorkspaceStage.Choosing || this.workspace === WorkspaceStage.Failed ? 'auto' : 'no-hide-descendants')
        if (this.workspace === WorkspaceStage.Loading || this.workspace === WorkspaceStage.Entering) {
          AccountProgress({label:this.tr(this.workspace === WorkspaceStage.Loading ? '正在加载空间' : '正在进入空间')})
        }
      }.width('100%').height('100%').onAreaChange((_,area) => { this.pageHeight = Number(area.height); })
        .linearGradient({angle:180,colors:[[$r('app.color.login_top'),0],[$r('app.color.login_mid'),0.23],[$r('app.color.home_canvas'),0.68]]})
    } else if (this.step === Step.Phone || this.step === Step.Code) {
      Stack() {
        Column() { this.loginForm() }.width('100%').height('100%').enabled(!this.challenge)
          .accessibilityLevel(this.challenge ? 'no-hide-descendants' : 'auto')
        if (this.challenge) {
          Column().width('100%').height('100%').backgroundColor($r('app.color.modal_scrim'))
            .onClick(() => this.dismissChallenge())
          this.smsDialog(this.challenge)
        } else if (this.sendingCode) {
          Column().width('100%').height('100%').backgroundColor($r('app.color.profile_sheet_scrim'))
            .hitTestBehavior(HitTestMode.Block).accessibilityLevel('no')
        }
      }.width('100%').height('100%')
    } else {
      Stack() {
        Column() { this.methodPage() }.enabled(this.step !== Step.Consent && !this.employeeConfirmation && !this.employeeFailed && !this.error)
          .accessibilityLevel(this.step === Step.Consent || this.employeeConfirmation || this.employeeFailed || this.error ? 'no-hide-descendants' : 'auto')
        if (this.employeeConfirmation) {
          Column().width('100%').height('100%').backgroundColor($r('app.color.modal_scrim')).onClick(() => {})
          Column({space:16}) {
            Text(this.tr('网易员工登录')).fontSize(18).fontWeight(600)
            Text(this.tr('使用员工账号 %@ 登录 LobsterAI？').replace('%@',this.employeeConfirmation)).textAlign(TextAlign.Center)
            if (this.error) { Text(this.tr(this.error)).fontColor($r('app.color.login_error')) }
            this.dialogActions(this.tr('取消'), this.tr('登录'),
              () => accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext),
              () => this.confirmEmployee())
          }.width('90%').constraintSize({maxWidth:360}).padding(20).borderRadius(18).backgroundColor($r('app.color.surface')).border({width:1,color:$r('app.color.session_modal_border'),radius:18})
        } else if (this.employeeFailed || this.error) {
          Column().width('100%').height('100%').backgroundColor($r('app.color.modal_scrim')).onClick(() => this.dismissEmployeeError())
          Column({ space: 16 }) {
            Text(this.tr('网易员工登录')).fontSize(18).fontWeight(600)
            Text(this.tr(this.error || '员工登录未完成，请重试。')).textAlign(TextAlign.Center)
            Button(this.tr('知道了'),{stateEffect:false}).width('100%').constraintSize({ minHeight: 48 })
              .backgroundColor($r('app.color.primary_action_surface')).fontColor($r('app.color.primary_action_text'))
              .onClick(() => this.dismissEmployeeError())
          }.width('90%').constraintSize({ maxWidth: 360 }).padding(20).borderRadius(18).backgroundColor($r('app.color.surface')).border({width:1,color:$r('app.color.session_modal_border'),radius:18})
        } else if (this.step === Step.Consent) {
          Column().width('100%').height('100%').backgroundColor($r('app.color.modal_scrim'))
            .onClick(() => { this.step = Step.Method; })
          this.consentDialog()
        }
      }.width('100%').height('100%')
    }
  }
}

@Entry
@Component
struct LoginMethod {
  @StorageProp('logoutPending') logoutPending:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private mandatory: boolean = AppStorage.get<boolean>('mandatoryLogin') === true;
  private async completeLogin():Promise<void> {
    const params = router.getParams() as LoginReturn;
    const connection = accountService.syncConnections?.().catch(() => console.warn('Business session unavailable'));
    if (!params?.returnPage && !this.mandatory && !AppStorage.get<boolean>('mandatoryLogin')) { router.back(); return; }
    const owner = await accountService.currentAccountId?.();
    if (!owner && accountService.currentAccountId) return;
    if (params?.returnPage) router.clear();
    await router.replaceUrl({url:'pages/Index'});
    AppStorage.setOrCreate('mandatoryLogin',false);
    if (!params?.returnPage || params.expiredOwner !== owner ||
        params.expiredOrigin !== serviceOrigin(AppStorage.get<boolean>('testEnvironment') === true)) return;
    await connection;
    const account = await accountService.currentAccount?.();
    if (await accountService.currentAccountId?.() !== owner || router.getState().name !== 'Index') return;
    const usage = params.returnPage !== 'Billing';
    await router.pushUrl({url:'pages/Profile',params:{account,showUsage:usage}});
    if (params.returnPage === 'Billing' || params.returnPage === 'TokenActivity') {
      await router.pushUrl({url:'pages/'+params.returnPage,params:{account}});
    }
  }
  @State @Watch('updateLoginStatusBar') methodsOpen: boolean = false;
  @State regionMenuOpen: boolean = false;
  @State @Watch('updateLoginStatusBar') error: string = '';
  @State @Watch('stepChanged') step: Step = Step.Method;
  @State busy: boolean = false;
  @State @Watch('updateLoginStatusBar') sendingCode: boolean = false;
  @State @Watch('updateLoginStatusBar') challenge: UpstreamSms | undefined = undefined;
  @State visiblePage: boolean = true;
  @StorageProp('employeeConfirmation') @Watch('updateLoginStatusBar') employeeConfirmation: string = '';
  @StorageProp('employeeFailed') @Watch('updateLoginStatusBar') employeeFailed: boolean = false;
  @StorageProp('avatarDarkMode') @Watch('updateLoginStatusBar') darkMode: boolean = false;
  private bars:SystemBarLayer = new SystemBarLayer();
  private overlayBars:SystemBarLayer = new SystemBarLayer();
  private stepChanged():void {
    if (this.visiblePage && this.step !== Step.Consent) {
      analytics.page(this.step === Step.Code ? 'login_code' : this.step === Step.Phone ? 'login_phone' : 'login_method');
    }
    this.updateLoginStatusBar();
  }
  private updateLoginStatusBar():void {
    if (!this.visiblePage) return;
    const host = this.getUIContext().getHostContext() as common.UIAbilityContext;
    if (!host) return;
    const welcome = this.step === Step.Method || this.step === Step.Consent;
    this.bars.page(host,welcome ? $r('app.color.login_top') : $r('app.color.login_mid'),$r('app.color.home_canvas'));
    if (this.methodsOpen) {
      this.overlayBars.sheet(host,$r('app.color.surface'));
    } else if (this.step === Step.Consent || this.challenge || (welcome && (this.employeeConfirmation || this.employeeFailed || this.error))) {
      this.overlayBars.dialog(host);
    } else if (this.sendingCode) {
      this.overlayBars.dialog(host,$r('app.color.profile_sheet_scrim'));
    } else {
      this.overlayBars.hide();
    }
  }
  onPageShow():void { this.visiblePage = true; this.stepChanged(); }
  onPageHide():void {
    this.visiblePage = false;
    this.overlayBars.hide();
    // Backgrounding hides the route but can leave its native SMS help dialog mounted.
    // Preserve the code page beneath that dialog until the route is removed.
    if (this.step !== Step.Code) this.bars.hide();
  }
  aboutToDisappear():void {
    this.visiblePage = false;
    this.overlayBars.hide();
    this.bars.hide();
  }

  onBackPress(): boolean {
    if (this.busy || this.logoutPending) { return true; }
    if (this.regionMenuOpen) { this.regionMenuOpen = false; return true; }
    if (this.methodsOpen) { this.methodsOpen = false; return true; }
    if (this.employeeConfirmation || this.employeeFailed || (this.step === Step.Method && this.error)) {
      this.error = '';
      accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext);
      return true;
    }
    if (this.challenge) { this.challenge = undefined; this.error = ''; return true; }
    if (this.step === Step.Method) {
      accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext);
      return false;
    }
    this.error = '';
    this.step = this.step === Step.Code ? Step.Phone : Step.Method;
    return true;
  }

  build() {
    Stack() {
      LoginFlow({ methodsOpen: $methodsOpen, regionMenuOpen: $regionMenuOpen, error: $error, busy: $busy, sendingCode: $sendingCode, challenge: $challenge, step: $step, visiblePage: this.visiblePage, mandatory:this.mandatory, onSuccess:() => this.completeLogin().catch(() => console.warn('Login navigation interrupted')), onClose: () => { accountService.browser?.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext); router.back(); } })
        .enabled(!this.logoutPending)
        .accessibilityLevel(this.logoutPending ? 'no-hide-descendants' : 'auto')
    }.width('100%').height('100%')
  }
}

@Preview
@Component
struct LoginFlowPreview {
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  @State methodsOpen: boolean = false;
  @State regionMenuOpen: boolean = false;
  @State error: string = '';
  @State step: Step = Step.Method;
  @State busy: boolean = false;
  @State sendingCode: boolean = false;
  @State challenge: UpstreamSms | undefined = undefined;
  @State showing: boolean = true;

  build() {
    Column() {
      Text(interfaceText('交互预览 · 不发送短信', this.language)).fontSize(12).fontColor($r('sys.color.font_secondary'))
      if (this.showing) {
        Column() {
          LoginFlow({ methodsOpen: $methodsOpen, regionMenuOpen: $regionMenuOpen, error: $error, busy: $busy, sendingCode: $sendingCode, challenge: $challenge, step: $step, previewFlow: true, onClose: () => {
            this.step = Step.Method;
            this.showing = false;
          } })
        }.layoutWeight(1)
      } else {
        Button(interfaceText('重新预览登录流程', this.language),{stateEffect:false}).onClick(() => { this.showing = true; })
      }
    }.width('100%').height('100%')
  }
}
