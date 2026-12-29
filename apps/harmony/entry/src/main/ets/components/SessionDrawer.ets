import { discoverSchedules, scheduleConnection } from '../model/DesktopScheduleAccess';
import { workspaceProfilePath, workspaceTeamId } from '../model/Workspace';
import json from '@ohos.util.json';
import { glassMenu } from './GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { localPreview } from '../auth/LocalPreview';
import { drawerAgents, supportsAgentHistory } from '../model/DrawerAgents';
import { DeletionCapabilities } from '../model/SessionDeletion';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { ActivityIndicator } from './ActivityIndicator';
import { CloudActivityWatch } from '../model/CloudActivityWatch';
import { playTapFeedback } from './CopyFeedback';
import { SystemBarLayer } from '../model/AppTheme';
import { accountService } from '../auth/provider';
import { forkIcon } from './ForkIcon';
import { AccountSummary, AccountPlan, planLabel, profileAvatar, profileName } from '../model/ProfileSummary';
import { InputConnection } from '../model/RemoteInputFile';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { DrawerRunningIndicator, drawerAttentionBadge, drawerFailureBadge } from './DrawerStatusBadges';
import { TaskSyncNotice } from './TaskSyncNotice';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { CloudTaskParams } from './CloudDetailContent';
import { LengthMetrics } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { cloudRead,CloudReadFailure } from '../model/CloudRequest';
import { cloudOperationMessage } from '../model/CloudFailure';
import { CloudAccess,cloudAccess,CloudTaskPages,SearchRow } from '../model/CloudTasks';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { cloudCommandJournal,activeCloudWrites } from '../model/CloudCommandStore';
import { sendCloudCommand } from '../model/CloudQuestions';
import { DrawerAgentDirectory } from './DrawerAgentDirectory';
import { DrawerAgent } from '../model/DrawerAgents';
import { AgentDirectory } from '../model/AgentCatalog';
import { desktopConnection } from '../model/AgentSettingsRequest';
import { SessionDeleteConfirmation, SessionActionItem } from './SessionActions';
import { attentionStatuses, executingStatuses, chronologicalDrawerRows, drawerPage, nextDrawerPages, DrawerPage, drawerPageSize, DrawerSection } from '../model/DrawerTimeline';
import { Desktop,DrawerFilter,DrawerFilterRow,drawerFilterRows,drawerChoices,drawerDeviceStatus,readable } from '../model/DesktopCatalog';
import { canCreate } from '../model/RemoteContinue';
import { LocalConversation } from '../model/Conversation';
@Component
export struct SessionDrawer {
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @Prop unreadDone:string[] = [];
  @Prop unreadFailed:string[] = [];
  @Prop @Watch('accountLabelChanged') accountLabel: string = '';
  @StorageProp('businessConnection') @Watch('drawerOwnerChanged') connection?:InputConnection = undefined;
  @State nickname:string = '';
  @State avatar:string = '';
  @State plan?:AccountPlan = undefined;
  @State teamName:string = '';
  private profileRevision:number = 0;
  private accountLabelChanged():void {
    this.teamName = '';
    this.nickname = ''; this.avatar = ''; this.plan = undefined;
    this.loadAccount();
  }
  @StorageProp('remoteInputConnection') @Watch('refreshSchedules') scheduleSource?:InputConnection = undefined;
  @State scheduleAvailable:boolean = false;
  private scheduleEpoch:number = 0;
  private async refreshSchedules():Promise<void> {
    const epoch = ++this.scheduleEpoch;
    const conn = scheduleConnection();
    this.scheduleAvailable = false;
    if (!conn || !this.active) return;
    const current = ():boolean => this.active && epoch === this.scheduleEpoch && scheduleConnection() === conn;
    try {
      const support = await discoverSchedules(conn,current);
      if (current()) this.scheduleAvailable = support.plans || support.results;
    } catch { /* An old or unavailable server does not provide a schedule entry. */ }
  }
  private drawerOwnerChanged():void {
    this.refreshSchedules();
    const conn = businessFormsConnection();
    if (conn && this.source && sameBusinessLogin(this.source,conn)) {
      this.source = conn;
      if (this.active) {
        this.loadAccount();
        if (this.access || this.failed) this.watchCloud();
        else if (!this.busy) this.load(false);
      }
      return;
    }
    this.nickname = ''; this.avatar = ''; this.plan = undefined; this.teamName = '';
    this.loadAccount();
    this.startCloud();
  }
  private async loadAccount():Promise<void> {
    const revision = ++this.profileRevision;
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (!this.active) return;
    const current = ():boolean => this.active && revision === this.profileRevision &&
      conn === AppStorage.get<InputConnection>('businessConnection');
    if (!conn) {
      const cached = await accountService.currentDisplay?.().catch(() => undefined);
      if (current() && cached && cached.name === this.accountLabel) {
        this.nickname = cached.name;
        this.avatar = profileAvatar(cached.avatarUrl);
      }
      return;
    }
    const native = await accountService.accountDisplay?.(conn.owner,conn.origin).catch(() => undefined);
    if (!current() || accountService.accountDisplay && !native) return;
    if (!this.nickname) this.nickname = native?.name || '';
    if (!this.avatar) this.avatar = profileAvatar(native?.avatarUrl);
    const request = historyRequest(conn);
    const teamId = workspaceTeamId(conn.owner);
    try {
      const summary = json.parse(await request(workspaceProfilePath(teamId)),undefined,
        {bigIntMode:json.BigIntMode.PARSE_AS_BIGINT}) as AccountSummary;
      if (!current()) return;
      if (teamId) {
        const team = summary.enterpriseContext;
        if (!team || String(team.enterpriseId) !== teamId) return;
        this.teamName = team.enterpriseName?.trim() || team.enterpriseCode || teamId;
      }
      const nickname = summary.nickname || '';
      const display = await accountService.accountDisplay?.(conn.owner,conn.origin,nickname).catch(() => undefined);
      if (!current() || accountService.accountDisplay && !display) return;
      this.nickname = display ? display.name : profileName(nickname);
      this.avatar = profileAvatar(summary.avatarUrl) || profileAvatar(display?.avatarUrl);
    } catch (_) {}
    if (!current()) return;
    try {
      if (teamId) return;
      const plan = JSON.parse(await request('/api/subscription')) as AccountPlan;
      if (current()) this.plan = plan;
    } catch (_) {}
  }
  private subtitle():string {
    if (workspaceTeamId(this.connection?.owner)) return this.teamName;
    if (!this.accountLabel) return this.tr('登录后同步任务');
    if (!this.plan) return '';
    const label = planLabel(this.plan,this.language);
    return label === '—' ? this.tr('查看套餐') : label;
  }
  private avatarSize():number { return Math.min(34,28 * (this.host()?.config?.fontSizeScale || 1)); }
  @Prop selectedCloudId:string = '';
  @Prop selectedId: string = '';
  @Prop @Watch('activityChanged') active: boolean = false;
  @State timeline: DrawerPage<SearchRow> = {sections:[],more:false};
  @Prop desktopBusy:boolean = false;
  @Prop @Watch('rebuild') desktopFailed:boolean = false;
  @Prop @Watch('rebuild') desktopMore:boolean = false;
  @Prop desktopCount:number = 0;
  desktopWindow:(device:string,agent:string,limit:number)=>void = () => {};
  loadMoreDesktop:()=>void = () => {};
  retryDesktop:()=>void = () => {};
  private visibleDesktop:SearchRow[] = [];
  private limit: number = drawerPageSize;
  private midnightTimer: number = -1;

