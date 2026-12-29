import { common } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { connection as deviceNetwork } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { systemDateTime } from '@kit.BasicServicesKit';
import { SystemBarLayer } from '../model/AppTheme';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { Desktop, deviceName, deviceMetadata, readable, openable } from '../model/DesktopCatalog';
import { canCreate } from '../model/RemoteContinue';
import { readDesktopCatalog } from '../model/RemoteDesktopPages';
import { CatalogAgent, readAgentDirectory, usableAgent } from '../model/AgentCatalog';
import { InputConnection } from '../model/RemoteInputFile';
import { settingsRequest } from '../model/AgentSettingsRequest';
import { SettingsModel, settingsModels, SettingsRequest } from '../model/AgentSettings';
import { scheduleConnection, ScheduleDestination, ScheduleReceipts } from '../model/DesktopScheduleAccess';
import { ScheduleSupport, ScheduleAccess, ScheduleOperation, SchedulePage, SchedulePreview, ScheduleFailure,
  PendingOperation, PlanIntent, DesktopPlan, DesktopRun, DesktopResult, ScheduleRule, HistoryReference,
  scheduleBase, scheduleSupport, schedulePath, historyPath, validateHistory, canSchedule, runSchedule,
  planAction, desktopRule, scheduleIntent, checkedPreview } from '../model/DesktopSchedules';

function clock():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }
function wait(ms:number):Promise<void> { return new Promise<void>(resolve => setTimeout(resolve,ms)); }
interface FollowResult { sessionId:string; submitted:boolean }
interface Scope { request:SettingsRequest; check:()=>void; current:()=>boolean; conn:InputConnection }

@Entry
@Component
struct DesktopSchedules {
  @StorageProp('remoteInputConnection') @Watch('identityChanged') remote?:InputConnection = undefined;
  @StorageProp('businessConnection') @Watch('identityChanged') account?:InputConnection = undefined;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private pageBars = new SystemBarLayer();
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private text(zh:string,en:string):string { return this.language === 'en' ? en : zh; }
  private epoch:number = 0;
  private visible:boolean = false;
  private active:boolean = false;
  private timer:number = -1;
  private network?:deviceNetwork.NetConnection;
  private serverOffset:number = 0;
  private connection?:InputConnection;
  private store?:ScheduleReceipts;
  private selected:string = '';
  private followId:string = '';
  private scroller:Scroller = new Scroller();
  @State support:ScheduleSupport = {plans:false,results:false,follow:false};
  @State access?:ScheduleAccess = undefined;
  @State devices:Desktop[] = [];
  @State device?:Desktop = undefined;
  @State busy:boolean = false;
  @State status:string = '';
  @State problem:string = '';
  @State notice:string = '';
  @State pending:PendingOperation[] = [];
  @State filter:string = 'all';
  @State showResults:boolean = false;
  @State plans:DesktopPlan[] = [];
  @State next:string = '';
  @State plan?:DesktopPlan = undefined;
  @State runs:DesktopRun[] = [];
  @State moreRuns:string = '';
  @State results:DesktopResult[] = [];
  @State moreResults:string = '';
  @State result?:DesktopResult = undefined;
  @State question:string = '';
  @State agents:CatalogAgent[] = [];
  @State models:SettingsModel[] = [];
  @State editing:boolean = false;
  @State title:string = '';
  @State message:string = '';
  @State agent:string = '';
  @State model:string = '';
  @State enabled:boolean = true;
  @State kind:string = 'cron';
  @State expression:string = '';
  @State minutes:string = '';
  @State zone:string = '';
  @State at:string = '';
  @State timingChanged:boolean = false;
  @State intent?:PlanIntent = undefined;
  @State preview?:SchedulePreview = undefined;
  @State conflict?:DesktopPlan = undefined;

  private now():number { return clock()+this.serverOffset; }
  private control():boolean { return !!this.device && openable(this.device) && !!this.device.grant?.permissions.includes('sessions:control'); }
  private allowed(action:string,plan?:DesktopPlan):boolean {
    return canSchedule(this.access,action,this.control(),plan) &&
      (['list','get','runs'].includes(action) || !this.pending.some(p => p.scheduleId === plan?.scheduleId));
  }
  private closeEditor():void {
    this.editing = false; this.conflict = undefined; this.preview = undefined; this.intent = undefined;
    this.agents = []; this.models = []; this.title = ''; this.message = ''; this.agent = ''; this.model = '';
    this.expression = ''; this.minutes = ''; this.at = ''; this.zone = '';
  }
  private closeDetail():void {
    this.closeEditor();
    this.plan = undefined; this.runs = []; this.moreRuns = '';
    this.result = undefined; this.question = ''; this.followId = '';
  }
  private clear():void {
    this.epoch++; this.busy = false; this.status = ''; this.notice = ''; this.problem = '';
    this.closeDetail(); this.plans = []; this.next = ''; this.results = []; this.moreResults = '';
    this.pending = []; this.device = undefined; this.devices = []; this.access = undefined; this.store = undefined;
    this.support = {plans:false,results:false,follow:false};
    this.connection = undefined;
  }
  private background = ():void => {
    this.active = false;
    clearInterval(this.timer); this.clear();
    try { this.network?.unregister(() => {}); } catch (_) {}
    this.network = undefined;
  };
  private foreground = ():void => {
    if (!this.visible || this.active) return;
    this.active = true;
    this.reload(this.selected);
    this.timer = setInterval(() => this.verifyAccess(),30000);
    try {
      const net = deviceNetwork.createNetConnection();
      this.network = net;
      net.on('netLost',() => {
        if (this.active && this.network === net && !deviceNetwork.hasDefaultNetSync()) {
          this.clear(); this.problem = this.failure(47001);
        }
      });
      net.register(() => {});
    } catch (_) { /* Foreground access checks also invalidate disconnected pages. */ }
  };
  private identityChanged():void {
    if (scheduleConnection() !== this.connection) {
      this.clear(); this.selected = ''; this.showResults = false;
      if (this.active) this.problem = this.text('连接已改变，请刷新。','Connection changed. Refresh to continue.');
    }
  }
  aboutToAppear():void {
    const hub = this.host().getApplicationContext().eventHub;
    hub.on('lobsterBackground',this.background); hub.on('lobsterForeground',this.foreground);
  }
  aboutToDisappear():void {
    const hub = this.host().getApplicationContext().eventHub;
    hub.off('lobsterBackground',this.background); hub.off('lobsterForeground',this.foreground);
    this.background();
  }
  onPageShow():void {
    this.pageBars.page(this.host(),$r('app.color.drawer_canvas'));
    this.visible = true; this.foreground();
  }
  onPageHide():void {
    this.visible = false; this.background(); this.pageBars.hide();
  }
  private top():void { this.scroller.scrollEdge(Edge.Top); }

