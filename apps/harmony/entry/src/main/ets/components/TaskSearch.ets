import { navigationPadding } from './GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { ActivityIndicator } from './ActivityIndicator';
import { playTapFeedback } from './CopyFeedback';
import { CloudActivityWatch } from '../model/CloudActivityWatch';
import { SystemBarLayer } from '../model/AppTheme';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { NoticeDialog } from './NoticeDialog';
import { forkIcon } from './ForkIcon';
import { TaskSyncNotice } from './TaskSyncNotice';
import { ProfileNavigationButton } from './ProfileNavigationButton';
import { iconTint } from './IconTint';
import { InputConnection } from '../model/RemoteInputFile';
import { router } from '@kit.ArkUI';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { CloudAccess,CloudTaskPages,cloudAccess,cloudStatus,SearchRow } from '../model/CloudTasks';
import { CloudReadFailure,cloudRead } from '../model/CloudRequest';
import { interfaceText } from '../model/InterfaceText';
import { common } from '@kit.AbilityKit';
import { sessionTimeLabel } from '../model/DrawerTimeline';
import { LocalConversation } from '../model/Conversation';
import { mergeSearchResults, blockingSearchError, highlightTitle, searchSubtitle, searchTasks, TitlePart } from '../model/TaskSearch';