  private activity = new CloudActivityWatch();
  private pages = new CloudTaskPages();
  private access?:CloudAccess;
  private scope:number = 0;
  private source?:InputConnection;
  private visible:boolean = false;
  private cloudRows:SearchRow[] = [];
  @State cloudLoaded:boolean = false;
  @State available:boolean = false;
  @State busy:boolean = false;
  @State failed:boolean = false;
  private retryMore:boolean = false;
  @State more:boolean = false;
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private current():boolean {
    const conn = businessFormsConnection();
    return this.visible && this.active && !!conn && !!this.source && sameBusinessLogin(this.source,conn);
  }
  private watchCloud():void {
    const current = businessFormsConnection();
    if (!current || !this.current()) return;
    this.activity.watch(current,this.access,() => this.busy,valid => this.load(false,valid));
  }
  private showRows():void {
    this.cloudRows = this.pages.rows;
    this.more = !!this.pages.cursor; this.rebuild();
  }
  private async load(more:boolean,activityCurrent?:()=>boolean):Promise<void> {
    const conn = businessFormsConnection();
    if (!conn || !this.current() || this.busy) return;
    const scope = this.scope;
    const pages = this.pages;
    this.busy = true;
    try {
      const read = cloudRead(conn);
      const access = this.access || cloudAccess(await read('capabilities',''));
      if (pages!==this.pages || scope!==this.scope || !this.current() || !access) return;
      this.access = access; this.available = true;
      this.watchCloud();
      if (activityCurrent || (!more && this.cloudLoaded && access.activityNotifications)) {
        await pages.refresh(read,access,activityCurrent || (() => pages===this.pages && this.current()));
      } else await pages.load(read,access,more);
      if (activityCurrent && !activityCurrent()) return;
      if (pages===this.pages && scope===this.scope && this.current()) { this.cloudLoaded = true; this.failed = false; this.showRows(); }
    } catch (e) {
      if (pages===this.pages && scope===this.scope && this.current() && (!activityCurrent || activityCurrent())) {
        this.failed = true;
        this.retryMore = more && !(e instanceof CloudReadFailure && e.status===410);
        if (more && !this.retryMore) pages.cursor = '';
        this.more = !!pages.cursor;
        // No activity socket exists when the initial capabilities read failed.
        if (!this.access) this.watchCloud();
        this.rebuild();
      }
    }
    finally { if (pages===this.pages && scope===this.scope) this.busy = false; }
  }
  private startCloud():void {
    this.visible = true;
    const conn = businessFormsConnection();
    const changed = this.source && conn ? !sameBusinessLogin(this.source,conn) : this.source !== conn;
    this.source = conn;
    if (changed) {
      this.scope++;
      this.activity.stop();
      this.dismissDeletion();
      this.pages = new CloudTaskPages(); this.cloudRows = []; this.access = undefined; this.cloudLoaded = false; this.available = false;
      this.expandedByFilter.clear(); this.lastFilter = '';
      this.agentDeviceId = ''; this.browsingAgent = ''; this.filter = {source:'all',deviceId:'',label:'全部'}; this.limit = drawerPageSize;
      this.more = false; this.failed = false; this.busy = false; this.retryMore = false; this.rebuild();
    }
    if (!this.active) return;
    // Reopening during a pending page read must also restore the subscription.
    if (this.busy && conn && this.access) {
      this.watchCloud();
    } else this.load(false);
  }

