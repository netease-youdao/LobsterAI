import { navigationPadding } from '../components/GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { image } from '@kit.ImageKit';
import { url } from '@kit.ArkTS';
import { loadPublicIcon } from '../model/ExpertAvatarStore';
import { iconTint } from '../components/IconTint';
import { SystemBarLayer } from '../model/AppTheme';
import { common } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { accountService } from '../auth/provider';
import { closureReason, closureRisks, ClosureRisk, closureBlocks, ClosureBlock } from '../model/ClosureEligibility';
import { InputConnection } from '../model/RemoteInputFile';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { BusinessReadUnauthorized, historyRequest } from '../model/RemoteHistoryRequest';
import { interfaceText } from '../model/InterfaceText';
import { CompactConfirmationDialog } from '../components/CompactConfirmationDialog';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { ActivityIndicator } from '../components/ActivityIndicator';

interface Credits { totalCreditsRemaining?:string|number }
interface Plan { subscriptionStatus?:string }
interface ClosureResponse { code:number }
let closingAccount = false;

// Match the public, size-limited image request used by the Android risk card.
@Component
struct ClosureProductIcon {
  @Prop source: string;
  @State bitmap?: image.PixelMap = undefined;
  private visible: boolean = false;
  aboutToAppear(): void {
    this.visible = true;
    loadPublicIcon(this.source).then(value => {
      if (this.visible) this.bitmap = value;
    }).catch(() => {});
  }
  aboutToDisappear(): void { this.visible = false; }
  build() {
    if (this.bitmap) {
      Image(this.bitmap).width(24).height(24).objectFit(ImageFit.Contain).accessibilityLevel('no')
    } else {
      Image($r('app.media.closure_product_grid')).width(25.2).height(25.2)
        .colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
    }
  }
}