@Component
export struct TaskSearch {
  private readErrorDialog?:CustomDialogController;
  @Prop @Watch('desktopChanged') sessions:LocalConversation[] = [];
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  readTasks:()=>LocalConversation[] = () => [];
  @Prop @Watch('availabilityChanged') hasDesktop:boolean = true;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State scrolled:boolean = false;
  @State access:CloudAccess | undefined = undefined;
  @State cloudAvailable:boolean = false;
  @State scope:string = '全部';
  @State cloudRows:SearchRow[] = [];
  @State cloudMore:boolean = false;
  @State cloudBusy:boolean = false;
  @State cloudFailed:boolean = false;
  @StorageProp('businessConnection') @Watch('sourceChanged') account?:InputConnection = undefined;
  @StorageProp('businessFormsSample') @Watch('sourceChanged') sample:boolean = false;
  private mounted:boolean = false;
  private cloudLoaded:boolean = false;
  private activity = new CloudActivityWatch();
  private pages = new CloudTaskPages();
  private source?:InputConnection;
  private openEpoch:number = 0;
  private currentLogin(conn:InputConnection):boolean {
    const active = businessFormsConnection();
    return !!active && sameBusinessLogin(conn,active);
  }
  private sourceChanged():void {
    const previous = this.source;
    this.source = businessFormsConnection();
    // A renewed credential belongs to this search. Keep its query, scope and
    // loaded pages while binding notifications to the new connection.
    if (previous && this.source && sameBusinessLogin(previous,this.source)) {
      if (this.mounted && this.showsCloud()) {
        if (this.access) this.watchCloud();
        else if (!this.cloudBusy) this.discover();
      }
      return;
    }
    this.activity.stop();
    clearTimeout(this.timer);
    this.readErrorDialog?.close();
    this.openEpoch++; this.opening = '';
    this.query = ''; this.loaded = ''; this.composing = false; this.userQuery = false;
    this.results = []; this.failed = false; this.loading = false;
    this.owner = ''; this.origin = '';
    this.cloudEpoch++;
    this.pages = new CloudTaskPages();
    this.cloudRows = [];
    this.cloudLoaded = false;
    this.access = undefined;
    this.cloudAvailable = false;
    this.cloudMore = false;
    this.cloudFailed = false;
    this.cloudBusy = false;
    this.failedMore = false;
    this.scope = '全部';
    if (this.mounted) { this.runSearch(); this.discover(); }
  }
  private cloudEpoch:number = 0;
  private failedMore:boolean = false;
  private owner:string = '';
  private origin:string = '';
  private showsCloud():boolean { return this.cloudAvailable && (!this.hasDesktop || this.scope !== '电脑'); }
  private showsDesktop():boolean { return this.hasDesktop && (!this.cloudAvailable || this.scope !== '云端'); }
  private rows():SearchRow[] {
    return mergeSearchResults(this.showsDesktop() ? this.results : [],this.showsCloud() ? this.cloudRows : [],this.loaded);
  }
  private async discover():Promise<void> {
    const conn = businessFormsConnection();
    if (!conn || this.cloudBusy) return;
    this.cloudAvailable = true;
    this.cloudBusy = true;
    const epoch = ++this.cloudEpoch;
    try {
      const access = cloudAccess(await cloudRead(conn)('capabilities',''));
      if (epoch !== this.cloudEpoch || !this.currentLogin(conn)) return;
      this.cloudAvailable = !!access;
      this.cloudFailed = false;
      if (!access) {
        this.activity.stop();
        this.scope = '全部';
        this.desktopChanged();
        return;
      }
      this.owner = conn.owner;
      this.origin = conn.origin;
      this.access = access;
    } catch (_) {
      const latest = businessFormsConnection();
      if (epoch === this.cloudEpoch && latest && sameBusinessLogin(conn,latest)) {
        this.cloudFailed = true;
        if (this.showsCloud()) this.activity.watch(latest,undefined,() => this.cloudBusy,() => this.discover());
      }
      return;
    } finally { if (epoch === this.cloudEpoch) this.cloudBusy = false; }
    this.watchCloud();
    if (this.showsCloud()) await this.loadCloud(false);
  }
  private watchCloud():void {
    const conn = businessFormsConnection();
    if (!this.showsCloud() || !conn || !this.access) { this.activity.stop(); return; }
    this.activity.watch(conn,this.access,() => this.cloudBusy,current => this.loadCloud(false,current));
  }
  private async loadCloud(more:boolean,activityCurrent?:()=>boolean):Promise<void> {
    const conn = businessFormsConnection();
    if (this.cloudBusy || (more && !this.pages.cursor) || !this.access || !conn || this.owner !== conn.owner || conn.origin !== this.origin) return;
    const epoch = ++this.cloudEpoch;
    const current = ():boolean => epoch === this.cloudEpoch && this.currentLogin(conn) && (!activityCurrent || activityCurrent());
    this.cloudBusy = true;
    try {
      if (activityCurrent) await this.pages.refresh(cloudRead(conn),this.access,activityCurrent);
      else await this.pages.load(cloudRead(conn),this.access,more);
      if (!current()) return;
      this.cloudLoaded = true; this.failedMore = false;
      this.cloudRows = this.pages.rows; this.cloudMore = !!this.pages.cursor; this.cloudFailed = false;
    } catch (e) {
      if (!current()) return;
      this.cloudFailed = true; this.failedMore = more;
      if (more && e instanceof CloudReadFailure && e.status === 410) { this.failedMore = false; this.pages.cursor = ''; this.cloudMore = false; }
    } finally { if (epoch === this.cloudEpoch) this.cloudBusy = false; }
  }
  private retryCloud():void {
    analytics.record('history_action',{operation:'retry',page:'cloud_search'});
    if (this.access) this.loadCloud(this.failedMore);
    else this.discover();
  }
  private retrySearch():void {
    if (!this.blockingError() || this.loading || this.composing || (this.showsCloud() && this.cloudBusy)) return;
    this.field.stopEditing();
    if (this.showsCloud() && this.cloudFailed) this.retryCloud();
    if (this.showsDesktop() && this.failed) {
      analytics.record('search_action',{operation:'retry',page:'search'});
      this.userQuery = true;
      this.runSearch();
    }
  }
  private blockingError():string {
    return blockingSearchError(this.showsDesktop(),this.showsCloud(),this.failed,this.cloudFailed);
  }
  @State failed:boolean = false;
  @State opening:string = '';
  back: () => void = () => {};
  openTask: (row:LocalConversation) => boolean = () => false;
  @State query: string = '';
  @State loaded: string = '';
  @State results: LocalConversation[] = [];
  @State loading: boolean = false;
  @State largeText:boolean = false;
  @State composing:boolean = false;
  private field:TextInputController = new TextInputController();
  private timer: number = -1;
  private scroller: Scroller = new Scroller();