  private async remove(row:SearchRow):Promise<void> {
    const conn = businessFormsConnection(), access = this.access;
    if (!conn || !access || !this.current()) return;
    const scope = this.scope;
    const pages = this.pages;
    const hub = this.host().getApplicationContext().eventHub;
    const key = JSON.stringify([conn.origin,conn.owner,access.environment]);
    const read = cloudRead(conn);
    if (activeCloudWrites.has(key)) {
      this.getUIContext().getPromptAction().showToast({message:this.tr('暂时无法完成操作，请稍后重试')}); return;
    }
    activeCloudWrites.add(key);
    try {
      await pages.checkDeletion(row,read,access);
      if (pages!==this.pages || this.scope!==scope || !this.current() || !row.version) return;
      const ok = await sendCloudCommand({kind:'delete',task:row.id,version:row.version,command:util.generateRandomUUID()},
        cloudCommandJournal(this.host(),key),(path,body) => read(path,access.environment,body),
        e => e instanceof CloudReadFailure ? e.status : 0,id => {
          hub.emit('cloudTaskRetired',conn.origin,conn.owner,access.environment,id);
        },analytics.begin('conversation_action',{operation:'delete',page:'cloud_conversation'}));
      if (!ok) throw new Error('上次操作已确认，请刷新后重试');
    } catch (e) {
      if (this.scope===scope && this.current()) this.getUIContext().getPromptAction().showToast({message:this.tr(
        e instanceof CloudReadFailure && e.code===48016 ? '任务仍在运行，请稍后再试。' : cloudOperationMessage(e as Error))});
    } finally { activeCloudWrites.delete(key); if (this.current()) await this.load(false); }
  }
  private deleteDialog?:CustomDialogController;
  private cloudDeleteReason(row:SearchRow):string {
    const conn = businessFormsConnection();
    if (!conn || !this.access || activeCloudWrites.has(JSON.stringify([conn.origin,conn.owner,this.access.environment]))) {
      return '暂时无法完成操作，请稍后重试';
    }
    return this.pages.deletionReason(row);
  }
  private confirmCloudDeletion(row:SearchRow):void {
    if (!this.current() || this.cloudDeleteReason(row)) return;
    const pages = this.pages;
    const dialogBars = new SystemBarLayer();
    this.deleteDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:SessionDeleteConfirmation({bars:dialogBars,message:'删除后将无法再查看这个云端任务的聊天记录',
        confirm:() => { if (this.current() && this.pages === pages) this.remove(row); }}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.deleteDialog.open();
  }
  private onRetired = (origin:string,owner:string,environment:string,id:string):void => {
    const conn = businessFormsConnection();
    if (!conn || origin !== conn.origin || owner !== conn.owner || environment !== this.access?.environment) return;
    this.pages.retire(id);
    this.showRows();
  };

  private sourceTint(row:SearchRow):ResourceColor {
    // ColorFilter captures resolved channels. Read the theme so mounted
    // icons are recomputed when the appearance changes.
    if (this.dark) return this.isSelected(row) ? $r('app.color.ink') : $r('app.color.supporting_icon');
    return this.isSelected(row) ? $r('app.color.profile_secondary') : $r('app.color.profile_tertiary');
  }
  private isSelected(row:SearchRow):boolean { return row.id === (row.cloud ? this.selectedCloudId : this.selectedId); }
  @Builder
  taskRowContent(row:SearchRow) {
    Row({space:12}) {
      if (this.available && this.devices.some(readable) && this.filter.source === 'all' && !this.browsingAgent) {
        Image(row.cloud ? $r('app.media.search_cloud') : $r('app.media.drawer_computer')).width(12.5).height(12.5)
          .colorFilter(iconTint(this.sourceTint(row)))
          .accessibilityText(this.tr(row.cloud ? '云端' : '电脑'))
      }
      if (row.isForked) { forkIcon(this.language) }
      Text(row.title || this.tr('未命名会话')).layoutWeight(1).fontSize(16).lineHeight('20fp')
        .fontColor($r('app.color.ink')).maxLines((this.host()?.config?.fontSizeScale ?? 1) >= 1.5 ? undefined : 1)
        .textOverflow({overflow:TextOverflow.Ellipsis}).textAlign(TextAlign.Start)
      if (attentionStatuses.includes(row.runStatus || '')) {
        drawerAttentionBadge(this.tr('待确认'))
      } else if (executingStatuses.includes(row.runStatus || '') || row.cloud && ['preparing','persisting'].includes(row.runStatus || '')) {
        if (this.active) { DrawerRunningIndicator({label:this.tr('执行中')}) }
        else { Image($r('app.media.drawer_task_arc')).width(15).height(15).colorFilter(iconTint($r('app.color.ink'))) }
      } else if (!row.cloud && this.unreadFailed.includes(row.id)) {
        drawerFailureBadge(this.tr('执行失败'))
      } else if (!row.cloud && this.unreadDone.includes(row.id)) {
        Circle().width(8).height(8).foregroundColor($r('app.color.unread_done')).accessibilityText(this.tr('已完成，未查看'))
      }
    }.width('100%').padding({left:10,right:10,top:4,bottom:4})
  }

  @Builder
  taskRow(row:SearchRow) {
    SessionActionItem({
      controlId:(row.cloud ? 'drawer-cloud-' : 'drawer-task-')+row.id,selected:this.isSelected(row),
      reason:row.cloud ? this.cloudDeleteReason(row) : this.deleteReason(row),
      remove:() => { if (row.cloud) this.confirmCloudDeletion(row); else this.onDelete(row); },
      open:() => {
        if (!row.cloud) {
          if (!this.isSelected(row)) playTapFeedback('primary');
          this.onSelect(row.id);
          return;
        }
        const conn = businessFormsConnection();
        if (!this.current() || !conn || !this.access) return;
        if (!this.isSelected(row)) playTapFeedback('primary');
        this.onCloudOpen({id:row.id,title:row.title,composerWhileLoading:row.composerWhileLoading,owner:conn.owner,origin:conn.origin,environment:this.access.environment});
      }
    }) { this.taskRowContent(row) }
  }
  @Prop @Watch('devicesChanged') devices:Desktop[] = [];
  @State filter:DrawerFilter = {source:'all',deviceId:'',label:'全部'};
  agentHome:(device:string,id:string,fresh:boolean,current:()=>boolean)=>void = () => {};
  @Prop server?:DeletionCapabilities = undefined;
  @Prop directories:Map<string,AgentDirectory> = new Map();
  onDirectory:(device:string,catalog:AgentDirectory)=>void = () => {};
  allHome:()=>void = () => {};
  @Prop homeDevice:string = '';
  @State agentDeviceId:string = '';
  @State browsingAgent:string = '';
  @State browsingLabel:string = '';
  @State browsingCanCreate:boolean = false;
  private agentMulti:boolean = false;
  private agentDevice():Desktop|undefined {
    const items = this.devices.filter(readable);
    return items.find(d => d.deviceId===this.filter.deviceId) || items.find(d => d.deviceId===this.agentDeviceId) ||
      items.find(d => d.deviceId===this.homeDevice) || items.find(canCreate) || items.find(d => d.connectionStatus==='online') || items[0];
  }
  private navigateAgent(device:string,id:string,fresh:boolean):void {
    const selected = this.browsingAgent, source = this.filter.source, filterDevice = this.filter.deviceId;
    this.agentHome(device,id,fresh,() => this.active && this.agentDevice()?.deviceId===device &&
      selected===this.browsingAgent && source===this.filter.source && filterDevice===this.filter.deviceId);
  }
  @Builder
  directory() {
    Column() {
      ForEach(this.agentDevice() ? [this.agentDevice()!] : [],(d:Desktop) => {
        DrawerAgentDirectory({device:this.agentDevice()!,catalog:this.directories.get(d.deviceId),
          multi:supportsAgentHistory(this.agentDevice(),this.server,this.directories.get(d.deviceId)),onDirectory:this.onDirectory,header:this.filterHeader.bind(this),selectionChanged:(device:string,id:string,label:string,canCreate:boolean,multi:boolean) => {
          if (device!==this.agentDeviceId || id!==this.browsingAgent) return;
          this.browsingLabel = label; this.browsingCanCreate = canCreate;
          if (this.agentMulti!==multi) { this.agentMulti = multi; this.rebuild(); }
        },home:(id:string,fresh:boolean) => this.navigateAgent(d.deviceId,id,fresh),
          cloudAttention:this.filter.source==='all' && this.cloudRows.some(row => attentionStatuses.includes(row.runStatus || '')),
          all:() => { if (this.browsingAgent) { this.browsingAgent = ''; this.limit = drawerPageSize; this.rebuild(); } else this.allHome(); },sessions:this.sessions,unreadDone:this.unreadDone,unreadFailed:this.unreadFailed,selected:this.browsingAgent,choose:(a:DrawerAgent,multi:boolean) => {
          this.agentDeviceId = d.deviceId; this.browsingAgent = a.id; this.browsingLabel = a.name; this.browsingCanCreate = false; this.agentMulti = multi;
          this.limit = drawerPageSize; this.rebuild();
        }})
      },(d:Desktop) => JSON.stringify([d.deviceId,desktopConnection()?.origin,desktopConnection()?.owner]))
    }.width('100%')
  }
  private choices():DrawerFilter[] { return drawerChoices(this.devices,this.available); }
  private devicesChanged():void {
    if (this.browsingAgent && !this.devices.some(d => d.deviceId===this.agentDeviceId && readable(d))) {
      this.browsingAgent = ''; this.browsingCanCreate = false;
    }
    // Losing one of several computers does not change a desktop-only filter to all sources.
    const singleComputer = this.filter.source==='desktop' && !this.filter.deviceId && this.devices.filter(readable).length===1;
    const choice:DrawerFilter|undefined = singleComputer ? {source:'desktop',deviceId:'',label:'电脑'} :
      this.choices().find(c => c.source===this.filter.source && c.deviceId===this.filter.deviceId);
    if (this.filter.source!=='all' && !choice) {
      this.selectFilter({source:'all',deviceId:'',label:'全部'}); return;
    }
    if (choice && choice.label!==this.filter.label) this.filter = choice;
    this.rebuild();
  }
  private selectFilter(option:DrawerFilter):void {
    const choice:DrawerFilter = !this.available && option.source === 'desktop' && !option.deviceId
      ? {source:'all',deviceId:'',label:'全部'} : option;
    if (!this.browsingAgent && this.filter.source===choice.source && this.filter.deviceId===choice.deviceId) return;
    // Returning to all sources keeps the last computer's Agent directory.
    if (choice.deviceId) this.agentDeviceId = choice.deviceId;
    this.browsingAgent = ''; this.filter = choice; this.limit = drawerPageSize; this.rebuild();
  }
  private listBusy():boolean {
    return !this.browsingAgent && this.filter.source!=='desktop' && this.busy || this.filter.source!=='cloud' && this.desktopBusy;
  }
  private cloudMore():boolean { return !this.browsingAgent && this.filter.source!=='desktop' && this.more; }
  private partialList():boolean {
    return !this.browsingAgent && this.filter.source==='all' && this.timeline.sections.length>0;
  }
  private canPageCloud():boolean {
    return this.cloudMore() && !(this.partialList() && this.failed);
  }
  private cloudError():boolean { return !this.browsingAgent && this.filter.source!=='desktop' && this.failed; }
  private desktopError():boolean { return this.filter.source!=='cloud' && this.desktopFailed; }

  @Builder
  filterIcon(row:DrawerFilterRow) {
    Stack({alignContent:Alignment.TopEnd}) {
      Stack() {
        Image(row.choice.source==='all' ? $r('app.media.drawer_stack') :
          row.choice.source==='cloud' ? $r('app.media.search_cloud') : $r('app.media.drawer_computer'))
          .width(row.choice.source==='all' ? 13 : 13.5).aspectRatio(1)
          .colorFilter(iconTint(row.selected ? $r('app.color.ink') : $r('app.color.secondary')))
      }.width(18).height(18)
      if (row.online !== undefined) {
        Row().width(7).height(7).backgroundColor(row.online ? $r('app.color.cloud_online') : $r('app.color.profile_tertiary'))
          .border({width:1.5,radius:3.5,color:row.selected ? $r('app.color.drawer_selected') : $r('app.color.surface')})
      }
    }.width(18).height(18).accessibilityLevel('no')
  }
  @Builder
  filterMenu() {
    Menu() {
      ForEach(drawerFilterRows(this.devices,this.available,this.filter),(row:DrawerFilterRow) => {
        MenuItem() {
          Column() {
            if (row.divider) {
              Divider().strokeWidth(0.5).color($r('app.color.border')).margin({top:3,bottom:3})
            }
            Row({space:8}) {
              this.filterIcon(row)
              Text(row.choice.deviceId && row.multiple ? row.choice.label : this.tr(row.choice.label))
                .fontColor($r('app.color.ink')).fontSize(14).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
              if (row.selected) {
                Image($r('app.media.device_check')).width(12).height(12).colorFilter(iconTint($r('app.color.ink')))
              }
            }.width('100%').padding({left:10,right:10}).constraintSize({minHeight:(this.host()?.config?.fontSizeScale || 1) >= 1.5 ? 44 : 38})
              .borderRadius(10).backgroundColor(row.selected ? $r('app.color.drawer_selected') : Color.Transparent)
          }.width('100%').padding({top:1,bottom:1,left:2,right:2})
        }.id('drawer-filter-'+row.choice.source+'-'+row.choice.deviceId).accessibilitySelected(row.selected).onClick(() => {
          if (!row.selected) playTapFeedback();
          this.selectFilter(row.choice);
        })
      },(row:DrawerFilterRow) => JSON.stringify(row))
    }.width(this.devices.filter(readable).length > 1 ? 196 : 152)
      .attributeModifier(glassMenu)
      .onAppear(() => { this.filterMenuOpen = true; playTapFeedback(); })
      .onDisAppear(() => { this.filterMenuOpen = false; })
  }
  @State private filterMenuOpen:boolean = false;
  private filterLabel(docked:boolean):string {
    // Agent selection is already visible in the dock. Keep the source label independent.
    if (!docked && this.browsingAgent) return this.browsingLabel;
    return this.filter.deviceId && this.devices.filter(readable).length > 1 ? this.filter.label : this.tr(this.filter.label);
  }
  private showsSourceFilter():boolean {
    const count = this.devices.filter(readable).length;
    return count > 1 || count > 0 && this.available;
  }
  @Builder
  clearFilter() {
    Button(this.tr('清除'),{stateEffect:false}).id('drawer-clear-filter').fontSize(12).fontWeight(500).fontColor($r('app.color.secondary'))
      .constraintSize({minHeight:28}).padding({left:6,right:6}).backgroundColor(Color.Transparent)
      .onClick(() => { playTapFeedback(); this.selectFilter({source:'all',deviceId:'',label:'全部'}); })
  }
  @Builder
  filterHeader(openDirectory?:()=>void) {
    if (openDirectory || this.showsSourceFilter() || this.browsingAgent || this.filter.source!=='all') {
      Row() {
        if (openDirectory) {
          Button({type:ButtonType.Normal,stateEffect:false}) {
            Row({space:3}) {
              Text(this.tr('我的 Agent')).fontSize(13).lineHeight('17fp').fontWeight(600).fontColor($r('app.color.secondary'))
              Image($r('app.media.reply_chevron_right')).width(11.55).height(11.55).colorFilter(iconTint($r('app.color.secondary')))
            }
          }.id('drawer-agent-directory').constraintSize({minHeight:28}).padding({right:8})
            .backgroundColor(Color.Transparent).accessibilityText(this.tr('我的 Agent')).onClick(openDirectory)
          Blank()
        } else if (this.browsingAgent || this.filter.source!=='all') {
          Row() {
            Text(this.tr('已筛选：')).fontSize(12.5).fontColor($r('app.color.secondary'))
            Text(this.filterLabel(false)).fontSize(12.5).fontWeight(600).fontColor($r('app.color.ink')).layoutWeight(1)
              .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          }.layoutWeight(1)
          this.clearFilter()
        } else {
          Text(this.tr('最近任务')).layoutWeight(1).fontSize(13).fontWeight(600).fontColor($r('app.color.secondary'))
        }
        if (this.showsSourceFilter()) {
          Button({type:ButtonType.Normal,stateEffect:false}) {
            Stack() {
              Image(this.filter.source==='all' ? $r('app.media.drawer_filter') : $r('app.media.drawer_filter_active')).width(15.5).height(15.5)
                .colorFilter(iconTint(this.filter.source!=='all' ? $r('app.color.drawer_account_accent') :
                  this.filterMenuOpen ? $r('app.color.ink') : $r('app.color.secondary')))
            }.width(28).height(28).borderRadius(7)
              .backgroundColor(this.filter.source!=='all' || this.filterMenuOpen ? $r('app.color.drawer_selected') : Color.Transparent)
          }.id('drawer-source-filter').width(32).height(28).padding({left:4}).backgroundColor(Color.Transparent)
            .accessibilityText(this.tr('筛选任务'))
            .accessibilityDescription(openDirectory && this.filter.source !== 'all' ? this.filterLabel(true) : '')
            .bindMenu(this.filterMenu(),{placement:Placement.BottomRight,targetSpace:LengthMetrics.vp(6),showInSubWindow:false})
        }
      }.width('100%').padding({left:10,right:10})
    }
  }
  @Builder
  pageButton(label:string, id:string, action:()=>void) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:8}) {
        if (this.listBusy()) { ActivityIndicator() }
        Text(this.tr(this.listBusy() ? '正在加载更多…' : label)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        if (!this.listBusy()) { Image($r('app.media.down')).width(14).height(14).colorFilter(iconTint($r('app.color.history_neutral'))) }
      }.width('100%').padding({left:20})
    }.id(id).width('100%').constraintSize({minHeight:44}).padding(0).backgroundColor(Color.Transparent)
      .enabled(!this.listBusy()).onClick(action)
  }
  @Builder
  loadingRows() {
    Column() {
      ForEach([0,1,2,3,4],(index:number) => {
        Row() {
          Blank().width(index % 2 === 0 ? 195 : 145).height(16).borderRadius(6)
            .backgroundColor($r('app.color.drawer_selected')).opacity(0.65)
        }.width('100%').height(44).padding({left:10,right:10})
      })
    }.id('drawer-initial-loading').width('100%').accessibilityGroup(true).accessibilityText(this.tr('正在同步任务…'))
  }
  private hasAgentDock():boolean {
    if (!this.active || this.filter.source==='cloud') return false;
    const device = this.agentDevice();
    if (!device || !desktopConnection()) return false;
    const catalog = this.directories.get(device.deviceId);
    return drawerAgents(device.deviceId,this.sessions,catalog,[],[],[],Date.now(),
      supportsAgentHistory(device,this.server,catalog)).length>1;
  }
  @Builder
  emptyTasks() {
    Column({space:8}) {
      Stack() {
        Image(this.filter.source === 'cloud' ? $r('app.media.search_cloud') : $r('app.media.drawer_messages'))
          .width(this.filter.source === 'cloud' ? 18 : 19).height(this.filter.source === 'cloud' ? 18 : 19)
          .colorFilter(iconTint($r('app.color.profile_secondary')))
      }.width(44).height(44).borderRadius(22).backgroundColor($r('app.color.surface'))
      Text(this.tr(this.filter.source === 'cloud' ? '暂无云端任务' : '暂无任务')).fontSize(14).fontWeight(FontWeight.Medium)
      Text(this.tr(this.filter.source === 'cloud' ? '在首页发起对话即可创建任务' : '在首页发起任务后，会显示在这里'))
        .fontSize(12.5).textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
    }.width('100%').constraintSize({minHeight:220}).justifyContent(FlexAlign.Center)
  }
  @Builder
  agentEmpty() {
    if (this.desktopBusy) {
      Column({space:2}) {
        ForEach([195,145,195,145,195],(w:number,i:number) => {
          Row() { Row().width(w).height(16).borderRadius(6).backgroundColor($r('app.color.drawer_action')).opacity(0.65) }
            .width('100%').height(44)
        },(_w:number,i:number) => i.toString())
      }.width('100%').padding({left:10,right:10}).accessibilityGroup(true).accessibilityText(this.tr('正在同步任务…'))
    } else {
      Column({space:10}) {
        Text(this.tr('暂无任务')).fontSize(14).fontColor($r('app.color.secondary'))
        if (this.browsingCanCreate) {
          Button({type:ButtonType.Capsule,stateEffect:false}) {
            Row({space:6}) {
              Image($r('app.media.add')).width(12).height(12)
              Text(this.tr('向 %s 发起任务').replace('%s',this.browsingLabel)).fontSize(13).fontWeight(FontWeight.Medium)
            }
          }.constraintSize({minHeight:34}).padding({left:12,right:12}).backgroundColor($r('app.color.surface'))
            .border({width:0.5,color:$r('app.color.border'),radius:20}).onClick(() => {
              if (this.agentDevice()?.deviceId===this.agentDeviceId && this.browsingAgent && this.browsingCanCreate) {
                this.navigateAgent(this.agentDeviceId,this.browsingAgent,true);
              }
            })
        }
      }.alignItems(HorizontalAlign.Start).width('100%').padding({left:10,right:10,top:10,bottom:10})
    }
  }
  private expandedByFilter:Map<string,number> = new Map();
  private lastFilter:string = '';
  private rebuild(): void {
    const device = this.browsingAgent ? this.agentDeviceId : this.filter.deviceId;
    const key = JSON.stringify([device,this.browsingAgent]);
    if (key !== this.lastFilter) {
      this.lastFilter = key;
      this.limit = this.expandedByFilter.get(key) ?? drawerPageSize;
    }
    this.expandedByFilter.set(key,this.limit);
    if (this.active && this.filter.source !== 'cloud') this.desktopWindow(device,this.browsingAgent,this.limit);
    const rows = this.filter.source==='cloud' ? [] : this.filter.deviceId ? this.sessions.filter(s => s.deviceId===this.filter.deviceId) : this.sessions;
    const scoped = this.browsingAgent ? rows.filter(s => s.deviceId===this.agentDevice()?.deviceId && (s.agentId?.trim() || (this.agentMulti ? '' : 'main'))===this.browsingAgent) : rows;
    const local = drawerPage(scoped,this.limit,new Date());
    const cloud = this.browsingAgent || this.filter.source==='desktop' ? [] : this.cloudRows;
    const visible:SearchRow[] = [];
    local.sections.forEach(section => section.items.forEach(item => visible.push(item)));
    this.visibleDesktop = visible;
    const remoteMore = this.filter.source!=='cloud' && this.desktopMore;
    const partial = !this.browsingAgent && this.filter.source==='all' && (cloud.length>0 || visible.length>0);
    const combined = chronologicalDrawerRows(cloud,visible,this.cloudMore() && !this.cloudError(),
      local.more || (remoteMore && !this.desktopFailed));
    const merged = drawerPage(combined,combined.length,new Date(),
      (row:SearchRow) => (row.cloud ? 'cloud/' : 'desktop/')+row.id);
    this.timeline = {sections:merged.sections,more:local.more || (remoteMore && !((partial || !!this.browsingAgent) && this.desktopFailed))};
  }
  private nextPage():void {
    if (this.listBusy()) return;
    const next = nextDrawerPages(this.canPageCloud(),this.cloudRows,this.timeline.more,this.visibleDesktop);
    if (next.desktop) {
      this.limit += drawerPageSize;
      this.rebuild();
      if (this.desktopMore && this.limit > this.desktopCount && !(this.desktopFailed && (this.browsingAgent || this.partialList())))
        this.loadMoreDesktop();
    }
    if (next.cloud) this.load(true);
  }
  private retrySources():void {
    if (this.cloudError() && !this.busy) this.load(this.retryMore);
    if (this.desktopError() && !this.desktopBusy) this.retryDesktop();
  }
  private activityChanged(): void {
    this.refreshSchedules();
    clearTimeout(this.midnightTimer);
    if (!this.active) { this.activity.stop(); this.deleteDialog?.close(); return; }
    this.startCloud(); this.loadAccount(); this.rebuild();
    const next = new Date();
    next.setHours(24,0,0,0);
    this.midnightTimer = setTimeout(() => this.activityChanged(),Math.max(1,next.getTime() - Date.now()));
  }
  private dismissDeletion = ():void => { this.deleteDialog?.close(); };
  aboutToAppear(): void {
    this.activity.mount(this.host());
    const hub = this.host().getApplicationContext().eventHub;
    hub.on('cloudTaskRetired',this.onRetired); hub.on('lobsterBackground',this.dismissDeletion);
    this.rebuild(); this.activityChanged();
  }
  aboutToDisappear(): void {
    this.scheduleEpoch++;
    this.activity.unmount(this.host());
    const hub = this.host().getApplicationContext().eventHub;
    hub.off('cloudTaskRetired',this.onRetired); hub.off('lobsterBackground',this.dismissDeletion);
    this.dismissDeletion(); this.profileRevision++; this.visible = false; clearTimeout(this.midnightTimer);
  }
  @Prop @Watch('rebuild') sessions: LocalConversation[] = [];
  deleteReason:(item:LocalConversation)=>string = () => '正在连接服务，暂时无法删除。';
  onDelete: (item:LocalConversation) => void = () => {};
  @Prop devicesSelected: boolean = false;
  onCloudOpen:(task:CloudTaskParams)=>void = () => {};
  onDevices: () => void = () => {};
  onSchedules: () => void = () => {};
  onSearch: () => void = () => {};
  onSelect: (id: string) => void = () => {};
  onNewTask: () => void = () => {};
  @Prop giftAvailable:boolean = false;
  @Prop giftClaiming:boolean = false;
  @Prop giftBusy:boolean = false;
  onGift:() => void = () => {};
  onSettings: () => void = () => {};
  onAccount: () => void = () => {};
  onLogin: () => void = () => {};

  private openAccountPage(action:()=>void,selected:boolean = false):void {
    if (!selected) playTapFeedback();
    if (this.accountLabel || localPreview) action();
    else this.onLogin();
  }

  @Builder
  icon(source: Resource, size: number) {
    Image(source).width(size).height(size).colorFilter(iconTint($r('app.color.ink')))
  }

  @Builder
  rowItem(label: string, source: Resource, deviceRow: boolean, action: () => void) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Row({ space: 11 }) {
        Stack() { this.icon(source, 18) }.width(22).height(22)
        Text(this.tr(label)).layoutWeight(1).fontSize(16).fontColor($r('app.color.ink')).fontWeight(deviceRow && this.devicesSelected ? 600 : 500)
        if (deviceRow) {
          Row({space:5}) {
            if (this.devices.length) {
              Circle().width(6).height(6).foregroundColor(this.devices.some((device:Desktop) => device.connectionStatus === 'online') ?
                $r('app.color.cloud_online') : $r('app.color.profile_tertiary'))
            }
            Text(drawerDeviceStatus(this.devices,(label:string) => this.tr(label))).fontSize(12.5).lineHeight('17fp')
              .fontColor($r('app.color.secondary'))
            Image($r('app.media.profile_disclosure')).width(10).height(10).colorFilter(iconTint($r('app.color.profile_tertiary'))).opacity(0.8)
          }
        }
      }.width('100%').padding({ left: 10, right: 10 })
    }.padding(0).width('100%').constraintSize({ minHeight: 44 })
    .backgroundColor(deviceRow && this.devicesSelected ? $r('app.color.drawer_selected') : Color.Transparent)
    .accessibilitySelected(deviceRow && this.devicesSelected).borderRadius(11).clip(true).onClick(action)
  }

  build() {
    Column() {
      Scroll() {
        Column({ space: 2 }) {
          Row() {
            Text('LobsterAI').fontSize(21).fontColor($r('app.color.ink')).fontWeight(FontWeight.Bold).layoutWeight(1)
            Button({ type: ButtonType.Circle, stateEffect: false }) {
              Stack() { this.icon($r('app.media.drawer_search'), 17) }
                .width(36).height(36).borderRadius(18).backgroundColor($r('app.color.surface'))
                .border({width:0.5,radius:18,color:$r('app.color.border')})
            }.width(44).height(44).padding(0).backgroundColor(Color.Transparent)
            .id('drawer-search').accessibilityText(this.tr('搜索任务')).onClick(() => this.openAccountPage(this.onSearch))
          }.width('100%').padding({ left: 10, bottom: 4 })
          this.rowItem('新建任务', $r('app.media.drawer_compose'), false, () => { playTapFeedback('primary'); this.onNewTask(); })
          if (this.scheduleAvailable && this.devices.some(d => readable(d) && d.remoteEnabled && !d.connectionBlockReason)) {
            this.rowItem('定时任务', $r('app.media.activity_schedule'), false, () => this.openAccountPage(this.onSchedules))
          }
          this.rowItem('连接电脑', $r('app.media.drawer_computer'), true, () => this.openAccountPage(this.onDevices,this.devicesSelected))
          Divider().strokeWidth(0.5).color($r('app.color.border')).margin({left:10,right:10,top:10,bottom:10})
          if (this.accountLabel || localPreview) {
            if (this.active && this.filter.source!=='cloud' && this.agentDevice()) { this.directory() }
            else { this.filterHeader() }
            if (this.partialList()) {
              if (this.cloudError()) { TaskSyncNotice({message:'云端任务暂未同步',busy:this.busy,retry:() => this.load(this.retryMore)}) }
              if (this.desktopError()) { TaskSyncNotice({message:'电脑任务暂未同步',busy:this.desktopBusy,retry:this.retryDesktop}) }
            }
            ForEach(this.timeline.sections,(section: DrawerSection<SearchRow>, index: number) => {
              Text(section.label).width('100%').fontSize(13).fontColor($r('app.color.secondary'))
                .padding({left:10,top:index === 0 ? 2 : 18,bottom:4})
              ForEach(this.timeline.sections[index].items,(item: SearchRow) => {
                this.taskRow(item)
              },(item: SearchRow) => JSON.stringify([item.cloud,item.id,item.version,item.isForked,item.title,item.runStatus]))
            },(section: DrawerSection<SearchRow>) => JSON.stringify([section.label,section.items.map((item:SearchRow) => JSON.stringify([item.id,item.isForked,item.title,item.runStatus,item.version,item.cloud]))]))
            if (!this.timeline.sections.length && !this.cloudMore() && !this.timeline.more) {
              if ((!this.browsingAgent && this.filter.source !== 'desktop' && this.busy && !this.cloudLoaded) ||
                  (this.filter.source !== 'cloud' && this.desktopBusy && !this.visibleDesktop.length)) {
                this.loadingRows()
              } else if (this.cloudError() || this.desktopError()) {
                Text(this.tr('任务同步失败')).fontSize(14).fontColor($r('app.color.secondary')).padding({left:10,right:10})
                this.pageButton('重试','drawer-retry',() => this.retrySources())
              } else if (this.browsingAgent) { this.agentEmpty() }
              else if (this.hasAgentDock()) {
                Text(this.tr('暂无任务')).id('drawer-dock-empty').width('100%').fontSize(14).lineHeight('20fp')
                  .fontColor($r('app.color.secondary'))
              } else if (this.accountLabel || this.available || this.filter.source === 'desktop') { this.emptyTasks() }
            }
            if (this.canPageCloud() || this.timeline.more) {
              this.pageButton('显示更多','drawer-more',() => this.nextPage())
            }
            if (this.browsingAgent && this.desktopFailed && (this.timeline.sections.length || this.timeline.more)) {
              this.pageButton('重试','drawer-agent-retry',() => this.retrySources())
            }
          }
          Blank().layoutWeight(1)
          if (!this.accountLabel) {
          Column({ space: 12 }) {
            Stack() { this.icon($r('app.media.drawer_computer'), 22) }.width(44).height(44).borderRadius(22).backgroundColor($r('app.color.surface'))
            Text(this.tr('登录同步电脑任务')).fontSize(16).fontWeight(FontWeight.Medium)
            Text(this.tr('同步任务进度，随时远程下发任务')).fontSize(13)
              .textAlign(TextAlign.Center).fontColor($r('sys.color.font_secondary'))
            Button(this.tr('立即登录'),{stateEffect:false}).backgroundColor($r('app.color.ink')).fontColor($r('app.color.home_canvas')).height(44).borderRadius(10).onClick(this.onLogin)
          }.width('96%').padding(18).borderRadius(14).backgroundColor($r('app.color.drawer_action'))
          }
          Blank().layoutWeight(1)
        }.width('100%').constraintSize({ minHeight: '100%' })
      }.layoutWeight(1).width('100%').padding({left:10,right:10}).scrollBar(BarState.Off)
      Row() {
      Button({ type: ButtonType.Normal, stateEffect: false }) {
        Row({ space: 10 }) {
          Stack() {
            Image($r('app.media.drawer_account_avatar')).width('100%').height('100%')
            if (this.accountLabel && this.avatar) {
              Image(this.avatar).width('100%').height('100%').objectFit(ImageFit.Cover)
            }
          }.width(this.avatarSize()).height(this.avatarSize()).borderRadius(this.avatarSize()/2).clip(true)
          Column({ space: 2 }) {
            Text(this.accountLabel ? this.nickname || (this.connection && accountService.accountDisplay ? '—' : profileName(this.accountLabel)) : this.tr('登录'))
              .fontColor($r('app.color.ink')).fontWeight(FontWeight.Medium).fontSize(15)
              .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
            if (this.subtitle()) {
              Text(this.subtitle()).fontSize(12).fontColor($r('app.color.secondary'))
                .maxLines((this.host()?.config?.fontSizeScale || 1) >= 1.5 ? undefined : 1).textOverflow({overflow:TextOverflow.Ellipsis})
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1)
          if (!this.accountLabel) { this.icon($r('app.media.reply_chevron_right'), 13) }
        }.width('100%')
      }.padding(0).layoutWeight(1).constraintSize({ minHeight: 48 }).backgroundColor(Color.Transparent)
      .margin({right:4}).id('drawer-account').onClick(() => { playTapFeedback(); this.onAccount(); })
        if (this.accountLabel && this.giftAvailable) {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            if (this.giftClaiming) { ActivityIndicator() }
            else {
              Stack({alignContent:Alignment.Center}) {
                Image($r('app.media.drawer_gift')).width(18).height(18).colorFilter(iconTint($r('app.color.supporting_icon')))
                Circle().width(6).height(6).foregroundColor('#F8796E').offset({x:9,y:-9})
              }.width(24).height(24)
            }
          }.width(48).height(48).padding(0).backgroundColor(Color.Transparent).id('drawer-gift')
            .accessibilityText(this.tr(this.giftClaiming ? '领取中…' : '每日积分礼'))
            .enabled(!this.giftBusy).onClick(() => { playTapFeedback('primary'); this.onGift(); })
        }
        if (this.accountLabel) {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            Image($r('app.media.drawer_settings')).width(20).height(20).colorFilter(iconTint($r('app.color.supporting_icon')))
          }.width(48).height(48).padding(0).backgroundColor(Color.Transparent)
            .id('drawer-settings').accessibilityText(this.tr('设置')).onClick(() => { playTapFeedback(); this.onSettings(); })
        }
      }.width('100%').padding({left:18,right:this.accountLabel ? 6 : 18,top:10,bottom:12})
    }.height('100%').width('100%').padding({top:4})
  }
}
