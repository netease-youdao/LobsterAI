import { analytics } from '../model/AppAnalytics';
import { ActivityIndicator, refreshIndicator } from './ActivityIndicator';
import { ProfileRetryAction } from './ProfileRetryAction';
import { usageExpired,usageFailure } from './UsageFailure';
import { SystemBarLayer } from '../model/AppTheme';
import { common } from '@kit.AbilityKit';
import { NoticeDialog } from './NoticeDialog';
import { signInFromProfile } from '../auth/ProfileSignIn';
import { iconTint } from './IconTint';
import { localPreview } from '../auth/LocalPreview';
import { interfaceText } from '../model/InterfaceText';
import { readUsage } from '../model/UsageRequest';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { InputConnection } from '../model/RemoteInputFile';
import { TrialEntry } from './TrialEntry';
import { availableCredits, UsagePage, UsageBalance, UsageStats, CreditItem, UsageToday, UsageRow, UsageRecords, credits, emptyPage,
  appendUsage, todayTokens, usageId, usageRange, usageTime, usageSource } from '../model/Usage';

@Component
export struct ProfileUsage {
  onDialogVisible:(visible:boolean) => void = () => {};
  private noticeDialog?:CustomDialogController;
  private showRange():void {
    if (this.noticeDialog) return;
    const dialogBars = new SystemBarLayer();
    this.noticeDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:NoticeDialog({bars:dialogBars,controlId:'usage-range',title:this.tr('用量详情'),message:this.tr('完整用量信息可前往网页版个人中心查看。'),confirmLabel:this.tr('完成')}),
      onWillAppear:() => this.onDialogVisible(true),
      onDidDisappear:() => { this.noticeDialog = undefined; this.onDialogVisible(false); },
      customStyle:true,alignment:DialogAlignment.Center,autoCancel:false,maskColor:$r('app.color.modal_scrim')
    });
    this.noticeDialog.open();
  }
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  private source(row:UsageRow):string { return usageSource(row,(label:string)=>this.tr(label)); }
  @Prop showTrial:boolean = false;
  onTrial:() => void = () => {};
  @Prop canUpgrade:boolean = false;
  onUpgrade:() => void = () => {};
  @Prop focusRecords:boolean = false;
  private scroller:Scroller = new Scroller();
  private focused:boolean = false;
  @Prop initialBalance:string = '—';
  onBalanceChanged:(value:string)=>void = () => {};
  @State balance?: UsageBalance = undefined;
  @State stats?: UsageToday = undefined;
  @State sessions:UsagePage = emptyPage();
  @State legacy:UsagePage = emptyPage();
  @State turns:UsagePage = emptyPage();
  @State errors:string[] = [];
  private problems:Map<string,string> = new Map();
  @State pending:string[] = [];
  @StorageProp('businessConnection') @Watch('resetAccount') connection?:InputConnection = undefined;
  @State hidden:boolean = true;
  @State expanded:string = '';
  @State allCredits:boolean = false;
  @State unlinked:boolean = false;
  @State refreshing:boolean = false;
  @State busy:string = '';
  private epoch:number = 0;
  private fullReload:boolean = false;
  private loadExpanded:boolean = false;
  private turnEpoch:number = 0;
  private range:string = '';
  private snapshot:string = '';
  @Prop @Watch('refreshVisible') pageVisible:boolean = true;
  private refreshVisible():void {
    if (this.pageVisible) this.reload();
  }
  aboutToAppear():void {
    analytics.record('usage_action',{operation:'view',activity_mode:'daily'});
    this.refreshVisible();
  }
  aboutToDisappear():void {
    this.noticeDialog?.close(); this.epoch++; this.turnEpoch++;
  }
  private async get(path:string): Promise<string> {
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (!conn) { throw new Error('login'); }
    this.login = conn;
    const epoch = this.epoch;
    return readUsage(conn,path,() => this.epoch === epoch);
  }
  private login?:InputConnection;
  private resetAccount():void {
    const next = AppStorage.get<InputConnection>('businessConnection');
    if (this.login && next && sameBusinessLogin(this.login,next)) return;
    this.login = next;
    this.epoch++;
    this.turnEpoch++;
    this.problems.clear(); this.balance = undefined; this.stats = undefined;
    this.sessions = emptyPage(); this.legacy = emptyPage(); this.turns = emptyPage();
    this.snapshot = ''; this.expanded = ''; this.hidden = true; this.unlinked = false; this.allCredits = false;
    this.busy = ''; this.pending = []; this.fullReload = false; this.loadExpanded = false; this.errors = [];
    this.refreshVisible();
  }
  private async section(key:string,epoch:number,range:string): Promise<void> {
    try {
      const path = key === 'balance' ? 'profile-summary' : key === 'stats' ? 'usage-stats?pageSize=1' : 'usage-conversations?'+range;
      const raw = await this.get(path);
      if (epoch !== this.epoch) { return; }
      if (key === 'balance') {
        const parsed = JSON.parse(raw) as UsageBalance;
        parsed.creditItems = availableCredits(parsed.creditItems || []);
        this.balance = parsed;
        this.onBalanceChanged(credits(parsed.totalCreditsRemaining));
      }
      else if (key === 'stats') { this.stats = (JSON.parse(raw) as UsageStats).summary; }
      else {
        const data = JSON.parse(raw) as UsageRecords;
        const changed = this.snapshot !== data.snapshotId || this.range !== range;
        this.range = range; this.snapshot = data.snapshotId; this.sessions = data.sessions; this.legacy = data.legacy;
        this.errors = this.errors.filter(e => !['sessions','legacy'].includes(e));
        if (!data.sessions.items.some((row:UsageRow)=>row.sessionId === this.expanded)) this.expanded = '';
        if (changed || !this.expanded) {
          this.turnEpoch++; this.turns = emptyPage(); this.loadExpanded = !!this.expanded;
          this.errors = this.errors.filter(e => e !== 'turns');
        }
      }
    } catch (e) { if (epoch === this.epoch) this.recordProblem(key,e as Error); }
  }
  private resumeExpanded():void {
    if (this.loadExpanded && this.expanded && !this.pending.length && !this.refreshing && !this.busy) {
      this.loadExpanded = false;
      this.more('turns',true);
    }
  }
  private async retrySection(key:string):Promise<void> {
    if (this.refreshing || this.busy || this.pending.includes(key)) return;
    const epoch = this.epoch;
    this.pending = this.pending.concat([key]);
    this.errors = this.errors.filter(e=>e!==key);
    try { await this.section(key,epoch,usageRange(Date.now())); }
    finally {
      if (epoch === this.epoch) { this.pending = this.pending.filter(k=>k!==key); this.resumeExpanded(); }
    }
  }
  private async reload(): Promise<void> {
    if (localPreview && !this.connection) { this.refreshing = false; return; }
    if (this.fullReload) return;
    if (this.pending.length) { this.refreshing = false; return; }
    this.fullReload = true;
    const epoch = ++this.epoch;
    if (this.busy === 'turns' && !this.turns.items.length) this.loadExpanded = !!this.expanded;
    this.turnEpoch++; this.refreshing = true; this.busy = '';
    this.pending = ['balance','stats','records'];
    this.errors = this.errors.filter(key=>!this.pending.includes(key));
    const range = usageRange(Date.now());
    await Promise.all(this.pending.map(key => this.section(key,epoch,range)));
    if (epoch === this.epoch) { this.pending = []; this.fullReload = false; this.refreshing = false; this.resumeExpanded(); }
  }
  private async more(key:string,first:boolean = false): Promise<void> {
    if (this.busy || this.pending.length || this.refreshing || this.errors.includes('records') || !this.snapshot) { return; }
    const epoch = this.epoch;
    const seq = this.turnEpoch;
    this.busy = key;
    try {
      const base = this.range + '&snapshotId=' + encodeURIComponent(this.snapshot);
      if (key === 'turns') {
        const raw = await this.get('usage-conversations/turns?'+base+'&sessionId='+encodeURIComponent(this.expanded)+'&page='+(first ? 1 : this.turns.page+1));
        if (epoch !== this.epoch || seq !== this.turnEpoch) { return; }
        const data = JSON.parse(raw) as UsagePage;
        this.turns = first ? data : appendUsage(this.turns,data);
      } else {
        const raw = await this.get('usage-conversations?'+base+'&sessionPage='+(this.sessions.page+(key === 'sessions' ? 1 : 0))+
          '&legacyPage='+(this.legacy.page+(key === 'legacy' ? 1 : 0)));
        if (epoch !== this.epoch) { return; }
        const data = JSON.parse(raw) as UsageRecords;
        if (data.snapshotId !== this.snapshot) { throw new Error('snapshot changed'); }
        if (key === 'sessions') { this.sessions = appendUsage(this.sessions,data.sessions); } else { this.legacy = appendUsage(this.legacy,data.legacy); }
      }
      this.errors = this.errors.filter(e => e !== key);
    } catch (e) {
      if (epoch === this.epoch && (key !== 'turns' || seq === this.turnEpoch)) this.recordProblem(key,e as Error);
    } finally {
      if (epoch === this.epoch && (key !== 'turns' || seq === this.turnEpoch)) { this.busy = ''; }
    }
  }
  private toggleSession(id:string): void {
    if (this.pending.length || this.errors.includes('records') || this.busy && this.busy !== 'turns') { return; }
    this.turnEpoch++; this.busy = ''; this.turns = emptyPage(); this.errors = this.errors.filter(e => e !== 'turns');
    this.expanded = this.expanded === id ? '' : id;
    analytics.record('usage_action',{operation:'expand_record',outcome:this.expanded ? 'expanded' : 'collapsed'});
    if (this.expanded) { this.more('turns',true); }
  }
  private recordProblem(key:string,error:Error):void {
    this.problems.set(key,usageFailure(error));
    this.errors = this.errors.filter(e=>e!==key).concat([key]);
  }
  private problem(key:string):string {
    return this.connection ? this.problems.get(key) || '加载失败，请稍后重试。' : usageExpired;
  }
  private retryAvailable(key:string,paging:boolean):boolean {
    if (this.busy || this.refreshing || this.pending.includes(key)) return false;
    return !paging || (!this.pending.length && !this.errors.includes('records') && !!this.snapshot);
  }
  private retryProblem(key:string,paging:boolean):void {
    if (!this.errors.includes(key) || !this.retryAvailable(key,paging)) return;
    if (key !== 'turns') {
      analytics.record('usage_action',{operation:'retry',category:paging ? key+'Page' : key});
    }
    if (this.problem(key) === usageExpired) {
      signInFromProfile('Usage').catch(() => console.warn('Unable to open sign-in'));
    } else if (paging) this.more(key,key === 'turns' && !this.turns.items.length);
    else this.retrySection(key);
  }
  @Builder
  retryAction(key:string,paging:boolean) {
    ProfileRetryAction({controlId:'usage-retry-'+key,label:this.tr(this.problem(key) === usageExpired ? '去登录' : '重新加载'),
      appearance:paging ? 'footer' : 'usage',available:this.retryAvailable(key,paging),action:() => this.retryProblem(key,paging)})
  }
  @Builder
  error(key:string) {
    if (this.pending.includes(key) && !this.refreshing && (key === 'balance' && !this.balance || key === 'stats' && !this.stats || key === 'records' && !this.snapshot)) {
      ActivityIndicator()
    } else if (this.errors.includes(key)) {
      Column() {
        Text(this.tr(this.problem(key))).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        this.retryAction(key,false)
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }
  private waiting(key:string):boolean {
    return this.pending.includes(key) && !this.errors.includes(key);
  }
  private stackRetry():boolean { return this.largeText(); }
  private largeText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1)>1.3;
  }
  @Builder
  pageError(key:string) {
    if (this.stackRetry()) {
      Column() {
        Text(this.tr(this.problem(key))).fontSize(12.5).lineHeight('17fp').textAlign(TextAlign.Center).fontColor($r('app.color.history_neutral'))
        this.retryAction(key,true)
      }.width('100%')
    } else {
      Row({space:8}) {
        Text(this.tr(this.problem(key))).fontSize(12.5).lineHeight('17fp').textAlign(TextAlign.Center)
          .fontColor($r('app.color.history_neutral')).flexShrink(1)
        this.retryAction(key,true)
      }.width('100%').justifyContent(FlexAlign.Center)
    }
  }
  private pageFor(key:string):UsagePage {
    return key === 'sessions' ? this.sessions : key === 'legacy' ? this.legacy : this.turns;
  }
  private hasMore(key:string):boolean {
    const page = this.pageFor(key);
    return page.page * page.pageSize < page.total;
  }
  @Builder
  loadingFooter(active:boolean) {
    Row({space:6}) {
      if (active) { ActivityIndicator() }
      Text(this.tr('加载中…')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
    }.width('100%').constraintSize({minHeight:32}).justifyContent(FlexAlign.Center)
  }
  @Builder
  pageEnd(key:string) {
    if (this.errors.includes(key)) { this.pageError(key) }
    else if (this.hasMore(key) && !this.busy && !this.refreshing && !this.pending.length && !this.errors.includes('records')) {
      Column() {
        if (key !== 'turns') { this.loadingFooter(false) }
      }.width('100%').constraintSize({minHeight:key === 'turns' ? 1 : 32})
        .onVisibleAreaChange([0],(visible:boolean) => {
          if (visible && this.hasMore(key) && !this.errors.includes(key) && !this.refreshing) { this.more(key); }
        })
    } else if (key !== 'turns' && this.hasMore(key)) {
      this.loadingFooter(this.busy === key)
    } else if (key !== 'turns' && this.pageFor(key).items.length) {
      Text(this.tr('已加载全部数据~')).width('100%').constraintSize({minHeight:32}).textAlign(TextAlign.Center)
        .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
    }
  }
  @Builder
  separator(thickness:number = 1) {
    Divider().strokeWidth(thickness).color($r('app.color.profile_separator'))
  }
  @Builder
  skeletonBar(length:number) {
    Row().width(length).constraintSize({maxWidth:'100%'}).height(12).borderRadius(6)
      .backgroundColor($r('app.color.profile_separator')).accessibilityLevel('no')
  }
  @Builder
  skeletonRows(widths:number[]) {
    ForEach(widths,(length:number,index:number) => {
      if (index > 0) { this.separator(.5) }
      Row() {
        Column({space:7}) {
          this.skeletonBar(length)
          this.skeletonBar(84)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        this.skeletonBar(54)
      }.width('100%').height(60)
    },(length:number) => String(length))
  }
  @Builder
  todayValue() {
    if (this.stats) {
      Text(this.tr('%@ 积分').replace('%@',credits(this.stats.todayCreditsUsed))+' · '+todayTokens(this.stats.todayTokensUsed)+' Tokens')
        .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
    } else if (this.waiting('stats')) {
      this.skeletonBar(132)
    } else { Text('—').fontColor($r('app.color.ink')) }
  }
  @State balanceWidth:number = 0;
  private balanceSize():number {
    if (this.balanceWidth <= 0) return 30;
    const ui = this.getUIContext();
    const value = this.balance ? credits(this.balance.totalCreditsRemaining) : this.initialBalance;
    const size = ui.getMeasureUtils().measureTextSize({textContent:value,fontSize:'30fp',fontWeight:FontWeight.Bold});
    const available = ui.vp2px(this.balanceWidth - (this.canUpgrade ? 8 : 0));
    return Math.max(17,Math.min(30,Math.floor(30 * available / Math.max(1,Number(size.width)))));
  }
  @Builder
  summaryCard() {
    Column({space:14}) {
      Row() {
        Column({space:6}) {
          Text(this.tr('可用积分')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
          Text(this.balance ? credits(this.balance.totalCreditsRemaining) : this.initialBalance)
            .id('usage-total-credits').fontSize(this.balanceSize()).lineHeight('38fp').fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          .onAreaChange((_old:Area,area:Area) => { this.balanceWidth = Number(area.width); })
        if (this.showTrial) {
          TrialEntry({english:this.language === 'en',compact:true,onOpen:this.onTrial})
            .constraintSize({maxWidth:'56%'})
        } else if (this.canUpgrade) {
          Button({type:ButtonType.Capsule,stateEffect:false}) {
            Text(this.tr('升级')).fontSize(14).lineHeight('20fp').fontWeight(600).fontColor($r('app.color.primary_action_text'))
          }.height('auto').constraintSize({minHeight:36}).padding({left:16,right:16,top:4,bottom:4})
            .backgroundColor($r('app.color.primary_action_surface')).onClick(this.onUpgrade)
        }
      }.width('100%')
      if (this.canUpgrade) {
        Row({space:8}) {
          Image($r('app.media.profile_sparkles')).width(14.175).height(14.175).colorFilter(iconTint($r('app.color.ink')))
          Text(this.tr('升级解锁更多积分与权益')).layoutWeight(1).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
          Image($r('app.media.profile_disclosure')).width(11.55).height(11.55).colorFilter(iconTint($r('app.color.profile_tertiary')))
        }.width('100%').constraintSize({minHeight:44}).padding({left:12,right:12}).borderRadius(12)
          .backgroundColor($r('app.color.profile_canvas')).accessibilityGroup(true).onClick(this.onUpgrade)
      }
      this.separator(.5)
      if (this.largeText()) {
        Column({space:4}) {
          Text(this.tr('今日用量')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
          this.todayValue()
        }.width('100%').alignItems(HorizontalAlign.Start)
      } else {
        Row() {
          Text(this.tr('今日用量')).layoutWeight(1).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
          this.todayValue()
        }.width('100%').constraintSize({minHeight:22})
      }
      this.error('stats')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(18).backgroundColor($r('app.color.surface')).borderRadius(18)
  }
  @Builder
  creditsCard() {
    Column() {
      Text(this.tr('积分明细')).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.history_neutral')).padding({top:14,bottom:10})
      this.separator()
      this.error('balance')
      if (this.balance) {
        ForEach(this.allCredits ? this.balance.creditItems : this.balance.creditItems.slice(0,3),(item:CreditItem,index:number) => {
          Row() {
            Column({space:4}) {
              Text(this.language === 'en' ? item.labelEn || item.label : item.label).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
              Text(item.expiresAt ? this.tr('%s 到期').replace('%s',item.expiresAt.slice(0,10)) : this.tr('无到期时间'))
                .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
            }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({top:12,bottom:12})
            Text(credits(item.creditsRemaining)).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          }.width('100%').constraintSize({minHeight:60})
          if (index+1 < this.balance!.creditItems.length || this.balance!.creditItems.length > 3) { this.separator(.5) }
        },(item:CreditItem,index:number) => index+'-'+JSON.stringify(item))
        if (!this.balance.creditItems.length) {
          Text(this.tr('暂无可用积分')).constraintSize({minHeight:60}).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        }
        if (this.balance.creditItems.length > 3) {
          Row({space:4}) {
            Text(this.allCredits ? (this.language === 'en' ? 'Show less' : '收起') : this.tr('展开全部 (%d)').replace('%d',String(this.balance.creditItems.length)))
              .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
            Image($r('app.media.profile_disclosure')).width(12.6).height(12.6).rotate({angle:this.allCredits ? -90 : 90})
              .colorFilter(iconTint($r('app.color.history_neutral')))
          }.width('100%').constraintSize({minHeight:44}).justifyContent(FlexAlign.Center).id('usage-credit-toggle')
            .accessibilityGroup(true).accessibilityDescription(this.tr(this.allCredits ? '已展开' : '已收起'))
            .onClick(() => { this.allCredits = !this.allCredits; })
        }
      } else if (this.waiting('balance')) {
        this.skeletonRows([116,92])
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({left:18,right:18}).backgroundColor($r('app.color.surface')).borderRadius(18)
  }
  @Builder
  titleVisibility() {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Image(this.hidden ? $r('app.media.usage_eye_hidden') : $r('app.media.usage_eye')).width(20).height(16)
        .colorFilter(iconTint($r('app.color.history_neutral')))
    }.width(48).height(48).padding(0).backgroundColor(Color.Transparent).id('usage-titles')
      .accessibilityText(this.tr(this.hidden ? '显示任务内容' : '隐藏任务内容')).onClick(() => {
        this.hidden = !this.hidden;
        analytics.record('usage_action',{operation:'toggle_titles',outcome:this.hidden ? 'hidden' : 'visible'});
      })
  }
  @Builder
  dateRange() {
    Row({space:4}) {
      Text(this.tr('近 7 天')).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.history_neutral'))
      Image($r('app.media.notice_info_circle')).width(12.6).height(12.6).colorFilter(iconTint($r('app.color.history_neutral')))
    }.id('usage-date-range').constraintSize({minHeight:48,minWidth:48}).justifyContent(FlexAlign.End)
      .accessibilityGroup(true).accessibilityDescription(this.tr('完整用量信息可前往网页版个人中心查看。')).onClick(() => this.showRange())
  }
  @Builder
  recordsHeader() {
    Column() {
      if (this.largeText()) {
        Column({space:8}) {
          Row() {
            Text(this.tr('用量详情')).fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink')).layoutWeight(1)
            this.titleVisibility()
          }.width('100%')
          this.dateRange()
        }.width('100%').alignItems(HorizontalAlign.End)
      } else {
        Row() {
          Text(this.tr('用量详情')).fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink')).flexShrink(1)
          this.titleVisibility()
          Blank()
          this.dateRange()
        }.width('100%')
      }
      this.separator(.5)
      this.error('records')
      if (!this.errors.includes('records') && !this.sessions.items.length && !this.legacy.items.length) {
        if (this.waiting('records') && !this.snapshot) {
          this.skeletonRows([156,128,142])
        } else {
          Text(this.tr('暂无消耗记录')).width('100%').constraintSize({minHeight:72}).textAlign(TextAlign.Center)
            .fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({top:6,bottom:6})
  }
  private recordTitle(row:UsageRow,session:boolean):string {
    if (this.hidden) return '****************';
    const title = session ? row.sessionTitle : row.userMessage;
    if (title?.trim()) return title;
    return session ? this.tr('会话 %s').replace('%s',(row.sessionId || '').slice(0,8)) : this.tr('模型调用');
  }
  private recordSubtitle(row:UsageRow,session:boolean):string {
    const time = usageTime(session ? row.lastRequestAt : row.createdAt);
    const detail = session ? this.tr('%d 次调用').replace('%d',String(row.requestCount)) : row.model || '—';
    return time + (this.largeText() ? '\n' : ' · ') + detail;
  }
  @Builder
  amount(row:UsageRow) {
    Text('−'+credits(row.displayCreditsUsed)).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
  }
  @Builder
  recordContent(row:UsageRow,session:boolean) {
    Column({space:7}) {
      Text(this.recordTitle(row,session)).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
        .maxLines(this.largeText() ? undefined : 2).textOverflow({overflow:TextOverflow.Ellipsis})
      if (session && this.source(row)) {
        Text(this.source(row)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
      }
      Text(this.recordSubtitle(row,session)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
      if (this.largeText()) { this.amount(row) }
    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    if (!this.largeText()) { this.amount(row) }
  }
  @Builder
  turnDetails() {
    Column({space:12}) {
      if (!this.turns.items.length && this.busy === 'turns') {
        Row() {
          ActivityIndicator()
        }.width('100%').height(24).justifyContent(FlexAlign.Center).accessibilityGroup(true).accessibilityText(this.tr('加载中…'))
      }
      ForEach(this.turns.items,(turn:UsageRow,index:number) => {
        if (index > 0) { this.separator() }
        Column({space:7}) {
          Row({space:12}) {
            Text(this.tr('第 %d 轮').replace('%d',String(index+1))).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
            Text(this.recordTitle(turn,false)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
              .layoutWeight(1).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis}).offset({y:this.hidden ? 3 : 0})
          }.width('100%')
          Text([(turn.models || []).join('、'),usageTime(turn.lastRequestAt),this.tr('%d 次调用').replace('%d',String(turn.requestCount))]
            .filter((part:string)=>part.length>0).join(' · ')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
          Text(this.tr('%@ 积分').replace('%@',credits(turn.displayCreditsUsed))).alignSelf(ItemAlign.End)
            .fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        }.width('100%').alignItems(HorizontalAlign.Start)
      },usageId)
      this.pageEnd('turns')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .backgroundColor($r('app.color.device_secondary_surface')).margin({bottom:10})
  }
  @Builder
  legacyRecords() {
    Column({space:14}) {
      Row() {
        Text(this.tr('未关联记录 · %d 条').replace('%d',String(this.legacy.total)))
          .layoutWeight(1).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        Image($r('app.media.reply_chevron_right')).width(16.8).height(16.8).rotate({angle:this.unlinked ? 90 : 0})
          .colorFilter(iconTint($r('app.color.ink')))
      }.width('100%').constraintSize({minHeight:48}).id('usage-legacy-toggle').accessibilityGroup(true)
        .accessibilityDescription(this.tr(this.unlinked ? '已展开' : '已收起')).onClick(() => {
          this.unlinked = !this.unlinked;
          analytics.record('usage_action',{operation:'toggle_legacy',outcome:this.unlinked ? 'expanded' : 'collapsed'});
        })
      if (this.unlinked) {
        ForEach(this.legacy.items,(row:UsageRow) => {
          Row({space:12}) {
            this.recordContent(row,false)
          }.width('100%').constraintSize({minHeight:58})
          Text(this.tr('输入 %s · 输出 %s Token').replace('%s',String(row.inputTokens || 0)).replace('%s',String(row.outputTokens || 0)))
            .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
          this.separator()
        },(row:UsageRow) => this.snapshot+'-'+usageId(row))
        this.pageEnd('legacy')
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({top:18,bottom:18})
  }
  @Builder
  recordsCard() {
    Column() {
      this.recordsHeader()
      ForEach(this.sessions.items,(row:UsageRow) => {
        Row({space:12}) {
          this.recordContent(row,true)
          Image($r('app.media.profile_disclosure')).width(13.65).height(13.65)
            .colorFilter(iconTint($r('app.color.supporting_icon'))).rotate({angle:this.expanded === row.sessionId ? 90 : 0})
            .animation({duration:240,curve:Curve.FastOutSlowIn})
        }.width('100%').id('usage-session-'+row.sessionId).accessibilityGroup(true).constraintSize({minHeight:58}).padding({top:10,bottom:10})
          .accessibilityDescription(this.tr(this.expanded === row.sessionId ? '已展开' : '已收起'))
          .onClick(() => {
            this.getUIContext().animateTo({duration:240,curve:Curve.FastOutSlowIn},() => this.toggleSession(row.sessionId || ''));
          })
        if (this.expanded === row.sessionId) { this.turnDetails() }
        this.separator()
      },(row:UsageRow) => this.snapshot+'-'+usageId(row))
      if (this.sessions.items.length || this.hasMore('sessions')) {
        Column() {
          this.pageEnd('sessions')
        }.width('100%').padding({top:6,bottom:6})
      }
      if (this.legacy.total) { this.legacyRecords() }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({left:18,right:18,bottom:12})
      .backgroundColor($r('app.color.surface')).borderRadius(18)
      .onAreaChange((_old:Area,area:Area) => {
        if (this.focusRecords && !this.focused && this.snapshot && !this.pending.length) {
          this.focused = true;
          this.scroller.scrollTo({xOffset:0,yOffset:Number(area.position.y)});
        }
      })
  }
  build() {
    Refresh({refreshing:$$this.refreshing,builder:refreshIndicator}) {
      Scroll(this.scroller) {
        Column({space:16}) {
          this.summaryCard()
          this.creditsCard()
          this.recordsCard()
        }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:28})
      }.width('100%').height('100%').align(Alignment.Top)
    }.width('100%').height('100%').onRefreshing(() => {
      analytics.record('usage_action',{operation:'refresh'});
      this.reload();
    })
  }
}