  private failure(code:number):string {
    if ([47002,47039,47305].includes(code)) return this.text('请检查账号，在电脑的「连接手机」中授权。','Check your account and authorize this phone on the computer.');
    if ([47301,47302,47303].includes(code)) return this.text('电脑上的设置或运行状态已改变，请重新核对。','The task or run changed. Review it again.');
    if (code === 47304) return this.text('预览不一致或已过期，请返回重新预览。','Preview changed or expired. Review again.');
    if (code === 47029 || code === 47042) return this.text('助手或模型不可用，请刷新并重选。','Agent or model unavailable. Refresh and select again.');
    if (code === 47012 || code === 47019) return this.text('请检查名称、指令和时间规则，确保修改有效。','Check the name, instructions and timing. Make at least one change.');
    if (code === 47307) return this.text('结果待核对，请勿重复提交。','Confirmation pending. Avoid submitting twice.');
    if (code === 47300 || code === 47306 || code === 47008) return this.text('记录不可用或已过期，请刷新。','Record expired or unavailable. Refresh to continue.');
    return this.text('暂时无法连接，请检查网络和电脑并刷新。','Check the connection and computer, then refresh.');
  }

  private async perform(work:(scope:Scope)=>Promise<void>):Promise<void> {
    if (this.busy || !this.active) return;
    const conn = this.connection;
    if (!conn || conn !== scheduleConnection()) { this.clear(); this.problem = this.failure(47039); return; }
    this.busy = true; this.problem = ''; this.notice = '';
    const epoch = this.epoch;
    const current = ():boolean => epoch === this.epoch && this.active && scheduleConnection() === conn;
    const check = ():void => { if (!current()) throw new ScheduleFailure(47039); };
    const scope:Scope = {conn,current,check,request:settingsRequest(conn,current)};
    try { await work(scope); }
    catch (error) {
      if (!current()) return;
      const code = (error as ScheduleFailure).code;
      if ([47002,47039,47305,401,40100,40101].includes(code)) this.clear();
      else if (!code || [47001,47003,47017].includes(code)) {
        this.closeDetail(); this.plans = []; this.results = []; this.access = undefined;
      }
      this.problem = this.failure(code);
    } finally {
      if (current()) { this.busy = false; this.status = ''; }
    }
  }
  private async verifyAccess():Promise<void> {
    const conn = this.connection, access = this.access, epoch = this.epoch;
    if (!conn || this.busy || !this.device || !this.active || conn !== scheduleConnection()) return;
    if (!this.plans.length && !this.plan && !this.editing && !this.intent && !this.results.length && !this.result && !this.pending.length) return;
    const current = ():boolean => this.epoch === epoch && scheduleConnection() === conn && this.active;
    try {
      const request = settingsRequest(conn,current);
      const support = scheduleSupport(await request(scheduleBase+'capabilities'),conn.headers);
      if (JSON.stringify(support) !== JSON.stringify(this.support)) throw new ScheduleFailure(47039);
      if (!access || !access.binding) {
        if (this.results.length || this.result) {
          const catalog = await readDesktopCatalog(request,()=>'',()=>true,async () => '{}');
          if (!catalog.items.some(d => d.deviceId === this.selected && readable(d) && d.remoteEnabled && !d.connectionBlockReason))
            throw new ScheduleFailure(47039);
        }
        return;
      }
      const fresh = JSON.parse(await request(schedulePath(this.selected)+'/capabilities')) as ScheduleAccess;
      if (!current()) return;
      if (!fresh.online || !fresh.supported || JSON.stringify(access.binding) !== JSON.stringify(fresh.binding))
        throw new ScheduleFailure(47305);
      this.access = fresh; this.serverOffset = Date.parse(fresh.serverTime)-clock();
    } catch (error) {
      if (current()) { this.clear(); this.problem = this.failure((error as ScheduleFailure).code); }
    }
  }
  private reload(device:string):void {
    this.clear(); this.selected = device; this.connection = scheduleConnection();
    this.perform(async (scope:Scope) => {
      const raw = await scope.request(scheduleBase+'capabilities');
      const support = scheduleSupport(raw,scope.conn.headers);
      if (!support.plans && !support.results) throw new ScheduleFailure(47039);
      const catalog = await readDesktopCatalog(scope.request,()=>'',()=>true,async () => raw);
      scope.check();
      this.support = support;
      this.devices = catalog.items.filter(d => readable(d) && d.remoteEnabled && !d.connectionBlockReason);
      const selected = device ? this.devices.find(d => d.deviceId === device) : this.devices.length === 1 ? this.devices[0] : undefined;
      if (!selected) {
        if (device || !this.devices.length) this.problem = this.failure(47305);
        return;
      }
      this.device = selected; this.selected = selected.deviceId;
      if (support.plans && openable(selected)) {
        try {
          const access = JSON.parse(await scope.request(schedulePath(this.selected)+'/capabilities')) as ScheduleAccess;
          scope.check();
          if (canSchedule(access,'list',false) && access.binding) {
            this.access = access; this.serverOffset = Date.parse(access.serverTime)-clock();
            this.store = new ScheduleReceipts(this.host(),scope.conn,this.selected,access.binding);
            this.pending = this.store.pending();
          }
        } catch (error) {
          if (!support.results || [47002,47039].includes((error as ScheduleFailure).code)) throw error as Error;
        }
      }
      scope.check();
      this.showResults = support.results && (!this.access || this.showResults);
      if (this.showResults) await this.history(scope);
      else if (this.access) await this.list(scope);
      if (this.access && this.control()) {
        const recent = this.pending.find(p => this.now()-p.issuedAt <= 86400000);
        if (recent) await this.checkPending(scope,recent);
      }
    });
  }
  private async execute(scope:Scope,op?:ScheduleOperation,pending?:PendingOperation):Promise<string> {
    const access = this.access, store = this.store;
    scope.check();
    if (!access || !store || !op && !pending) throw new ScheduleFailure(47305);
    const value:PendingOperation = pending || {id:util.generateRandomUUID(),type:op?.type || '',issuedAt:this.now(),scheduleId:op?.scheduleId};
    try {
      return await runSchedule(scope.request,scope.current,this.selected,access,this.control(),op,value,store,clock,wait,
        (status:string) => { if (scope.current()) this.status = status; });
    } finally {
      if (scope.current()) this.pending = store.pending();
    }
  }
  private async checkPending(scope:Scope,pending:PendingOperation):Promise<void> {
    await this.execute(scope,undefined,pending); scope.check();
    this.notice = this.applied(pending.type);
    if (!this.showResults) await this.list(scope);
  }
  private async list(scope:Scope,cursor?:string):Promise<void> {
    const page = JSON.parse(await this.execute(scope,{type:'list',stateFilter:this.filter,cursor})) as SchedulePage<DesktopPlan>;
    scope.check();
    if (!Array.isArray(page.items) || page.items.length > 50) throw new ScheduleFailure(47300);
    this.plans = cursor ? this.plans.concat(page.items.filter(i => !this.plans.some(p => p.scheduleId === i.scheduleId))) : page.items;
    this.next = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : '';
  }
  private async get(scope:Scope,id:string):Promise<DesktopPlan> {
    const plan = JSON.parse(await this.execute(scope,{type:'get',scheduleId:id})) as DesktopPlan;
    scope.check();
    if (plan.scheduleId !== id || !plan.revision) throw new ScheduleFailure(47300);
    return plan;
  }
  private async openPlan(scope:Scope,item:DesktopPlan):Promise<void> {
    if (!this.allowed('get',item)) throw new ScheduleFailure(47305);
    const plan = await this.get(scope,item.scheduleId); scope.check();
    this.plan = plan; this.top();
    if (this.allowed('runs',plan)) await this.loadRuns(scope);
  }
  private async loadRuns(scope:Scope,cursor?:string):Promise<void> {
    const page = JSON.parse(await this.execute(scope,{type:'runs',scheduleId:this.plan?.scheduleId,cursor})) as SchedulePage<DesktopRun>;
    scope.check();
    if (!Array.isArray(page.items) || page.items.length > 50) throw new ScheduleFailure(47300);
    this.runs = cursor ? this.runs.concat(page.items.filter(i => !this.runs.some(p => p.runId === i.runId))) : page.items;
    this.moreRuns = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : '';
  }
  private async history(scope:Scope,cursor?:string,reference?:HistoryReference):Promise<void> {
    if (!this.support.results || (reference && !this.support.plans)) throw new ScheduleFailure(47305);
    const raw = await scope.request(historyPath(this.selected,cursor,reference)); scope.check();
    if (reference) {
      const item = JSON.parse(raw) as DesktopResult;
      if (!validateHistory(item,reference)) throw new ScheduleFailure(47300);
      this.showResult(item);
      if (item.revision !== reference.revision) this.notice = this.text('同步结果已更新。','Synced result updated.');
      return;
    }
    const page = JSON.parse(raw) as SchedulePage<DesktopResult>;
    if (!Array.isArray(page.items) || page.items.length > 8 || !page.items.every(i => validateHistory(i))) throw new ScheduleFailure(47300);
    this.results = cursor ? this.results.concat(page.items.filter(i => !this.results.some(p => p.id === i.id))) : page.items;
    this.moreResults = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : '';
  }
  private showResult(item:DesktopResult):void {
    this.result = item; this.question = ''; this.followId = ''; this.top();
  }
  private canAsk(item:DesktopResult):boolean {
    return this.support.follow && canCreate(this.device) && !!item.canFollowUp && !!item.answer?.trim() &&
      item.status === 'success' && !item.sessionId;
  }
  private async follow(scope:Scope,item:DesktopResult):Promise<void> {
    let session = item.sessionId;
    if (!session) {
      if (!this.canAsk(item) || !this.question.trim() || this.question.length > 4000) throw new ScheduleFailure(47019);
      if (!this.followId) this.followId = util.generateRandomUUID();
      const answer = JSON.parse(await scope.request(scheduleBase+'automation-history/follow-up',
        JSON.stringify({id:item.id,deviceId:this.selected,revision:item.revision,requestId:this.followId,text:this.question}))) as FollowResult;
      scope.check();
      session = answer.sessionId;
      if (!answer.submitted) {
        item.sessionId = session;
        this.notice = this.text('已有追问会话，本次未发送。','A conversation already exists. Your question was not sent.');
        return;
      }
    }
    if (!session || !/^[0-9a-f-]{36}$/i.test(session)) throw new ScheduleFailure(47300);
    const destination:ScheduleDestination = {owner:scope.conn.owner,origin:scope.conn.origin,device:this.selected,session};
    AppStorage.setOrCreate('scheduleDestination',destination);
    router.back();
  }
  private async directories(scope:Scope):Promise<void> {
    const directory = await readAgentDirectory(scope.request,this.selected);
    const models = await settingsModels(scope.request,this.selected); scope.check();
    this.agents = directory.items.filter(usableAgent);
    this.models = models.filter(m => m.available);
    if (!this.plan && !this.agent) this.agent = this.agents.find(a => a.agentId === directory.defaultAgentId)?.agentId || this.agents[0]?.agentId || '';
  }
  private setRule(rule?:ScheduleRule):void {
    this.kind = rule?.kind || 'cron';
    this.expression = rule?.expr || '0 9 * * 1-5';
    this.zone = rule?.tz || this.access?.timeZone || '';
    this.minutes = String((rule?.everyMs || 3600000)/60000);
    this.at = rule?.at || new Date(rule?.anchorMs ?? (Math.ceil(this.now()/60000)+60)*60000).toISOString();
    this.timingChanged = !this.plan;
  }
  private async edit(scope:Scope):Promise<void> {
    const p = this.plan;
    if (!this.allowed(p ? 'update' : 'create',p)) throw new ScheduleFailure(47305);
    await this.directories(scope); scope.check();
    this.title = p?.name || ''; this.message = p?.message || ''; this.model = p?.model?.modelRef || '';
    this.enabled = p?.enabled ?? true; this.setRule(p?.schedule);
    this.editing = true; this.top();
  }
  private draft():PlanIntent {
    const model = this.models.find(m => m.modelRef === this.model);
    if (this.model && !model) throw new ScheduleFailure(47042);
    const rule = this.timingChanged ? desktopRule(this.kind,this.expression,this.zone.trim(),this.at,this.minutes,this.now()) : undefined;
    return scheduleIntent(this.plan,this.title,this.message,this.enabled,this.agents.find(a => a.agentId === this.agent),model,rule);
  }
  private async prepare(scope:Scope,action:string):Promise<void> {
    const p = this.plan;
    if (!this.allowed(action,p)) throw new ScheduleFailure(47305);
    const intent = this.editing ? this.draft() : planAction(p!,action);
    if (['resume','update','create','runNow'].includes(action)) {
      const result = JSON.parse(await this.execute(scope,{type:'preview',intent})) as SchedulePreview;
      scope.check();
      this.preview = checkedPreview(intent,result,this.now(),p);
    }
    this.intent = intent; this.top();
  }
  private applied(type:string):string {
    if (type === 'stopRun') return this.text('正在停止本次运行…','Stopping this run…');
    if (type === 'runNow') return this.text('已登记启动，请检查执行记录。','Start requested. Check run history.');
    if (type === 'delete') return this.text('电脑已删除计划。','Task deleted on the computer.');
    return this.text('已保存到电脑。','Saved on the computer.');
  }
  private async save(scope:Scope,intent:PlanIntent):Promise<void> {
    const action = intent.type === 'setEnabled' ? intent.enabled ? 'resume' : 'pause' : intent.type;
    if (!this.allowed(action,this.plan)) throw new ScheduleFailure(47305);
    const op:ScheduleOperation = intent;
    if (['resume','update','create','runNow'].includes(action)) {
      if (!this.preview) throw new ScheduleFailure(47304);
      op.previewId = checkedPreview(intent,this.preview,this.now(),this.plan).previewId;
    }
    this.intent = undefined; this.preview = undefined;
    try { await this.execute(scope,op); }
    finally {
      if (scope.current() && this.pending.some(p => p.scheduleId === op.scheduleId)) this.closeDetail();
    }
    scope.check();
    this.closeDetail(); this.notice = this.applied(intent.type);
    await this.list(scope);
  }
  private review(action:string,confirm?:PlanIntent):void {
    this.perform(async (scope:Scope) => {
      try {
        if (confirm) await this.save(scope,confirm);
        else await this.prepare(scope,action);
      } catch (error) {
        scope.check();
        const code = (error as ScheduleFailure).code;
        if ([47301,47302,47303].includes(code) && this.plan) {
          const fresh = await this.get(scope,this.plan.scheduleId); scope.check();
          if (this.editing && this.allowed('update',fresh)) this.conflict = fresh;
          else { this.closeDetail(); this.plan = fresh; if (this.allowed('runs',fresh)) await this.loadRuns(scope); }
          this.top();
        }
        if (this.editing && [47029,47042].includes(code)) await this.directories(scope);
        throw error as Error;
      }
    });
  }
  private switchTab(results:boolean):void {
    this.closeDetail(); this.showResults = results;
    this.results = []; this.moreResults = ''; this.plans = []; this.next = '';
    if (results) this.perform(s => this.history(s)); else this.perform(s => this.list(s));
  }
  private back():void {
    if (this.busy) { this.background(); router.back(); return; }
    if (this.intent) { this.intent = undefined; this.preview = undefined; }
    else if (this.editing) this.closeEditor();
    else if (this.result) { this.result = undefined; this.question = ''; this.followId = ''; }
    else if (this.plan) this.closeDetail();
    else { router.back(); return; }
    this.problem = ''; this.notice = ''; this.top();
  }
  onBackPress():boolean { this.back(); return true; }