@Entry
@Component
struct AccountClosure {
  private bars:SystemBarLayer = new SystemBarLayer();
  private openConfirmations:number = 0;
  private confirmationId:number = 0;
  private scroll:Scroller = new Scroller();
  private leaving:boolean = false;
  private failureTimer:number = -1;
  private visible:boolean = false;
  private scheduleReturn():void {
    clearTimeout(this.failureTimer);
    if (!this.live || !this.visible || this.phase !== 'failed') return;
    this.failureTimer = setTimeout(() => {
      if (this.live && this.visible && this.phase === 'failed') this.leave();
    },2000);
  }
  private readFailed():void {
    if (!this.live) return;
    this.error = this.current() ? '网络错误，请稍后再试~' : '登录状态已变化，请重新进入注销页面';
    this.phase = 'failed';
    this.scroll.scrollEdge(Edge.Top);
    this.scheduleReturn();
  }
  onPageShow():void {
    analytics.page('accountClosure');
    this.visible = true;
    this.scheduleReturn();
    // Native confirmations can remain mounted while this route is in the background.
    if (!this.openConfirmations && !this.dialog) {
      this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.profile_canvas'));
    }
  }
  onPageHide():void {
    this.visible = false;
    clearTimeout(this.failureTimer);
    if (!this.openConfirmations && !this.dialog) this.bars.hide();
  }
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(s:string):string { return interfaceText(s,this.language); }
  @State phase:string = 'loading';
  private reason:string = '';
  @State blocks:ClosureBlock[] = [];
  @State risks:ClosureRisk[] = [];
  @State accepted:boolean = false;
  @State error:string = '';
  private connection?:InputConnection;
  private live:boolean = true;
  private clearing?:Promise<void>;
  private dialog?:CustomDialogController;
  aboutToAppear():void { this.live = true; this.connection = AppStorage.get<InputConnection>('businessConnection'); this.load(); }
  aboutToDisappear():void { this.live = false; this.confirmationId++; clearTimeout(this.failureTimer); this.dialog?.close(); this.bars.hide(); }
  onBackPress():boolean {
    if (this.phase === 'success') { this.leave(); return true; }
    return this.phase === 'submitting';
  }
  private login():InputConnection|undefined {
    const conn = AppStorage.get<InputConnection>('businessConnection');
    return this.connection && conn && !conn.owner.startsWith('browser:') && sameBusinessLogin(this.connection,conn) ? conn : undefined;
  }
  private current():boolean { return this.live && !!this.login(); }
  private async readBenefits(conn:InputConnection):Promise<string> {
    const read = historyRequest(conn);
    const profile = JSON.parse(await read('/api/user/profile-summary')) as Credits;
    if (!this.current()) throw new Error();
    const plan = JSON.parse(await read('/api/subscription')) as Plan;
    if (!this.current()) throw new Error();
    return closureReason(profile,plan);
  }
  private async eligibility():Promise<string> {
    const conn = this.login();
    if (!this.live || !conn) throw new Error();
    const previous = conn.headers.Authorization;
    try { return await this.readBenefits(conn); }
    catch (error) {
      // Only the two read-only checks may be replayed after a token renewal.
      if (!(error instanceof BusinessReadUnauthorized) || !previous || !this.current()) throw error as Error;
      let token = this.login()?.headers.Authorization;
      if (token === previous && accountService.refreshBusinessAuthorization) {
        token = await accountService.refreshBusinessAuthorization(conn.owner,conn.origin,previous);
      }
      const latest = this.login();
      if (!this.live || !latest || !token || token === previous || latest.headers.Authorization !== token) throw error;
      return this.readBenefits(latest);
    }
  }
  private async load():Promise<void> {
    this.phase = 'loading'; this.error = ''; this.accepted = false;
    try {
      if (!this.current() || !accountService.closePhoneAccount) throw new Error();
      const risks = closureRisks(await accountService.closePhoneAccount(this.connection!.owner,true));
      this.reason = await this.eligibility();
      if (!this.current()) throw new Error();
      this.risks = [{name:'网易有道龙虾（LobsterAI）',tips:['丢失会员权益和账号余额','丢失相关联的数据']},...risks];
      this.phase = 'ready';
    } catch (_) { this.readFailed(); }
  }
  private block(reason:string):void {
    this.blocks = closureBlocks(reason);
    this.phase = 'blocked';
    this.scroll.scrollEdge(Edge.Top);
  }
  private showAgreement():void {
    if (!this.live || this.accepted || this.phase !== 'ready') return;
    const ui = this.getUIContext();
    const nodes = ui.getComponentUtils();
    try {
      const area = nodes.getRectangleById('closure-content');
      const check = nodes.getRectangleById('closure-agreement');
      if (!area.size.height || !check.size.height) return;
      const top = check.windowOffset.y-area.windowOffset.y;
      const delta = top < 0 || check.size.height >= area.size.height ? top : Math.max(0,top+check.size.height-area.size.height);
      if (delta) this.scroll.scrollTo({xOffset:0,yOffset:Math.max(0,this.scroll.currentOffset().yOffset+ui.px2vp(delta))});
    } catch (_) { /* A route change can detach the scroller. */ }
  }
  private confirmable():boolean {
    if (this.phase !== 'ready' || !this.live) return false;
    if (!this.current()) { this.readFailed(); return false; }
    if (!this.accepted) {
      this.error = '请同意注销须知';
      this.showAgreement();
      return false;
    }
    this.error = '';
    if (this.reason) { this.block(this.reason); return false; }
    return true;
  }
  private prompt(final:boolean):void {
    if (this.dialog || !this.confirmable()) return;
    const id = ++this.confirmationId;
    const dialogBars = new SystemBarLayer();
    // Consume cancel immediately, before a second tap queued during the close animation.
    let decided = false;
    this.dialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:CompactConfirmationDialog({bars:dialogBars,
        title:this.tr(final ? '注销账户确认' : '注销账户'),
        message:this.tr(final ? '请再次确认是否放弃所有账户数据和余额。确认注销账户吗？' : '注销账户不可恢复，所有数据和余额将被全部丢弃，请谨慎操作！ 确认注销账户吗？'),
        cancelLabel:this.tr('取消'),confirmLabel:this.tr(final ? '确认注销' : '继续注销'),cancelId:'closure-cancel',
        cancelAction:() => { decided = true; },
        confirmId:final ? 'closure-confirm-final' : 'closure-continue',confirmAction:() => {
          if (decided || id !== this.confirmationId || !this.dialog || !this.visible) return;
          decided = true;
          this.dialog = undefined;
          if (final) this.submit(); else this.prompt(true);
        }
      }),
      onWillDismiss:(action:DismissDialogAction) => { decided = true; action.dismiss(); },
      onWillAppear:() => { this.openConfirmations++; },
      onDidDisappear:() => {
        this.openConfirmations--;
        if (id === this.confirmationId) this.dialog = undefined;
        if (!this.visible && !this.openConfirmations && !this.dialog) this.bars.hide();
      },
      customStyle:true,maskColor:$r('app.color.modal_scrim'),alignment:DialogAlignment.Center
    });
    this.dialog.open();
  }
  private async submit():Promise<void> {
    if (!this.confirmable()) return;
    this.phase = 'submitting';
    try {
      const reason = await this.eligibility();
      if (!this.current()) throw new Error();
      if (reason) { this.block(reason); return; }
      if (closingAccount || !accountService.closePhoneAccount || !accountService.signOut) throw new Error();
      closingAccount = true;
      const operation = analytics.begin('auth_action',{operation:'close_account'});
      try {
        const result = JSON.parse(await accountService.closePhoneAccount(this.connection!.owner,false)) as ClosureResponse;
        if (!this.login()) throw new Error();
        operation.finish(result.code === 0 ? 'success' : result.code === 2005 ? 'blocked' : 'failed');
        if (result.code === 2005) { if (this.live) this.block(''); return; }
        if (result.code !== 0) throw new Error();
        // Clear the original session even if the route was torn down while
        // waiting for the response. Never sign out a replacement login.
        this.clearing = accountService.signOut();
        if (this.live) { this.phase = 'success'; this.scroll.scrollEdge(Edge.Top); }
        await this.clearing;
        AppStorage.setOrCreate('mandatoryLogin',true);
      } catch (e) {
        operation.failure(e as Error);
        throw e as Error;
      } finally { closingAccount = false; }
    } catch (_) {
      if (!this.live || this.phase === 'success') return;
      if (!this.current()) { this.readFailed(); return; }
      this.phase = 'ready';
      this.error = '网络错误，请稍后再试~';
    }
  }
  private async leave():Promise<void> {
    clearTimeout(this.failureTimer);
    if (this.phase === 'submitting' || this.leaving) return;
    if (this.phase !== 'success') { router.back(); return; }
    this.leaving = true;
    try {
      try { await this.clearing; }
      catch (_) {
        if (!this.current() || !accountService.signOut) throw new Error();
        this.clearing = accountService.signOut();
        await this.clearing;
      }
      AppStorage.setOrCreate('mandatoryLogin',true);
      router.clear();
      await router.replaceUrl({url:'pages/LoginMethod'});
    } catch (_) { this.error = '退出失败，请重试'; }
    finally { this.leaving = false; }
  }
  private document(manual:boolean):void {
    if (this.phase !== (manual ? 'blocked' : 'ready')) return;
    analytics.record('help_action',{operation:'open_document',page:'accountClosure',category:manual ? 'closure_manual' : 'closure_notice'});
    router.pushUrl({url:'pages/Profile',params:{policyFile:manual ? 'closure-manual' : 'cancel_account.html'}})
      .catch(() => { if (this.live) this.error = '无法打开网页'; });
  }
  private productIcon(risk:ClosureRisk):string {
    if (typeof risk.icon !== 'string') return '';
    try {
      const uri = url.URL.parseURL(risk.icon);
      return uri.protocol === 'https:' && uri.hostname ? uri.toString() : '';
    } catch (_) { return ''; }
  }
  @Builder
  statusIcon(success:boolean) {
    Stack() {
      Image(success ? $r('app.media.device_check_circle_filled') : $r('app.media.reply_alert_circle')).width(42).height(42)
        .colorFilter(iconTint(success ? $r('app.color.history_success') : $r('app.color.history_warning')))
    }.width(72).height(72).borderRadius(36).accessibilityLevel('no')
      .backgroundColor(success ? $r('app.color.history_success_fill') : $r('app.color.history_warning_fill'))
  }
  @Builder
  resultHeader(success:boolean) {
    Column({space:14}) {
      this.statusIcon(success)
      Text(this.tr(success ? '注销完成' : '无法完成')).fontSize(22).lineHeight('29fp').fontWeight(600)
        .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
      Text(this.tr(success ? '注销账户已完成，请重新登录' : '由于以下原因，暂时无法注销账户'))
        .fontSize(16).lineHeight('24fp').fontColor($r('app.color.secondary')).textAlign(TextAlign.Center)
    }.width('100%').padding({top:24,bottom:24})
  }
  @Builder
  riskCard(risk:ClosureRisk,index:number) {
    Column({space:12}) {
      Row({space:12}) {
        if (index === 0) { Image($r('app.media.login_brand')).width(24).height(24).accessibilityLevel('no') }
        else if (this.productIcon(risk)) { ClosureProductIcon({source:this.productIcon(risk)}) }
        Text(index === 0 ? this.tr(risk.name) : risk.name).layoutWeight(1).fontSize(15.5).lineHeight('22fp')
          .fontWeight(600).fontColor($r('app.color.ink'))
      }.width('100%')
      Divider().color($r('app.color.border'))
      ForEach(risk.tips,(tip:string) => {
        Row({space:10}) {
          Text('·').fontSize(14).lineHeight('20fp').fontWeight(500).fontColor($r('app.color.secondary')).accessibilityLevel('no')
          Text(index === 0 ? this.tr(tip) : tip).layoutWeight(1).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (_:string,i:number) => i.toString())
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor($r('app.color.surface')).borderRadius(12)
  }
  @Builder
  agreement() {
    Column() {
      Row() {
        Stack() {
          Stack() {
            if (this.accepted) {
              Row().width(18).height(18).borderRadius(3).backgroundColor($r('app.color.cloud_accent')).opacity(.08)
              Image($r('app.media.device_check')).width(13.65).height(13.65).colorFilter(iconTint($r('app.color.cloud_accent')))
            }
          }.width(18).height(18).border({width:1,radius:3,color:this.accepted ? $r('app.color.cloud_accent') : $r('app.color.secondary')})
            .backgroundColor(this.accepted ? Color.Transparent : $r('app.color.surface'))
        }.width(48).height(48).id('closure-checkbox').accessibilityRole(AccessibilityRoleType.CHECKBOX).accessibilityChecked(this.accepted)
          .accessibilityText(this.tr('本人同意并接受《注销须知》')).focusable(true).enabled(this.phase === 'ready')
          .onClick(() => { this.accepted = !this.accepted; this.error = ''; })
        Text() {
          Span(this.tr('本人同意并接受《注销须知》').split(this.tr('注销须知'))[0])
          Span(this.tr('注销须知')).fontColor($r('app.color.cloud_accent')).decoration({type:TextDecorationType.Underline})
            .onClick(() => this.document(false))
          Span(this.tr('本人同意并接受《注销须知》').split(this.tr('注销须知'))[1] || '')
        }.layoutWeight(1).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
      }.width('100%')
      if (!this.accepted && this.error === '请同意注销须知') {
        Text(this.tr(this.error)).id('closure-agreement-error').fontSize(14).lineHeight('20fp').fontColor($r('app.color.closure_danger'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).id('closure-agreement').onAreaChange((before,after) => {
      if (this.error === '请同意注销须知' && before.height !== after.height) this.showAgreement();
    })
  }
  @Builder
  content() {
    if (this.phase === 'loading') {
      Column({space:8}) {
        ActivityIndicator()
        Text(this.tr('正在检查账户…')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.secondary')).textAlign(TextAlign.Center)
      }.width('100%').padding({top:40})
    } else if (this.phase === 'failed') {
      Text(this.tr(this.error)).width('100%').fontSize(16).lineHeight('24fp').fontColor($r('app.color.closure_danger')).id('closure-load-error')
    } else if (this.phase === 'success') {
      this.resultHeader(true)
    } else if (this.phase === 'blocked') {
      this.resultHeader(false)
      Column({space:20}) {
        ForEach(this.blocks,(row:ClosureBlock,index:number) => {
          if (index > 0) { Divider().color($r('app.color.border')) }
          Column({space:8}) {
            Text(this.tr(row.title)).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
            Text(this.tr(row.message)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
          }.width('100%').alignItems(HorizontalAlign.Start)
        })
      }.width('100%').padding(20).backgroundColor($r('app.color.surface')).borderRadius(12)
    } else {
      Text(this.tr('注销账户存在以下风险')).fontSize(22).lineHeight('29fp').fontWeight(600).fontColor($r('app.color.ink')).padding({bottom:8})
      ForEach(this.risks,(risk:ClosureRisk,index:number) => {
        this.riskCard(risk,index)
      }, (_:ClosureRisk,index:number) => index.toString())
      this.agreement()
      Text(this.tr('温馨提示：注销账户后，您的所有数据和账户余额将被全部丢弃（在有道词典及其它有道系产品的数据也将一并丢弃）。账号一旦注销不可恢复，为避免您的个人损失，请谨慎操作。如对注销有疑义请联系人工客服'))
        .fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
    }
  }
  @Builder
  footer() {
    Divider().color($r('app.color.border'))
    Column() {
      if (this.error && this.error !== '请同意注销须知') {
        Text(this.tr(this.error)).width('100%').fontSize(16).lineHeight('24fp').fontColor($r('app.color.closure_danger'))
      }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:8}) {
          if (this.phase === 'submitting') { ActivityIndicator() }
          Text(this.tr(this.phase === 'blocked' ? '查看人工注销方式' : this.phase === 'success' ? '重新登录' :
            this.phase === 'submitting' ? '正在注销…' : '申请注销账户')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
            .fontColor(this.phase === 'blocked' ? $r('app.color.primary_action_text') :
              this.phase === 'success' ? $r('app.color.history_active') : $r('app.color.closure_danger'))
            .textAlign(TextAlign.Center).flexShrink(1)
        }.justifyContent(FlexAlign.Center)
      }.id(this.phase === 'blocked' ? 'closure-manual' : this.phase === 'success' ? 'closure-login' : 'closure-request')
        .width('100%').constraintSize({minHeight:56}).borderRadius(12).padding({left:16,right:16,top:12,bottom:12})
        .backgroundColor(this.phase === 'blocked' ? $r('app.color.primary_action_surface') :
          this.phase === 'success' ? $r('app.color.history_active_fill') : $r('app.color.closure_danger_fill'))
        .border({width:this.phase === 'blocked' ? 0 : 1,radius:12,color:this.phase === 'success' ?
          $r('app.color.history_active_fill') : $r('app.color.closure_danger_border')})
        .enabled(this.phase !== 'submitting').onClick(() => {
          if (this.phase === 'blocked') this.document(true);
          else if (this.phase === 'success') this.leave();
          else if (this.phase === 'ready') this.prompt(false);
        })
    }.width('100%').constraintSize({maxWidth:680}).padding({left:20,right:20,top:12,bottom:12})
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('账号注销')).width('100%').padding({left:56,right:56}).textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp')
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).fontWeight(600).fontColor($r('app.color.ink'))
        ProfileNavigationButton({label:this.tr('返回'),available:this.phase !== 'submitting',action:() => this.leave()})
      }.width('100%').height(56).padding(navigationPadding())
      Scroll(this.scroll) {
        Column({space:16}) { this.content() }.width('100%').constraintSize({maxWidth:680}).padding(20).alignItems(HorizontalAlign.Start)
      }.id('closure-content').layoutWeight(1).width('100%').align(Alignment.Top)
      if (this.phase !== 'loading' && this.phase !== 'failed') { this.footer() }
    }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
  }
}
