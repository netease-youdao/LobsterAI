import json from '@ohos.util.json';
import { AccountProgress } from '../components/AccountProgress';
import { navigationPadding } from '../components/GlassSurface';
import { playTapFeedback } from '../components/CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { ProfileRetryAction } from '../components/ProfileRetryAction';
import { openUpdatePage } from '../model/AppUpdate';
import { accountService } from '../auth/provider';
import { localPreview } from '../auth/LocalPreview';
import { CompactConfirmationDialog } from '../components/CompactConfirmationDialog';
import { ProfileSwitch } from '../components/ProfileSwitch';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { iconTint } from '../components/IconTint';
import { TestModeGesture } from '../model/ServiceEnvironment';
import { switchEnvironment } from '../model/ServiceEnvironmentStore';
import { systemDateTime } from '@kit.BasicServicesKit';
import { teamCredits, teamQuotaFraction, workspaceProfilePath, workspaceTeamId } from '../model/Workspace';
import { TeamProfile, AccountSummary, AccountPlan, profileName, summaryBalance, planLabel, freePlan, employeeDiscountLabel } from '../model/ProfileSummary';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { InputConnection } from '../model/RemoteInputFile';
import { interfaceText } from '../model/InterfaceText';
import { languageOptions,languageOptionTitle } from '../model/AppLanguage';
import { selectLanguage } from '../model/AppLanguageStore';
import { wechatCheckoutAvailable } from '../auth/WechatChannel';
import { ProfileRenewal } from '../components/ProfileRenewal';
import { TrialEntry } from '../components/TrialEntry';
import { TrialOffer } from '../model/MobileOffers';
import { fetchTrial, elapsed, openTrial } from '../model/TrialRequest';
import { ProfileUsage } from '../components/ProfileUsage';
import { ProfileHelp } from '../components/ProfileHelp';
import { ProfileCacheRow } from '../components/ProfileCacheRow';
import { ProfilePrivacy } from '../components/ProfilePrivacy';
import { readFont, saveFont, FontPreference } from '../model/AppFont';
import { common, bundleManager } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { url } from '@kit.ArkTS';
import { SystemBarLayer, chooseTheme, restoreTheme, themeLabels } from '../model/AppTheme';

const REPOSITORY_URL = 'https://github.com/netease-youdao/LobsterAI';
const LICENSE_URL = REPOSITORY_URL + '/blob/main/LICENSE';
const FORK_URL = REPOSITORY_URL + '/fork';
const MANUAL_CLOSURE_URL:string = 'https://shared.ydstatic.com/dict/market/cancel_dict_account/index.html';
interface ProfileParams { account?: string; showAbout?:boolean; showUsage?:boolean; focusRecords?:boolean; policyFile?: string; feedbackPolicy?: boolean }
interface PolicyDocument { title:string; file:string; url?:string }
const policies: PolicyDocument[] = [
  {title:'服务协议',file:'service_agreement.html'},
  {title:'个人信息处理规则',file:'personal_information_processing.html'},
  {title:'个人信息收集清单',file:'personal_information.html'},
  {title:'第三方信息共享清单',file:'lobsterai-sdk.html'}
];
const themeIcons: Resource[] = [$r('app.media.profile_appearance'),$r('app.media.profile_sun'),$r('app.media.profile_moon')];