  private stamp(at?:string,zone?:string):string {
    if (!at) return '—';
    const value = new Date(at);
    try {
      const local = value.toLocaleString();
      if (!zone) return local;
      const desktop = new Intl.DateTimeFormat(this.language,{year:'numeric',month:'2-digit',day:'2-digit',
        hour:'2-digit',minute:'2-digit',timeZone:zone,timeZoneName:'short'}).format(value);
      return desktop + '\n' + this.text('手机时间 ','Phone ') + local;
    } catch { return at; }
  }
  private ruleLabel(rule?:ScheduleRule):string {
    if (!rule) return this.text('请在电脑查看','View on computer');
    if (rule.kind === 'cron') return (rule.expr || '')+' · '+(rule.tz || this.text('跟随电脑','Computer time'));
    if (rule.kind === 'every') return this.text('每 ','Every ')+String((rule.everyMs || 0)/60000)+
      this.text(' 分钟',' min')+' · '+this.stamp(new Date(rule.anchorMs || 0).toISOString());
    return this.text('仅一次 · ','Once · ')+this.stamp(rule.at);
  }
  private label(value:string):string {
    const zh:Record<string,string> = {all:'全部',enabled:'已启用',paused:'已暂停',ended:'已结束',success:'成功',ok:'成功',
      error:'失败',failed:'失败',stopped:'已停止',running:'运行中',skipped:'已跳过',stopRun:'停止本次',update:'编辑',
      pause:'暂停',resume:'恢复',delete:'删除',runNow:'立即运行',create:'新建定时任务',cron:'按日历',at:'仅一次',every:'固定间隔'};
    const en:Record<string,string> = {all:'All',enabled:'Enabled',paused:'Paused',ended:'Ended',success:'Succeeded',ok:'Succeeded',
      error:'Failed',failed:'Failed',stopped:'Stopped',running:'Running',skipped:'Skipped',stopRun:'Stop run',update:'Edit',
      pause:'Pause',resume:'Resume',delete:'Delete',runNow:'Run now',create:'New task',cron:'Calendar',at:'Once',every:'Interval'};
    return this.text(zh[value] || '待确认',en[value] || 'Unknown');
  }
  @Builder
  private caption(value:string) {
    Text(value).fontSize(13).lineHeight('19fp').fontColor($r('app.color.secondary'))
  }
  @Builder
  private heading(value:string) {
    Text(value).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
  }
  @Builder
  private action(value:string,click:()=>void,primary:boolean = false,enabled:boolean = true) {
    Button(value).fontSize(14).fontColor(primary ? $r('app.color.primary_action_text') : $r('app.color.ink'))
      .backgroundColor(primary ? $r('app.color.primary_action_surface') : $r('app.color.drawer_canvas'))
      .padding({left:14,right:14,top:10,bottom:10}).constraintSize({minHeight:42}).margin({right:5,bottom:5})
      .enabled(enabled && !this.busy).opacity(enabled ? 1 : 0.5).onClick(click)
  }
  @Builder
  private locations() {
    this.heading(this.text('我的电脑','My computers'))
    ForEach(this.devices,(d:Desktop) => {
      Column({space:6}) {
        this.heading(deviceName(d))
        this.caption(deviceMetadata(d)+' · '+(openable(d) ? this.text('在线 · 待确认权限','Online · Check access') : this.text('离线','Offline')))
      }.alignItems(HorizontalAlign.Start).padding(16).width('100%').borderRadius(16)
        .backgroundColor($r('app.color.surface')).onClick(() => { this.showResults = false; this.filter = 'all'; this.reload(d.deviceId); })
    },(d:Desktop) => d.deviceId)
  }
  @Builder
  private home() {
    Row() {
      if (this.allowed('list')) { this.action(this.text('任务','Tasks'),() => this.switchTab(false),!this.showResults) }
      if (this.support.results) { this.action(this.text('结果','Results'),() => this.switchTab(true),this.showResults) }
      Blank()
      if (!this.showResults && this.allowed('create')) { this.action(this.label('create'),() => this.perform(s => this.edit(s)),true) }
    }.width('100%')
    if (this.showResults) {
      ForEach(this.results,(item:DesktopResult) => {
        Column({space:8}) {
          this.heading(item.title)
          this.caption(this.stamp(item.occurredAt)+' · '+this.label(item.status))
          Text(item.answer || item.question).maxLines(3).textOverflow({overflow:TextOverflow.Ellipsis}).fontColor($r('app.color.ink'))
          if (item.deliveryFailed) { this.caption(this.text('投递失败','Delivery failed')) }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(16).backgroundColor($r('app.color.surface')).borderRadius(16)
          .onClick(() => this.showResult(item))
      },(item:DesktopResult) => item.id+item.revision)
      if (this.moreResults) { this.action(this.text('加载更多','Load more'),() => this.perform(s => this.history(s,this.moreResults))) }
      else if (!this.results.length && !this.busy && !this.problem) { this.caption(this.text('这台电脑还没有已同步结果。','No synced results from this computer yet.')) }
    } else if (this.allowed('list')) {
      Flex({wrap:FlexWrap.Wrap}) {
        ForEach(['all','enabled','paused','ended'],(tag:string) => {
          this.action(this.label(tag),() => {
            this.filter = tag; this.plans = []; this.next = ''; this.perform(s => this.list(s));
          },this.filter === tag)
        },(tag:string) => tag+this.filter)
      }
      ForEach(this.plans,(p:DesktopPlan) => {
        Column({space:7}) {
          this.heading(p.name)
          this.caption(this.label(p.scheduleState)+(p.runningRunId ? ' · '+this.label('running') : '')+' · '+(p.agentLabel || ''))
          this.caption(this.ruleLabel(p.schedule))
          if (p.enabled && p.nextRunAt) { this.caption(this.text('下次执行 ','Next ')+this.stamp(p.nextRunAt,p.timeZone)) }
          if (p.lastRunAt) { this.caption(this.text('上次执行 ','Last ')+this.stamp(p.lastRunAt)+' · '+this.label(p.lastStatus || '')) }
          if (p.lastDeliveryFailed) { this.caption(this.text('投递失败','Delivery failed')) }
          if (p.readOnlyReason) { this.caption(this.text('仅在电脑上编辑','Edit on the computer')) }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(16).backgroundColor($r('app.color.surface')).borderRadius(16)
          .onClick(() => this.perform(s => this.openPlan(s,p)))
      },(p:DesktopPlan) => p.scheduleId+p.revision+p.activityRevision)
      if (this.next) { this.action(this.text('加载更多','Load more'),() => this.perform(s => this.list(s,this.next))) }
      else if (!this.plans.length && !this.busy && !this.problem) { this.caption(this.text('这台电脑暂无符合条件的计划。','No matching tasks on this computer.')) }
    }
  }
  @Builder
  private detail(p:DesktopPlan) {
    this.heading(p.name)
    this.caption(this.label(p.scheduleState)+' · '+this.ruleLabel(p.schedule))
    this.caption((p.agentLabel || '')+' · '+(p.workspaceLabel || '')+' · '+(p.modelLabel || this.text('跟随助手','Agent default')))
    if (p.message && !p.readOnlyReason) { Text(p.message).fontSize(16).fontColor($r('app.color.ink')) }
    if (p.readOnlyReason) { this.caption(this.text('特殊配置，请在电脑查看和修改。','Special configuration. View and edit on the computer.')) }
    Flex({wrap:FlexWrap.Wrap}) {
      if (this.allowed('update',p)) { this.action(this.label('update'),() => this.perform(s => this.edit(s))) }
      ForEach(['pause','resume','runNow','stopRun','delete'],(action:string) => {
        if (this.allowed(action,p)) { this.action(this.label(action),() => this.review(action),action==='runNow') }
      },(action:string) => action+p.revision)
    }
    if (this.allowed('runs',p)) {
      this.heading(this.text('执行记录','Run history'))
      ForEach(this.runs,(r:DesktopRun) => {
        Column({space:7}) {
          this.heading(this.label(r.status)+' · '+this.stamp(r.startedAt))
          if (r.durationMs !== undefined && r.durationMs !== null) { this.caption(String(Math.round(r.durationMs/1000))+' s') }
          if (r.deliveryStatus === 'failed') { this.caption(this.text('投递失败','Delivery failed')) }
          if (r.historyRef && this.support.results) {
            this.action(this.text('查看本次结果','View this result'),() => this.perform(s => this.history(s,undefined,r.historyRef)))
          } else if (this.support.results) {
            this.caption(this.text('本次暂无可查看的同步结果。','No synced result available for this run.'))
          }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(16).backgroundColor($r('app.color.surface')).borderRadius(16)
      },(r:DesktopRun) => r.runId+r.status)
      if (this.moreRuns) { this.action(this.text('加载更多','Load more'),() => this.perform(s => this.loadRuns(s,this.moreRuns))) }
      else if (!this.runs.length && !this.busy && !this.problem) { this.caption(this.text('暂无执行记录。','No runs yet.')) }
    }
    if (this.support.results) { this.action(this.text('查看电脑全部结果','All results on computer'),() => this.switchTab(true)) }
  }
  @Builder
  private resultView(item:DesktopResult) {
    this.heading(item.title)
    this.caption(this.stamp(item.occurredAt)+' · '+this.label(item.status))
    if (item.partial) { this.caption(this.text('内容已截断','Partial result')) }
    if (item.deliveryFailed) { this.caption(this.text('投递失败','Delivery failed')) }
    if (item.question) { Text(item.question).fontColor($r('app.color.secondary')) }
    if (item.answer) { Text(item.answer).fontColor($r('app.color.ink')) }
    if (item.sessionId) {
      this.action(this.text('打开追问会话','Open conversation'),() => this.perform(s => this.follow(s,item)),true)
    } else if (this.canAsk(item)) {
      this.caption(this.text('发送到独立对话，不会修改定时计划。','Start a separate conversation. The schedule stays unchanged.'))
      TextArea({text:this.question,placeholder:this.text('基于本次结果提问','Ask about this result')}).height(100)
        .onChange((v:string) => { this.question = v; this.followId = ''; })
      this.action(this.text('发送追问','Send question'),() => this.perform(s => this.follow(s,item)),true,
        !!this.question.trim() && this.question.length <= 4000)
    }
  }
  @Builder
  private editor() {
    this.heading(this.plan ? this.label('update') : this.label('create'))
    if (this.conflict) {
      this.heading(this.text('电脑当前设置','Current computer settings'))
      this.caption(this.conflict.name+'\n'+(this.conflict.message || '')+'\n'+this.ruleLabel(this.conflict.schedule)+' · '+(this.conflict.modelLabel || ''))
      this.caption(this.text('下方保留你的输入，选择需要采用的电脑字段后再次预览。','Your edits are below. Choose computer fields to keep before reviewing again.'))
      Flex({wrap:FlexWrap.Wrap}) {
        this.action(this.text('用电脑名称','Use name'),() => { this.title = this.conflict?.name || ''; })
        this.action(this.text('用电脑指令','Use instructions'),() => { this.message = this.conflict?.message || ''; })
        this.action(this.text('用电脑规则','Use timing'),() => this.setRule(this.conflict?.schedule))
        this.action(this.text('用电脑模型','Use model'),() => { this.model = this.conflict?.model?.modelRef || ''; })
      }
      this.action(this.text('已核对，继续编辑','Apply comparison'),() => {
        this.plan = this.conflict; this.conflict = undefined; this.problem = '';
        if (!this.timingChanged) this.setRule(this.plan?.schedule);
      },true)
    }
    TextInput({text:this.title,placeholder:this.text('任务名称','Task name')}).onChange((v:string) => { this.title = v; })
    TextArea({text:this.message,placeholder:this.text('请描述要交给电脑的任务','Describe the task for your computer')}).height(130)
      .onChange((v:string) => { this.message = v; })
    this.caption(this.text('名称最多 100 个字符，指令最多 16 KiB。','Name up to 100 characters. Instructions up to 16 KiB.'))
    if (!this.plan) {
      this.heading(this.text('助手 · 默认工作区','Agent · default workspace'))
      Flex({wrap:FlexWrap.Wrap}) {
        ForEach(this.agents,(a:CatalogAgent) => {
          this.action(a.name,() => { this.agent = a.agentId; },this.agent === a.agentId)
        },(a:CatalogAgent) => a.agentId+a.version+this.agent)
      }
      if (!this.agents.length) { this.caption(this.text('请先在电脑启用助手和默认工作区。','Enable an agent and default workspace on the computer.')) }
    } else { this.caption((this.plan.agentLabel || '')+' · '+(this.plan.workspaceLabel || '')) }
    this.heading(this.text('模型','Model'))
    Flex({wrap:FlexWrap.Wrap}) {
      this.action(this.text('跟随助手','Agent default'),() => { this.model = ''; },!this.model)
      ForEach(this.models,(m:SettingsModel) => {
        this.action(m.displayName || m.modelId || this.text('可用模型','Available model'),() => { this.model = m.modelRef; },this.model === m.modelRef)
      },(m:SettingsModel) => m.modelRef+m.version+this.model)
    }
    this.action(this.text('刷新助手与模型','Refresh agents and models'),() => this.perform(s => this.directories(s)))
    this.heading(this.text('执行时间','Schedule'))
    Flex({wrap:FlexWrap.Wrap}) {
      ForEach(['cron','every','at'],(k:string) => {
        this.action(this.label(k),() => { this.kind = k; this.timingChanged = true; },this.kind === k)
      },(k:string) => k+this.kind)
    }
    if (this.kind === 'cron') {
      Flex({wrap:FlexWrap.Wrap}) {
        this.action(this.text('每小时','Hourly'),() => { this.expression = '0 * * * *'; this.timingChanged = true; })
        this.action(this.text('每天','Daily'),() => { this.expression = '0 9 * * *'; this.timingChanged = true; })
        this.action(this.text('工作日','Weekdays'),() => { this.expression = '0 9 * * 1-5'; this.timingChanged = true; })
        this.action(this.text('每月','Monthly'),() => { this.expression = '0 9 1 * *'; this.timingChanged = true; })
      }
      this.caption(this.text('五段 cron，依次为分、时、日、月、星期。星期可用 1,3,5，周日为 0。','Cron uses minute, hour, day, month and weekday. Use 1,3,5 for Mon, Wed, Fri and 0 for Sun.'))
      TextInput({text:this.expression}).onChange((v:string) => { this.expression = v; this.timingChanged = true; })
      this.caption(this.text('时区','Time zone'))
      TextInput({text:this.zone}).onChange((v:string) => { this.zone = v; this.timingChanged = true; })
    } else {
      if (this.kind === 'every') {
        this.caption(this.text('间隔分钟数，1 至 525600','Interval in minutes, 1–525600'))
        TextInput({text:this.minutes}).type(InputType.Number).onChange((v:string) => { this.minutes = v; this.timingChanged = true; })
      }
      this.caption(this.text('起始时间，请包含时区偏移，例如 2027-01-01T09:00:00+08:00','Start time with offset, e.g. 2027-01-01T09:00:00+08:00'))
      TextInput({text:this.at}).onChange((v:string) => { this.at = v; this.timingChanged = true; })
    }
    if (!this.plan) {
      Row() {
        this.action(this.text('保存并启用','Enable'),() => { this.enabled = true; },this.enabled)
        this.action(this.text('保存为暂停','Keep paused'),() => { this.enabled = false; },!this.enabled)
      }
    }
    this.action(this.text('下一步 · 电脑预览','Review on computer'),() => this.review(this.plan ? 'update' : 'create'),true,
      !this.conflict && !!this.title.trim() && !!this.message.trim())
  }
  @Builder
  private confirmation(intent:PlanIntent) {
    this.heading(this.title || this.plan?.name || '')
    if (this.preview) {
      this.caption((this.preview.agentLabel || '')+' · '+(this.preview.workspaceLabel || '')+' · '+(this.preview.modelLabel || ''))
      this.heading(this.ruleLabel(this.preview.schedule))
      this.caption(this.preview.enabled ? this.label('enabled') : this.label('paused'))
      if (intent.type === 'runNow') {
        this.caption(this.text('仅立即执行一次，保持计划启停状态。','Run once now, keeping the schedule status.'))
      } else {
        this.caption(this.preview.enabled ? this.text('预计执行时间','Upcoming runs') : this.text('恢复后预计','After resuming'))
        ForEach(this.preview.nextRunTimes,(time:string) => {
          this.heading(this.stamp(time,this.preview?.timeZone))
        },(time:string) => time)
      }
      this.caption(this.text('请保持电脑开机并运行应用。任务可能使用完整权限自动访问文件、调用工具并消耗积分。','Keep the computer on and the app running. Tasks may access files with full permissions, use tools and spend credits automatically.'))
    } else if (intent.type === 'delete') {
      this.heading(this.text('删除定时任务？','Delete task?'))
      this.caption(this.text('将删除这台电脑上的计划和运行记录，相关已同步结果也会按同步规则移除。会话和文件会保留。',
        'The task and run history will be deleted on this computer. Synced results will be removed according to sync rules. Conversations and files are kept.'))
    } else if (intent.type === 'stopRun') {
      this.caption(this.text('仅停止本次运行，不改变下次执行。','Stop only this run. Future runs stay unchanged.'))
    } else { this.caption(this.text('仅暂停后续执行，本次运行会继续。','Pause future runs. The current run continues.')) }
    Row() {
      this.action(this.text('取消','Cancel'),() => this.back())
      this.action(intent.type === 'create' || intent.type === 'update' ? this.text('确认保存','Save') :
        this.label(intent.type === 'setEnabled' ? intent.enabled ? 'resume' : 'pause' : intent.type),() => this.review('',intent),true)
    }
  }
  build() {
    Column() {
      Row({space:8}) {
        ProfileNavigationButton({label:this.text('返回','Back'),action:() => this.back()})
        Text(this.text('定时任务','Scheduled tasks')).fontSize(19).fontWeight(FontWeight.Medium).layoutWeight(1).fontColor($r('app.color.ink'))
        if (!this.editing && !this.intent) { this.action(this.text('刷新','Refresh'),() => this.reload(this.selected)) }
      }.width('100%').padding({top:8,left:8,right:8})
      if (this.device) {
        Row({space:10}) {
          Column({space:3}) {
            this.heading(deviceName(this.device))
            this.caption(deviceMetadata(this.device)+' · '+(!openable(this.device) ? this.text('离线','Offline') :
              this.access ? this.access.binding?.mode === 'manage' && this.control() ? this.text('可管理','Manage') : this.text('可查看','View') :
                this.text('仅结果','Results only')))
          }.alignItems(HorizontalAlign.Start).layoutWeight(1)
          if (!this.plan && !this.editing && !this.result && this.devices.length > 1) {
            this.action(this.text('切换电脑','Switch'),() => { this.reload(''); })
          }
        }.width('100%').padding({left:20,right:14,top:8,bottom:8})
      }
      if (this.problem) { Text(this.problem).fontColor($r('app.color.closure_danger')).fontSize(14).padding(12) }
      if (this.notice) { this.caption(this.notice) }
      if (this.busy) {
        Row({space:8}) {
          LoadingProgress().width(18).height(18)
          this.caption(this.status ? this.text('电脑正在处理…','Waiting for the computer…') : this.text('正在连接…','Connecting…'))
        }.padding(10)
      }
      Scroll(this.scroller) {
        Column({space:12}) {
          if (this.device && !this.busy && !this.access) {
            this.caption(this.text('查看或管理计划需电脑在线并在「连接手机」中单独授权。','To view or manage tasks, keep the computer online and grant schedule access under Connect phone.'))
          }
          if (this.intent) { this.confirmation(this.intent) }
          else if (this.editing) { this.editor() }
          else if (this.result) { this.resultView(this.result) }
          else if (this.plan) { this.detail(this.plan) }
          else if (this.device) {
            ForEach(this.pending,(item:PendingOperation) => {
              this.action(this.text('结果待核对 · 查询原回执','Pending · Check receipt'),() => this.perform(s => this.checkPending(s,item)))
            },(item:PendingOperation) => item.id)
            this.home()
          }
          else if (this.devices.length) { this.locations() }
        }.enabled(!this.busy).width('100%').alignItems(HorizontalAlign.Start).padding({left:20,right:20,top:10,bottom:36})
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.drawer_canvas'))
  }
}