  private availabilityChanged():void {
    if (!this.mounted) return;
    this.desktopChanged();
    this.syncVisibleCloud();
  }
  private desktopChanged():void {
    if (!this.mounted) return;
    if (!this.showsDesktop()) { this.results = []; this.failed = false; return; }
    // Catalog notifications must not submit a composing or debounced query.
    if (!this.loading && !this.composing) this.runSearch();
  }
  private chooseScope(scope:string):void {
    if (this.scope === scope) return;
    playTapFeedback();
    this.results = []; this.failed = false;
    this.scope = scope;
    // A new scope must not show cloud results for the last committed keyword during IME composition.
    if (this.composing) this.loaded = this.query.trim();
    this.runSearch();
    this.scroller.scrollEdge(Edge.Top);
    this.syncVisibleCloud();
  }
  private syncVisibleCloud():void {
    this.watchCloud();
    if (this.showsCloud() && !this.cloudLoaded) {
      if (this.access) this.loadCloud(false);
      else if (this.cloudFailed) this.discover();
    }
  }
  private userQuery:boolean = false;
  private submit():void {
    const keyword = this.query.trim();
    if (this.cloudAvailable && !this.composing && keyword) {
      const fields:Record<string,string> = {'operation':'query','page':'cloud_search'};
      if (this.loaded === keyword) fields.result_count = String(this.results.length);
      analytics.record('search_action',fields);
    }
    this.field.stopEditing();
    if (!this.composing && (this.loading || this.query.trim() !== this.loaded)) this.runSearch();
  }
  private runSearch(): void {
    clearTimeout(this.timer);
    if (this.composing) { return; }
    const changed = this.query.trim() !== this.loaded;
    this.loaded = this.query.trim();
    const query = this.userQuery && this.showsDesktop() && this.loaded ?
      analytics.begin('search_action',{operation:'query',page:'search'}) : undefined;
    this.userQuery = false;
    try {
      this.results = this.showsDesktop() ? searchTasks(this.readTasks(),this.loaded) : [];
      query?.success({'result_count':String(this.results.length)});
      this.failed = false;
    } catch (_) {
      query?.finish('failed');
      if (changed) this.results = [];
      this.failed = true;
    }
    this.loading = false;
    if (changed) this.scroller.scrollEdge(Edge.Top);
  }
  private async open(item:SearchRow):Promise<void> {
    if (this.opening) return;
    this.field.stopEditing();
    const epoch = ++this.openEpoch;
    this.opening = (item.cloud ? 'cloud/' : 'desktop/')+item.id;
    let error = '';
    try {
      if (item.cloud) {
        const conn = businessFormsConnection();
        const current = this.cloudRows.find(r => r.id === item.id);
        if (current && conn && this.source && sameBusinessLogin(this.source,conn) && this.access && conn.owner === this.owner && conn.origin === this.origin) {
          await router.pushUrl({url:'pages/CloudTask',params:{id:current.id,title:current.title,composerWhileLoading:current.composerWhileLoading,owner:conn.owner,origin:conn.origin,environment:this.access.environment}});
          return;
        }
        error = '该任务已被删除或不再可用';
      } else {
        const row = this.readTasks().find(task => task.id === item.id && task.deviceId === item.deviceId);
        if (row && this.openTask(row)) return;
        this.results = this.results.filter(task => task.id !== item.id);
        error = '该任务已被删除或不再可用';
      }
    } catch (_) { error = '本地任务读取失败，请重试'; }
    finally { if (epoch === this.openEpoch) this.opening = ''; }
    if (!this.mounted || epoch !== this.openEpoch) return;
    this.readErrorDialog?.close();
    const dialogBars = new SystemBarLayer();
    this.readErrorDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:NoticeDialog({bars:dialogBars,controlId:'task-search-error',title:this.tr('暂时无法打开任务'),message:this.tr(error),confirmLabel:this.tr('确定')}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.readErrorDialog.open();
  }
  private change(value: string,preview?:PreviewText): void {
    if (this.query !== value || this.composing !== !!preview?.value) this.userQuery = true;
    this.composing = !!preview?.value;
    this.query = value;
    clearTimeout(this.timer);
    if (this.composing) { this.loading = false; return; }
    if (!value.trim()) { this.runSearch(); return; }
    this.loading = true;
    this.timer = setTimeout(() => this.runSearch(),200);
  }
  private retired = (origin:string,owner:string,env:string,id:string):void => {
    if (this.origin!==origin || this.owner!==owner || this.access?.environment!==env) return;
    this.pages.retire(id);
    this.cloudRows = this.pages.rows;
  };
  aboutToAppear(): void {
    this.mounted = true;
    this.activity.mount(this.getUIContext().getHostContext() as common.UIAbilityContext);
    (this.getUIContext().getHostContext() as common.UIAbilityContext).getApplicationContext().eventHub.on('cloudTaskRetired',this.retired);
    this.largeText = ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.35;
    this.sourceChanged();
  }
  private showSource():boolean { return this.hasDesktop && this.cloudAvailable && this.scope === '全部'; }
  private subtitle(item:SearchRow):string {
    if (!item.cloud) return searchSubtitle(item.deviceName,item.agentId,item.agentName,this.tr('主 Agent'));
    return [this.showSource() ? this.tr('云端') : '',this.tr(cloudStatus(item.runStatus))].filter(Boolean).join(' · ');
  }
  @Builder
  metadata(item:SearchRow) {
    Row({space:5}) {
      if (this.showSource()) {
        Image(item.cloud ? $r('app.media.search_cloud'):$r('app.media.drawer_computer')).width(11.5).height(11.5)
          .colorFilter(iconTint($r('app.color.profile_tertiary'))).accessibilityText(this.tr(item.cloud ? '云端':'电脑'))
        if (item.isForked) {
          Image($r('app.media.fork_branch')).width(16).height(16).colorFilter(iconTint($r('app.color.profile_tertiary')))
            .accessibilityText(this.tr('分支会话'))
        }
      }
      Text(this.subtitle(item)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
        .maxLines(this.largeText ? undefined : 2).textOverflow({overflow:TextOverflow.Ellipsis})
    }
  }
  aboutToDisappear(): void {
    this.readErrorDialog?.close(); this.readErrorDialog = undefined;
    this.mounted = false;
    this.activity.unmount(this.getUIContext().getHostContext() as common.UIAbilityContext);
    (this.getUIContext().getHostContext() as common.UIAbilityContext).getApplicationContext().eventHub.off('cloudTaskRetired',this.retired);
    this.cloudEpoch++; this.openEpoch++; clearTimeout(this.timer);
  }
  build() {
    Column() {
      Row({space:8}) {
        ProfileNavigationButton({targetSize:40,controlId:'search-back',label:this.tr('返回'),action:() => {
          this.field.stopEditing(); this.back();
        }})
        Row({space:8}) {
          if (this.loading || this.showsCloud() && this.cloudBusy) { Stack() { ActivityIndicator().scale({x:0.9,y:0.9}) }.width(18).height(18) }
          else { Image($r('app.media.drawer_search')).width(18).height(18).colorFilter(iconTint($r('app.color.profile_secondary'))) }
          TextInput({placeholder:this.tr('搜索任务'),text:this.query,controller:this.field}).id('task-search-input').layoutWeight(1).constraintSize({minHeight:44})
            .fontSize(16).fontColor($r('app.color.ink')).placeholderColor($r('app.color.profile_secondary')).caretColor($r('app.color.history_active'))
            .backgroundColor(Color.Transparent).padding(0).enterKeyType(EnterKeyType.Search)
            .onChange((v:string,preview?:PreviewText) => this.change(v,preview)).onSubmit(() => this.submit())
          if (this.query) {
            Button({type:ButtonType.Circle,stateEffect:false}) { Image($r('app.media.attachment_close_circle_filled')).width(18).height(18).colorFilter(iconTint($r('app.color.profile_secondary'))) }
              .width(44).height(44).id('search-clear').backgroundColor(Color.Transparent).accessibilityText(this.tr('清空搜索内容'))
              .onClick(() => { this.change(''); focusControl.requestFocus('task-search-input'); })
          }
        }.layoutWeight(1).padding({left:12,right:this.query ? 0 : 12}).borderRadius(12).backgroundColor($r('app.color.device_auxiliary'))
      }.width('100%').constraintSize({minHeight:56}).padding(navigationPadding(40))
      if (this.hasDesktop && this.cloudAvailable) {
        Row({space:6}) {
          ForEach(['全部','云端','电脑'],(scope:string) => {
            Text(this.tr(scope)).fontSize(13).maxLines(1).fontWeight(this.scope === scope ? 600 : 500)
              .fontColor(this.scope === scope ? $r('app.color.ink') : $r('app.color.secondary'))
              .padding({left:12,right:12}).constraintSize({minHeight:30}).borderRadius(30)
              .backgroundColor(this.scope === scope ? $r('app.color.drawer_selected'):$r('app.color.device_auxiliary'))
              .accessibilityText(this.tr('筛选任务')+' · '+this.tr(scope)).accessibilitySelected(this.scope === scope)
              .onClick(() => this.chooseScope(scope))
          })
        }.width('100%').padding({left:16,right:16,top:4,bottom:10})
      }
      Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).opacity(this.scrolled && !this.dark ? 1 : 0)
        .animation({duration:150})
      List({scroller:this.scroller}) {
        if (this.rows().length && this.showsCloud() && this.cloudFailed) {
          ListItem() { TaskSyncNotice({message:'云端任务暂未同步',busy:this.cloudBusy,retry:() => this.retryCloud()}) }
        }
        if (this.showsDesktop() && this.failed && this.rows().length) {
          ListItem() { TaskSyncNotice({message:'电脑任务暂未同步',busy:this.loading,retry:() => this.runSearch()}) }
        }
        if (this.rows().length) {
          ListItem() { Text(this.loaded ? this.tr('搜索结果')+' (' + this.rows().length + ')' : this.tr('最近任务'))
            .fontSize(13).fontColor($r('app.color.secondary')).padding({top:12,bottom:4}) }
          ForEach(this.rows(),(item: SearchRow) => {
            ListItem() {
              Column({space:7}) {
                Row({space:4}) {
                  if (item.isForked && !this.showSource()) { forkIcon(this.language) }
                  Text() {
                    ForEach(highlightTitle(item.title || this.tr('未命名会话'),this.loaded),(part:TitlePart) => {
                      Span(part.text).fontColor(part.match ? $r('app.color.history_active') : $r('app.color.ink'))
                    },(part:TitlePart,index:number) => JSON.stringify([index,part]))
                  }.layoutWeight(1).maxLines(this.largeText ? undefined : 2).fontSize(15.5).lineHeight('22fp')
                    .fontWeight(600).textOverflow({overflow:TextOverflow.Ellipsis})
                  if (this.opening === (item.cloud ? 'cloud/' : 'desktop/')+item.id) { ActivityIndicator() }
                }.width('100%')
                if (this.largeText) {
                  Column({space:4}) {
                    if (this.showSource() || this.subtitle(item)) { this.metadata(item) }
                    if (item.updatedAt && Number.isFinite(Date.parse(item.updatedAt))) {
                      Text(sessionTimeLabel(item.updatedAt)).fontSize(12.5).lineHeight('17fp').fontFeature('"tnum" 1')
                        .fontColor($r('app.color.secondary'))
                    }
                  }.alignItems(HorizontalAlign.Start)
                } else {
                  Row({space:12}) {
                    Column() { this.metadata(item) }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    if (item.updatedAt && Number.isFinite(Date.parse(item.updatedAt))) {
                      Text(sessionTimeLabel(item.updatedAt)).fontSize(12.5).lineHeight('17fp').fontFeature('"tnum" 1')
                        .fontColor($r('app.color.secondary')).maxLines(1)
                    }
                  }.width('100%').alignItems(VerticalAlign.Top)
                }
              }.width('100%').alignItems(HorizontalAlign.Start).constraintSize({minHeight:72})
                .padding({top:14,bottom:14})
                .border({width:{bottom:0.5},color:$r('app.color.border')})
            }.enabled(!this.opening).onClick(() => this.open(item))
          },(item: SearchRow) => JSON.stringify([item.cloud,this.scope,this.showSource(),item.deviceId,item.runStatus,item.id,item.isForked,item.title,item.deviceName,item.agentName,item.agentId,item.updatedAt,this.loaded]))
          if (!this.showsCloud()) { ListItem() { Text(this.tr('仅搜索本地已同步任务')).width('100%').textAlign(TextAlign.Center).fontSize(13).fontColor($r('app.color.secondary')).padding(24) } }
        } else if (!this.loading && !this.composing && !(this.showsCloud() && this.cloudBusy)) {
          ListItem() {
            Column({space:12}) {
              Image(this.blockingError() ? $r('app.media.reply_alert_circle') : $r('app.media.drawer_search')).width(64).height(64).padding(17).borderRadius(32)
                .backgroundColor($r('app.color.device_auxiliary')).colorFilter(iconTint($r('app.color.profile_secondary')))
              if (this.blockingError()) {
                Column({space:8}) {
                  Text(this.tr(this.blockingError())).fontSize(14).lineHeight('20fp').textAlign(TextAlign.Center)
                    .fontColor($r('app.color.secondary'))
                  Button({type:ButtonType.Normal,stateEffect:false}) {
                    Text(this.tr('重试')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.history_active'))
                  }.id('search-empty-retry').height('auto').constraintSize({minWidth:80,minHeight:44})
                    .padding({left:12,right:12,top:8,bottom:8}).backgroundColor(Color.Transparent)
                    .accessibilityText(this.tr('重试')).onClick(() => this.retrySearch())
                }
              } else {
                Text(this.tr(this.loaded ? '未找到相关任务' : !this.showsDesktop() && this.showsCloud() ? '暂无云端任务' : '暂无本地任务'))
                  .fontSize(15.5).lineHeight('22fp').fontWeight(600).textAlign(TextAlign.Center).fontColor($r('app.color.ink'))
                if (this.loaded) {
                  Text(this.tr('可尝试更换关键词，或用空格分隔多个词')).fontSize(14).lineHeight('20fp')
                    .textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
                }
              }
            }.width('100%').padding({top:64,bottom:24})
          }
        }
        if (this.showsCloud() && this.cloudMore && !this.cloudFailed) {
          ListItem() { Column({space:8}) {
            Text(this.tr('搜索范围为已加载的云端任务')).fontSize(13).fontColor($r('app.color.secondary'))
            Button({type:ButtonType.Normal,stateEffect:false}) {
              if (this.cloudBusy) { ActivityIndicator() }
              else { Text(this.tr('加载更多')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.history_active')) }
            }.id('search-load-more').height('auto').constraintSize({minHeight:44}).backgroundColor(Color.Transparent).enabled(!this.cloudBusy).onClick(() => {
              analytics.record('history_action',{operation:'load_more',page:'cloud_search'});
              this.loadCloud(true);
            })
          }.alignItems(HorizontalAlign.Start).padding({top:8,bottom:12}) }
        }
      }.onScrollStart(() => this.field.stopEditing())
        .onDidScroll(() => { this.scrolled = (this.scroller.currentOffset()?.yOffset ?? 0) > 0; })
        .width('100%').constraintSize({maxWidth:760}).layoutWeight(1).padding({left:20,right:20})
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))

      .parallelGesture(TapGesture().onAction(event => {
        if (tapOutsideEditors(this.getUIContext(),event,['task-search-input'])) this.field.stopEditing();
      }))
  }
}