@Entry
@Component
struct Profile {
  @State private pageVisible:boolean = false;
  private dialogOpen:boolean = false;
  private refreshProfileBars():void {
    if (this.pageVisible && !this.dialogOpen) this.bars.page(this.ctx(),$r('app.color.profile_canvas'),$r('app.color.profile_canvas'));
  }
  private bars:SystemBarLayer = new SystemBarLayer();
  @StorageProp('appFontScale') fontScale:number = 1;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @StorageProp('testEnvironment') testMode:boolean = false;
  @State testUnlocked:boolean = false;
  @State savingEnvironment:boolean = false;
  private unlockGesture:TestModeGesture = new TestModeGesture();
  private resetGesture():void { this.unlockGesture.reset(); this.testUnlocked = false; }
  @State trial?:TrialOffer = undefined;
  private trialTimer:number = -1;
  private trialRevision:number = 0;
  private async refreshTrial():Promise<void> {
    clearTimeout(this.trialTimer);
    const revision = ++this.trialRevision;
    const offer = await fetchTrial(AppStorage.get<InputConnection>('businessConnection'));
    if (revision !== this.trialRevision || !this.pageVisible) return;
    this.trial = offer?.menu && offer.expires > elapsed() ? offer : undefined;
    if (!wechatCheckoutAvailable || !this.connection || workspaceTeamId(this.connection.owner)) return;
    const delay = this.trial ? Math.min(300000,this.trial.expires-elapsed()) : 300000;
    this.trialTimer = setTimeout(() => {
      if (this.trial && this.trial.expires <= elapsed()) this.trial = undefined;
      this.refreshTrial();
    },Math.max(1,delay));
  }
  private startTrial():void {
    if (!this.trial || this.trial.expires <= elapsed()) { this.refreshTrial(); return; }
    this.returningFromPlans = true;
    openTrial(this.trial);
  }
  private returningFromPlans:boolean = false;
  private openPlans():void {
    this.returningFromPlans = true;
    router.pushUrl({url:'pages/PurchasePlans',params:{planId:this.plan?.planId || ''}}).catch(() => { this.returningFromPlans = false; });
  }
  onPageShow():void {
    const resumed = !this.pageVisible;
    if (resumed) this.rememberSection();
    this.pageVisible = true;
    this.refreshTrial();
    this.refreshProfileBars();
    if (this.returningFromPlans) {
      this.returningFromPlans = false;
      this.generation++;
      this.loadingSummary = false;
      this.loadSummary();
    } else if (this.page === '我的' || (this.page === '积分与用量' && !this.plan)) {
      this.loadSummary(resumed && this.page === '我的');
    }
  }
  onPageHide():void {
    clearTimeout(this.trialTimer);
    this.trialRevision++;
    this.trial = undefined;
    this.resetGesture(); this.pageVisible = false;
    if (!this.dialogOpen) this.bars.hide();
  }
  private async changeEnvironment(test:boolean):Promise<void> {
    if (this.savingEnvironment || this.testMode === test) return;
    this.savingEnvironment = true;
    try { await switchEnvironment(this.ctx(),test); }
    catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('保存服务环境失败')}); }
    finally { this.savingEnvironment = false; }
  }
  @State compactMenu:boolean = false;
  private rememberSection():void {
    AppStorage.setOrCreate('profileSection',this.page);
    const page = this.policy ? 'legal_document' : this.page === '积分与用量' ? 'usage' :
      this.page === '语言' ? 'language' : this.page === '字体大小' ? 'fontSize' : this.page === '隐私与权限' ? 'privacy' :
      this.page === '帮助与反馈' ? 'help' : this.page === '关于LobsterAI' ? 'about' : 'profile';
    analytics.page(page);
    if (this.pageVisible && this.page === '我的') this.loadSummary(true);
  }
  @State @Watch('rememberSection') page: string = '我的';
  @State account: string = '';
  @State nickname:string = '';
  @State balance:string = '—';
  @State team?:TeamProfile = undefined;
  @State plan?:AccountPlan = undefined;
  @State loadingSummary:boolean = false;
  @State summaryFailed:boolean = false;
  @StorageProp('businessConnection') @Watch('accountChanged') connection?:InputConnection = undefined;
  private generation:number = 0;
  private balanceRevision:number = 0;
  private summaryRefreshRequested:boolean = false;
  private accountChanged():void {
    if (this.signingOut) return;
    this.team = undefined;
    this.generation++;
    this.summaryRefreshRequested = false;
    this.trial = undefined;
    if (this.pageVisible) this.refreshTrial();
    this.nickname = ''; this.account = this.connection ? '—' : '未登录'; this.balance = '—'; this.plan = undefined;
    this.loadingSummary = false; this.summaryFailed = false;
    if (this.pageVisible) this.loadSummary();
  }
  private async loadSummary(refresh:boolean = false):Promise<void> {
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (!conn || this.policy) return;
    // Multiple returns from subpages during a slow read need just one fresh summary.
    if (this.loadingSummary) {
      if (refresh) this.summaryRefreshRequested = true;
      return;
    }
    this.summaryRefreshRequested = false;
    const epoch = ++this.generation, revision = this.balanceRevision;
    const current = ():boolean => epoch === this.generation && conn === AppStorage.get<InputConnection>('businessConnection');
    this.loadingSummary = true; this.summaryFailed = false;
    try {
      const native = await accountService.accountDisplay?.(conn.owner,conn.origin).catch(() => undefined);
      if (!current() || accountService.accountDisplay && !native) return;
      if (native?.name) this.account = native.name;
      const request = historyRequest(conn);
      const teamId = workspaceTeamId(conn.owner);
      const summary = json.parse(await request(workspaceProfilePath(teamId)),undefined,
        {bigIntMode:json.BigIntMode.PARSE_AS_BIGINT}) as AccountSummary;
      if (!current()) return;
      if (teamId) {
        const team = summary.enterpriseContext;
        if (!team || String(team.enterpriseId) !== teamId || !team.memberQuota || !team.permissions)
          throw new Error('Invalid team profile');
        this.balance = teamCredits(team.memberQuota.remaining)+' / '+teamCredits(team.memberQuota.limit);
        this.team = team;
        return;
      }
      const value = summaryBalance(summary.totalCreditsRemaining);
      const nickname = summary.nickname || '';
      const display = await accountService.accountDisplay?.(conn.owner,conn.origin,nickname).catch(() => undefined);
      if (!current() || accountService.accountDisplay && !display) return;
      this.nickname = display ? display.name : profileName(nickname);
      if (display?.name) this.account = display.name;
      if (revision === this.balanceRevision) this.balance = value;
      try {
        const plan = JSON.parse(await request('/api/subscription')) as AccountPlan;
        if (current()) this.plan = plan;
      } catch (_) { if (current()) this.plan = undefined; }
    } catch (_) { if (current() && revision === this.balanceRevision) this.summaryFailed = true; }
    finally {
      if (current()) {
        this.loadingSummary = false;
        if (this.summaryRefreshRequested && this.pageVisible && this.page === '我的') this.loadSummary();
      }
    }
  }
  aboutToDisappear():void { this.generation++; this.bars.hide(); }
  @State version: string = '';
  @StorageProp('availableAppVersion') availableVersion:string = '';
  @State signingOut:boolean = false;
  private logoutDialog?:CustomDialogController;
  private confirmLogout():void {
    if (this.signingOut) return;
    const dialogBars = new SystemBarLayer();
    this.logoutDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:CompactConfirmationDialog({bars:dialogBars,
      title:this.tr('退出登录'),message:this.tr('退出后需要重新登录才能同步任务和设备。'),
      cancelLabel:this.tr('取消'),confirmLabel:this.tr('退出登录'),cancelId:'logout-cancel',confirmId:'logout-confirm',
      destructive:true,confirmAction:() => this.logout()
    }),onWillAppear:() => { this.dialogOpen = true; },onDidDisappear:() => { this.dialogOpen = false; },customStyle:true,maskColor:$r('app.color.modal_scrim'),autoCancel:true,alignment:DialogAlignment.Center});
    this.logoutDialog.open();
  }
  private async logout():Promise<void> {
    if (this.signingOut || !accountService.signOut) return;
    this.signingOut = true;
    const operation = analytics.begin('auth_action',{operation:'logout'});
    AppStorage.setOrCreate('logoutPending',true);
    try {
      await accountService.signOut();
      operation.success();
      AppStorage.setOrCreate('mandatoryLogin',true);
      await router.replaceUrl({url:'pages/LoginMethod'});
      router.clear();
    } catch (e) {
      operation.failure(e as Error);
      this.getUIContext().getPromptAction().showToast({message:this.tr('退出失败，请重试')});
    } finally {
      AppStorage.setOrCreate('logoutPending',false);
      this.signingOut = false;
    }
  }
  private openVersion():void {
    openUpdatePage(this.ctx(),() => {
      this.getUIContext().getPromptAction().showToast({message:this.tr('暂时无法打开应用市场')});
    });
  }
  @State font: FontPreference = {follow:true,step:1};
  @StorageProp('languagePreference') preference:string = 'system';
  @State themeMenuOpen:boolean = false;
  @State theme: number = 0;
  @State @Watch('refreshProfileBars') policy: string = '';
  @State progress: number = 0;
  private controller: webview.WebviewController = new webview.WebviewController();
  private ctx(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }

  aboutToAppear(): void {
    const params = router.getParams() as ProfileParams;
    this.account = params?.account || '未登录';
    if (params?.showUsage) this.page = '积分与用量';
    if (params?.showAbout) this.page = '关于LobsterAI';
    const additionalPolicies:PolicyDocument[] = [{title:'注销须知',file:'cancel_account.html'},
      {title:'人工注销方式',file:'closure-manual',url:MANUAL_CLOSURE_URL},
      {title:'订阅服务条款',file:'service_terms.html'},{title:'会员自动续费规则',file:'auto_penewal.html'}];
    const document = params?.feedbackPolicy ? policies[1] : policies.concat(additionalPolicies).find(item => item.file === params?.policyFile);
    if (document) this.openPolicy(document);
    this.version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
    this.font = readFont(this.ctx());
    this.theme = restoreTheme(this.ctx());
  }
  private updateFont(follow: boolean, step: number): void {
    if (follow === this.font.follow && step === this.font.step) { return; }
    playTapFeedback();
    analytics.setting('font',this.font.follow ? 'system' : this.font.step.toString(),follow ? 'system' : step.toString());
    this.font = {follow:follow,step:step};
    saveFont(this.ctx(),this.font).catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('字号设置保存失败')}));
  }
  private back(): void {
    this.resetGesture();
    const params = router.getParams() as ProfileParams;
    if (params?.feedbackPolicy || params?.policyFile || params?.showUsage && this.page === '积分与用量') { router.back(); return; }
    if (this.policy) { this.policy = ''; this.page = '关于LobsterAI'; }
    else if (this.page !== '我的') { this.page = '我的'; }
    else { router.back(); }
  }
  onBackPress(): boolean { if (!this.signingOut) this.back(); return true; }

  private openPolicy(item:PolicyDocument):void {
    this.resetGesture();
    this.progress = 0;
    this.policy = item.url || 'https://c.youdao.com/dict/hardware/law/' + item.file;
    this.page = item.title;
  }
  private allowed(raw: string): boolean {
    try {
      const value = raw.trim();
      const authority = /^https:\/\/([^/?#]+)/i.exec(value);
      if (!authority || authority[1].includes('@') || /[\\\s]/.test(value)) return false;
      const target = new url.URL(value);
      return target.protocol === 'https:' && !!target.hostname && !target.username && !target.password;
    } catch (_) { return false; }
  }
  @Builder
  icon(image: Resource, size: number) {
    Image(image).width(size).height(size).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.ink')))
  }
  @Builder
  languagePage() {
    Scroll() {
      Column() {
        Column() {
          ForEach(languageOptions,(option:string,index:number) => {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Row() {
                Text(languageOptionTitle(option,this.language)).fontSize(15).lineHeight('24fp')
                  .fontColor($r('app.color.ink')).layoutWeight(1)
                if (this.preference === option) { this.icon($r('app.media.device_check'),16) }
              }.width('100%').constraintSize({minHeight:54}).padding({left:18,right:18,top:8,bottom:8})
            }.width('100%').padding(0).borderRadius(0).backgroundColor(Color.Transparent)
              .id('profile-language-'+option).accessibilityRole(AccessibilityRoleType.RADIO)
              .accessibilityText(languageOptionTitle(option,this.language)).accessibilityChecked(this.preference === option)
              .accessibilitySelected(this.preference === option)
              .accessibilityDescription(this.preference === option ? this.tr('已选择') : '')
              .onClick(() => {
                if (this.preference === option) return;
                playTapFeedback();
                analytics.setting('language',this.preference,option);
                selectLanguage(this.ctx(),option).catch(() => {
                  this.getUIContext().getPromptAction().showToast({message:this.tr('语言设置保存失败')});
                });
              })
            if (index < languageOptions.length-1) { Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18}) }
          },(option:string) => option)
        }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
      }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:28})
    }.width('100%').layoutWeight(1).align(Alignment.Top)
  }
  @Builder
  themeMenu() {
    Column({space:2}) {
      ForEach(themeLabels,(label:string,index:number) => {
        Row() {
          Stack() {
            if (this.theme === index) { this.icon($r('app.media.device_check'),14) }
          }.width(20).height(20).margin({right:8})
          Stack() { this.icon(themeIcons[index],index === 1 ? 18 : 17) }.width(24).height(24).margin({right:12})
          Text(this.tr(label)).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink'))
        }.width('100%').constraintSize({minHeight:46}).padding({left:12,right:12}).borderRadius(14)
          .id('theme-' + index).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.RADIO)
          .accessibilityText(this.tr(label)).accessibilityChecked(index === this.theme).accessibilitySelected(index === this.theme)
          .onClick(() => {
            this.themeMenuOpen = false;
            if (index === this.theme) return;
            playTapFeedback();
            const names = ['system','light','dark'];
            analytics.setting('theme',names[this.theme],names[index]);
            this.theme = index;
            chooseTheme(this.ctx(),index).catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('主题设置保存失败')}));
          })
      },(label:string) => label)
    }.id('profile-theme-options').width(216).padding({left:6,right:6,top:8,bottom:8})
      .borderRadius(26).border({width:0.75,color:$r('app.color.action_menu_border'),radius:26})
  }
  @Builder
  row(title: string, image: Resource, trailing: Resource, versionRow:boolean = false) {
    Row({space:14}) {
      Stack() {
        Image(image).width(title === '字体大小' ? 23 : 19).height(title === '字体大小' ? 23 : 19).colorFilter(iconTint($r('app.color.ink'))).opacity(0.86)
      }.width(20).height(20)
      Text(this.tr(title)).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink')).maxLines(1)
        .textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
      if (title === '语言' || title === '字体大小' || title === '主题') {
        Text(title === '语言' ? languageOptionTitle(this.preference,this.language) : title === '字体大小' ? (this.font.follow ? this.tr('跟随系统') : this.font.step === 1 ? this.tr('标准') : (this.font.step + 1) + ' / 5') :
          this.tr(themeLabels[this.theme]))
          .constraintSize({maxWidth:140}).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          .fontSize(14.5).lineHeight('20fp').fontColor($r('app.color.secondary'))
      }
      if (versionRow && this.availableVersion) {
        Circle().width(7).height(7).foregroundColor($r('app.color.coral')).id('profile-update-dot').accessibilityLevel('no')
      }
      Image(trailing).width(title === '主题' ? 11 : 12).height(title === '主题' ? 11 : 12)
        .scale({x:title === '主题' ? 1.05 : 1,y:title === '主题' ? 1.05 : 1}).colorFilter(iconTint($r('app.color.profile_menu_arrow')))
    }.width('100%').constraintSize({minHeight:this.compactMenu ? 48 : 54}).padding({left:18,right:18,top:12,bottom:12})
  }
  private openTeam(manage:boolean):void {
    const conn = this.connection;
    const id = workspaceTeamId(conn?.owner);
    if (!id || !conn || !this.team || String(this.team.enterpriseId) !== id || !accountService.portalBase) return;
    if (manage && (this.team.role !== 'super_admin' || !this.team.permissions.manageEnterprise)) return;
    const uri = accountService.portalBase(conn.origin) + '#/enterprise/' +
      (manage ? 'console/'+id+'/overview' : 'profile/'+id);
    this.ctx().startAbility({action:'ohos.want.action.viewData',entities:['entity.system.browsable'],uri})
      .catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('无法打开链接')}));
  }

  @Builder
  teamCard() {
    Column() {
      Column({space:this.compactMenu ? 10 : 12}) {
        Text(this.account).fontSize(17).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        if (this.team) {
          Row({space:8}) {
            Text(this.tr('所属团队')).fontSize(15).fontColor($r('app.color.secondary'))
            Text(this.team.enterpriseName?.trim() || this.team.enterpriseCode || String(this.team.enterpriseId))
              .fontSize(15).fontColor($r('app.color.ink')).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
            Text(this.tr(this.team.role === 'super_admin' ? '超级管理员' : '成员'))
              .fontSize(12).lineHeight('15fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.appearance_switch'))
              .padding({left:7,right:7,top:4,bottom:4}).backgroundColor($r('app.color.plan_badge_fill')).borderRadius(6)
          }.width('100%')
        } else if (this.summaryFailed) {
          ProfileRetryAction({controlId:'profile-team-retry',label:this.tr('重试'),appearance:'balance',
            action:() => this.loadSummary()})
        } else { ActivityIndicator() }
      }.padding({left:18,right:18,top:this.compactMenu ? 14 : 18,bottom:this.compactMenu ? 14 : 18})
        .width('100%').alignItems(HorizontalAlign.Start)
      if (this.team) {
        Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18})
        Column({space:this.compactMenu ? 10 : 12}) {
          Row({space:8}) {
            Text(this.tr('我的额度')).fontSize(15).lineHeight('20fp').fontColor($r('app.color.ink'))
            Text(this.balance+' '+this.tr('积分')).fontSize(15).lineHeight('20fp').fontColor($r('app.color.ink'))
              .fontWeight(FontWeight.Medium).textAlign(TextAlign.End).layoutWeight(1)
          }.width('100%')
          Progress({value:teamQuotaFraction(this.team.memberQuota.remaining,this.team.memberQuota.limit)*100,
            total:100,type:ProgressType.Linear})
            .style({strokeWidth:4}).width('100%').height(4).color($r('app.color.appearance_switch'))
            .backgroundColor($r('app.color.profile_separator')).accessibilityLevel('no')
        }.padding({left:18,right:18,top:this.compactMenu ? 14 : 18,bottom:this.compactMenu ? 14 : 18}).width('100%')
      }
    }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(18)
      .border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
    if (this.team) {
      Column() {
        if (this.team.role === 'super_admin' && this.team.permissions.manageEnterprise) {
          Column() {
            this.row('团队管理后台',$r('app.media.profile_team_console'),$r('app.media.profile_disclosure'))
          }.id('profile-team-console').onClick(() => this.openTeam(true))
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
        }
        Column() {
          this.row('用量概览',$r('app.media.profile_team_usage'),$r('app.media.profile_disclosure'))
        }.id('profile-team-usage').onClick(() => this.openTeam(false))
      }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(18)
        .border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
    }
  }

  @Builder
  overview() {
    Scroll() {
      Column({space:16}) {
        if (workspaceTeamId(this.connection?.owner) || this.signingOut && this.team) {
          this.teamCard()
        } else {
          Column() {
            if (this.trial) { TrialEntry({english:this.language === 'en',onOpen:() => this.startTrial()}) }
            Row({space:12}) {
              Column({space:5}) {
                Row({space:8}) {
                  Text(this.nickname || profileName(this.tr(this.account))).fontColor($r('app.color.ink')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
                    .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
                  Text(planLabel(this.plan,this.language)).fontSize(11.5).fontWeight(FontWeight.Medium).maxLines(1)
                     .lineHeight('17fp').padding({left:7,right:7,top:3,bottom:3}).borderRadius(16)
                    .fontColor(freePlan(this.plan) ? $r('app.color.secondary') : $r('app.color.plan_badge_ink'))
                    .backgroundColor(freePlan(this.plan) ? $r('app.color.profile_canvas') : $r('app.color.plan_badge_fill'))
                }
                if (freePlan(this.plan) && !this.trial) {
                  Text(this.tr('升级解锁更多积分与权益')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              if (this.account && this.account !== '未登录') {
                Button({type:ButtonType.Normal,stateEffect:false}) {
                  Text(employeeDiscountLabel(this.plan,this.language) || this.tr(freePlan(this.plan) ? '升级' : '查看套餐'))
                    .maxLines(1).fontSize(14).lineHeight('20fp')
                    .fontWeight(FontWeight.Medium).padding({left:14,right:14,top:8,bottom:8}).borderRadius(50)
                    .backgroundColor(freePlan(this.plan) ? $r('app.color.ink') : $r('app.color.account_surface'))
                    .fontColor(freePlan(this.plan) ? $r('app.color.surface') : $r('app.color.ink'))
                }.id('profile-purchase').constraintSize({minHeight:44}).padding(0)
                  .backgroundColor(Color.Transparent).onClick(() => { playTapFeedback('primary'); this.openPlans(); })
              }
            }.width('100%').padding({left:18,right:18,top:12,bottom:12})
            Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18})
            Row({space:14}) {
              Stack() { Image($r('app.media.profile_sparkles')).width(19).height(19).colorFilter(iconTint($r('app.color.ink'))).opacity(.86) }.width(20).height(20)
              Text(this.tr('可用积分')).layoutWeight(1).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink'))
              if (this.loadingSummary) { ActivityIndicator() }
              else if (this.summaryFailed) {
                ProfileRetryAction({controlId:'profile-retry',label:this.tr('重试'),appearance:'balance',
                  action:() => this.loadSummary()})
              } else {
                Text(this.balance).id('profile-balance').fontSize(14).lineHeight('20fp').maxLines(1).flexShrink(1)
                  .textOverflow({overflow:TextOverflow.Ellipsis}).fontColor($r('app.color.secondary'))
              }
              Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.profile_tertiary')))
            }.constraintSize({minHeight:54}).padding({left:18,right:18,top:12,bottom:12}).id('profile-usage').onClick(() => { playTapFeedback('primary'); this.page = '积分与用量'; })
          }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
        }
        Column() {
          Column() {
            this.row('语言',$r('app.media.profile_language_globe'),$r('app.media.profile_disclosure'))
          }.id('profile-language').onClick(() => { this.page = '语言'; })
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          Column() {
            this.row('主题',$r('app.media.profile_moon'),$r('app.media.profile_chevrons'))
          }.id('profile-theme').onClick(() => { playTapFeedback(); this.themeMenuOpen = true; })
            .bindPopup(this.themeMenuOpen,{builder:this.themeMenu,placement:Placement.BottomRight,
              targetSpace:8,offset:{x:-4,y:0},enableArrow:false,mask:true,autoCancel:true,radius:26,
              popupColor:$r('app.color.action_menu_fill'),backgroundBlurStyle:BlurStyle.Thin,
              onStateChange:event => { this.themeMenuOpen = event.isVisible; }})
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          Column() {
            this.row('字体大小',this.language === 'en' ? $r('app.media.profile_font_latin') : $r('app.media.profile_font_zh'),$r('app.media.profile_disclosure'))
          }.id('profile-font').onClick(() => { this.page = '字体大小'; })
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          ProfileCacheRow({compact:this.compactMenu,onDialogVisible:(visible:boolean) => { this.dialogOpen = visible; }})
        }.backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
        Column() {
          if (!workspaceTeamId(this.connection?.owner) && !this.team) {
            if (wechatCheckoutAvailable && this.connection && this.pageVisible) {
              ProfileRenewal()
            }
            Column() {
              this.row('账单与发票',$r('app.media.profile_bill_document'),$r('app.media.profile_disclosure'))
            }.id('profile-billing').onClick(() => router.pushUrl({url:'pages/Billing'}))
            Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          }
          Column() {
            this.row('隐私与权限',$r('app.media.profile_privacy_lock'),$r('app.media.profile_disclosure'))
          }.id('profile-privacy').onClick(() => { this.page = '隐私与权限'; })
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          Column() {
            this.row('帮助与反馈',$r('app.media.profile_help_circle'),$r('app.media.profile_disclosure'))
          }.id('profile-help').onClick(() => { this.page = '帮助与反馈'; })
        }.backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
        Column() {
          Column() {
            this.row('关于LobsterAI',$r('app.media.profile_about_circle'),$r('app.media.profile_disclosure'))
          }.id('profile-about').onClick(() => { this.page = '关于LobsterAI'; })
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
          Column() { this.row(this.tr('当前版本')+' '+this.version,$r('app.media.profile_version'),$r('app.media.profile_disclosure'),true) }
            .id('profile-version').accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityDescription(this.availableVersion ? this.tr('LobsterAI %s 已发布，可前往更新。').replace('%s',this.availableVersion) : '')
            .onClick(() => this.openVersion())
        }.backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18}).clip(true)
        if (!localPreview && accountService.signOut && this.account !== '未登录') {
          Row({space:14}) {
            Stack() {
              Image($r('app.media.profile_logout')).width(19).height(19).scale({x:1.05,y:1.05})
                .colorFilter(iconTint($r('app.color.ink'))).opacity(0.86)
            }.width(20).height(20)
            Text(this.tr('退出登录')).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink'))
              .layoutWeight(1).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          }.width('100%').constraintSize({minHeight:this.compactMenu ? 48 : 54}).padding({left:18,right:18,top:12,bottom:12})
            .backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18})
            .id('profile-logout').accessibilityRole(AccessibilityRoleType.BUTTON).enabled(!this.signingOut).onClick(() => this.confirmLogout())
        }
        if (!localPreview && accountService.closePhoneAccount && this.connection && !this.connection.owner.startsWith('browser:')) {
          Text(this.tr('账号注销')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')).textAlign(TextAlign.Center)
            .padding({left:16,right:16}).margin({top:-8}).constraintSize({minHeight:48}).id('profile-close-account').accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick(() => router.pushUrl({url:'pages/AccountClosure'}))
        }
      }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:28})
    }.align(Alignment.Top).layoutWeight(1).width('100%').onAreaChange((_,area) => {
      this.compactMenu = Number(area.width) < 400 && (this.ctx()?.config?.fontSizeScale ?? 1) <= 1;
    })
  }
  @Builder
  fontSizePage() {
    Scroll() {
      Column({space:16}) {
        Column({space:24}) {
          Row() {
            Blank()
            Text(this.tr('试试更适合我的字号')).id('font-preview').fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
              .constraintSize({maxWidth:500}).padding(14).borderRadius(18).backgroundColor($r('app.color.account_surface'))
          }.width('100%')
          Text(this.tr('这是调整后的阅读效果。滑动下方滑块，即可实时预览并应用到整个应用。')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink')).width('100%')
        }.width('100%').constraintSize({minHeight:280}).padding(18).justifyContent(FlexAlign.Start)
          .backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18})
        Column({space:18}) {
          Row() {
            Column({space:8}) {
              Text(this.tr('使用系统字号')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
              Text(this.tr('与设备的文字大小保持一致')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            ProfileSwitch({checked:this.font.follow,controlId:'font-follow',label:this.tr('使用系统字号'),
              onChanged:(on:boolean) => this.updateFont(on,this.font.step)})
          }.width('100%')
          Divider().strokeWidth(1).color($r('app.color.profile_separator'))
          Slider({value:this.font.step,min:0,max:4,step:1}).id('font-slider').width('100%').opacity(this.font.follow ? 0.5 : 1)
            .blockSize({width:28,height:28}).blockColor(Color.White).trackThickness(4)
            .showSteps(false).trackBorderRadius(2).trackColor($r('app.color.profile_separator')).selectedColor($r('app.color.appearance_switch'))
            .accessibilityText(this.tr('字体大小')).onChange((value: number) => this.updateFont(false,Math.round(value)))
          Stack({alignContent:Alignment.Start}) {
            Row() {
              Text('A').fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
              Text('A').fontSize(26).lineHeight('34fp').fontWeight(FontWeight.Bold).fontColor($r('app.color.secondary'))
            }.width('100%').justifyContent(FlexAlign.SpaceBetween)
            Text(this.tr('标准')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
              .position({x:'calc(25% + 7vp)',y:'50%'}).translate({x:'-50%',y:'-50%'})
          }.width('100%')
        }.width('100%').padding(18).backgroundColor($r('app.color.surface')).borderRadius(18).border({width:.5,color:$r('app.color.border'),radius:18})
      }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:12})
    }.width('100%').layoutWeight(1).align(Alignment.Top)
  }
  private async openAboutLink(uri:string):Promise<void> {
    try {
      await this.ctx().startAbility({action:'ohos.want.action.viewData',entities:['entity.system.browsable'],uri});
    } catch (_) {
      if (this.pageVisible) this.getUIContext().getPromptAction().showToast({message:this.tr('无法打开链接')});
    }
  }
  @Builder
  aboutRow(id:string,title:string,subtitle:string,detail:string,action:()=>void) {
    Row({space:12}) {
      Column({space:4}) {
        Text(this.tr(title)).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink'))
        if (subtitle) {
          Text(subtitle).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (detail) {
        Text(this.tr(detail)).layoutWeight(1).textAlign(TextAlign.End).fontSize(14).lineHeight('20fp')
          .fontColor($r('app.color.secondary'))
      }
      Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.profile_tertiary')))
    }.width('100%').constraintSize({minHeight:54}).padding({left:18,right:18,top:12,bottom:12})
      .id(id).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(action)
  }
  @Builder
  openSourceButton(label:string,icon:Resource,uri:string) {
    Row({space:6}) {
      Image(icon).width(16).height(16)
      Text(label).fontSize(14).lineHeight('20fp').fontWeight(500).fontColor($r('app.color.ink'))
    }.width(this.fontScale >= 1.4 ? '100%' : 'calc(50% - 5vp)').constraintSize({minHeight:48})
      .justifyContent(FlexAlign.Center).backgroundColor($r('app.color.profile_open_source_button')).borderRadius(12)
      .id('about-'+label.toLowerCase()).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick(() => this.openAboutLink(uri))
  }
  @Builder
  openSourceCard() {
    Column({space:14}) {
      Row({space:12}) {
        Image($r('app.media.profile_github_mark')).width(24).height(24)
        Column({space:6}) {
          Text(this.tr('LobsterAI 已基于 MIT 协议开源')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
          Text(this.tr('如果它帮到了你，欢迎到 GitHub 点个 Star，也欢迎 Fork 一起共建。'))
            .fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Top)
      if (this.fontScale >= 1.4) {
        Column({space:10}) {
          this.openSourceButton('Star',$r('app.media.profile_star'),REPOSITORY_URL)
          this.openSourceButton('Fork',$r('app.media.profile_repo_forked'),FORK_URL)
        }.width('100%')
      } else {
        Row({space:10}) {
          this.openSourceButton('Star',$r('app.media.profile_star'),REPOSITORY_URL)
          this.openSourceButton('Fork',$r('app.media.profile_repo_forked'),FORK_URL)
        }.width('100%')
      }
    }.id('about-open-source').width('100%').margin({top:16}).padding({left:18,right:18,top:16,bottom:16})
      .backgroundColor($r('app.color.surface')).borderRadius(18).border({width:0.5,color:$r('app.color.border'),radius:18})
  }
  @Builder
  about() {
    Scroll() {
      Column() {
        Image($r('app.media.login_brand')).width(64).height(64).border({width:0.5,color:$r('app.color.profile_separator'),radius:16})
          .id('about-logo').borderRadius(16).clip(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText('LobsterAI')
          .onClick(() => {
            if (!this.testMode && !this.testUnlocked && this.unlockGesture.tap(systemDateTime.getUptime(systemDateTime.TimeType.ACTIVE))) this.testUnlocked=true;
          })
        Text(this.tr('版本')+' '+this.version).margin({top:8}).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
        Column() {
          if (this.testUnlocked || this.testMode) {
            Row() {
              Text(this.tr('测试模式')).layoutWeight(1).fontSize(15).lineHeight('24fp').fontColor($r('app.color.ink'))
              if (this.savingEnvironment) { ActivityIndicator() }
              else {
                ProfileSwitch({checked:this.testMode,controlId:'about-test-mode',label:this.tr('测试模式'),
                  onChanged:(on:boolean) => this.changeEnvironment(on)})
              }
            }.width('100%').constraintSize({minHeight:54}).padding({left:18,right:18,top:5,bottom:5})
            Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18})
          }
          ForEach(policies,(item: PolicyDocument,index: number) => {
            this.aboutRow('policy-' + index,item.title,'','',() => {
              analytics.record('help_action',{operation:'open_document',page:'about',
                category:['terms','privacy','personal_information','third_party_sharing'][index]});
              this.openPolicy(item);
            })
            Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18})
          },(item: PolicyDocument) => item.file)
          this.aboutRow('about-repository','开源地址',REPOSITORY_URL,'',() => this.openAboutLink(REPOSITORY_URL))
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:18,right:18})
          this.aboutRow('about-license','开源协议','','MIT 协议',() => this.openAboutLink(LICENSE_URL))
        }.width('100%').margin({top:16}).backgroundColor($r('app.color.surface')).borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
        this.openSourceCard()
      }.width('100%').padding({left:16,right:16,top:16,bottom:24})
    }.width('100%').layoutWeight(1).align(Alignment.Top)
    Row({space:4}) {
      Text('浙ICP备2023037206号-67A').fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
      Image($r('app.media.profile_disclosure')).width(11).height(11).colorFilter(iconTint($r('app.color.profile_tertiary')))
    }.id('profile-registration').accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).constraintSize({minHeight:48}).margin({bottom:20})
      .onClick(() => this.openAboutLink('https://beian.miit.gov.cn/'))
  }
  build() {
    Stack() {
      Column() {
        Stack({alignContent:Alignment.Start}) {
          Text(this.tr(this.page)).id('profile-title').width('100%').padding({left:56,right:56})
            .textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp').fontWeight(600)
            .fontColor($r('app.color.ink')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          if (this.policy === MANUAL_CLOSURE_URL) {
            ProfileNavigationButton({icon:$r('app.media.close'),label:this.tr('关闭'), action:() => this.back()})
          } else {
            ProfileNavigationButton({label:this.tr('返回'), action:() => this.back()})
          }
          if (this.page === '积分与用量') {
            Row() {
              Blank()
              ProfileNavigationButton({icon:$r('app.media.profile_usage_chart'), iconSize:17,
                label:this.tr('Token 活动'), controlId:'profile-token-activity',
                action:() => router.pushUrl({url:'pages/TokenActivity',params:{account:this.account}})})
            }.width('100%').hitTestBehavior(HitTestMode.Transparent)
          }
        }.width('100%').height(this.policy ? 64 : 56).padding(navigationPadding())
        if (this.policy) {
          Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
          Stack({alignContent:Alignment.Top}) {
            Web({src:this.policy,controller:this.controller}).width('100%').height('100%').backgroundColor($r('app.color.profile_canvas')).darkMode(WebDarkMode.Auto).forceDarkAccess(true)
              .javaScriptAccess(this.policy === MANUAL_CLOSURE_URL)
              .fileAccess(false).mixedMode(MixedMode.None).overviewModeAccess(true)
              .onLoadIntercept(e => this.policy === MANUAL_CLOSURE_URL ? e.data.getRequestUrl().split('#')[0] !== MANUAL_CLOSURE_URL : !this.allowed(e.data.getRequestUrl())).onProgressChange(e => { this.progress = Math.max(0,Math.min(100,e.newProgress)); })
            if (this.progress < 100) { Progress({value:this.progress,total:100}).width('100%').height(4) }
          }.width('100%').layoutWeight(1).padding({bottom:1}).backgroundColor($r('app.color.profile_canvas'))
        } else if (this.page === '关于LobsterAI') { this.about() }
        else if (this.page === '积分与用量') { ProfileUsage({focusRecords:(router.getParams() as ProfileParams)?.focusRecords === true,initialBalance:this.balance,pageVisible:this.pageVisible,
          onDialogVisible:(visible:boolean) => { this.dialogOpen = visible; },
          showTrial:!!this.trial && freePlan(this.plan),onTrial:() => this.startTrial(),
          canUpgrade:freePlan(this.plan) && !this.trial,
          onUpgrade:() => this.openPlans(),onBalanceChanged:(value:string)=>{
          this.balanceRevision++; this.balance=value; this.summaryFailed=false;
        }}).layoutWeight(1) }
        else if (this.page === '帮助与反馈') { ProfileHelp({pageVisible:this.pageVisible,
          onDialogVisible:(visible:boolean) => { this.dialogOpen = visible; }}).layoutWeight(1) }
        else if (this.page === '隐私与权限') { ProfilePrivacy().layoutWeight(1) }
        else if (this.page === '语言') { this.languagePage() }
        else if (this.page === '字体大小') { this.fontSizePage() }
        else { this.overview() }
      }.width('100%').height('100%').padding({bottom:this.policy ? 0 : 1}).backgroundColor($r('app.color.profile_canvas'))
        .enabled(!this.signingOut).accessibilityLevel(this.signingOut ? 'no-hide-descendants' : 'auto')
      if (this.signingOut) { AccountProgress({label:this.tr('正在退出...')}).id('profile.logout.progress') }
    }.width('100%').height('100%')
  }
}
