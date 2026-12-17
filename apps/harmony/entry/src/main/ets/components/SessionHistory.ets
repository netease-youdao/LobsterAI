import { navigationPadding, glassBackFace, glassControl } from './GlassSurface';
import { playTapFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { iconTint } from './IconTint';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { CloudHistoryList } from './CloudHistoryList';
import { connection as network } from '@kit.NetworkKit';
import { Desktop, readable, deviceName } from '../model/DesktopCatalog';
import { SessionActionItem } from './SessionActions';
import { HistorySessionCard } from './HistorySessionCard';
import { ReadStateContent, ReadRetryRow } from './ReadStateContent';
import { ActivityIndicator, refreshIndicator } from './ActivityIndicator';
import { LocalConversation } from '../model/Conversation';

import { interfaceText } from '../model/InterfaceText';
import { InputConnection } from '../model/RemoteInputFile';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { AgentDirectory,readAgentDirectory } from '../model/AgentCatalog';

interface FilterChoice { id: string; name: string }

@Component
export struct SessionHistory {
  @Prop unreadDone:string[] = [];
  @Prop unreadFailed:string[] = [];
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('businessConnection') businessAccount?:InputConnection = undefined;
  @StorageProp('remoteInputConnection') @Watch('refreshDirectory') connection?:InputConnection = undefined;
  @Prop @Watch('refreshDirectory') capabilities:string[] = [];
  @Prop @Watch('refreshDirectory') devices: Desktop[] = [];
  @Prop sessions: LocalConversation[] = [];
  @Prop syncing:boolean = false;
  @Prop failed:boolean = false;
  @Prop more:boolean = false;
  @Prop serverCount:number = 0;
  loadMore:()=>void = () => {};
  private nextPage(manual:boolean = false):void {
    if (this.syncing || this.refreshing || this.failed || this.cloud) return;
    if (manual) analytics.record('history_action',{operation:'load_more',entry:'history'});
    const count = this.rows().length;
    if (count > this.limit || (this.online && this.more)) this.limit += 50;
    if (this.online && this.more && (this.limit > this.serverCount || count < this.limit))
      this.loadMore();
  }
  @State listHeight:number = 0;
  reload:(retry:boolean) => Promise<void> = async () => {};
  deleteReason:(item:LocalConversation)=>string = () => '正在连接服务，暂时无法删除。';
  onDelete: (item:LocalConversation) => void = () => {};
  back: () => void = () => {};
  open: (id: string) => void = () => {};
  @Link @Watch('refreshDirectory') device: string;
  @Link agent: string;
  @State limit: number = 50;
  @State cloud:boolean = false;
  @StorageProp('businessFormsSample') sample:boolean = false;
  @State refreshing: boolean = false;
  private scroller: Scroller = new Scroller();

  @Prop directory?:AgentDirectory = undefined;
  onDirectory:(device:string,catalog:AgentDirectory)=>void = () => {};
  private directoryKey:string = '';
  private sequence:number = 0;
  private tr(value:string):string { return interfaceText(value,this.language); }
  private cloudAvailable():boolean {
    return (this.sample || !!this.connection) && !!businessFormsConnection();
  }
  private supports(feature:string):boolean {
    const device = this.devices.find(d => d.deviceId === this.device);
    return !!device && readable(device) && device.capabilities.includes(feature) && this.capabilities.includes(feature);
  }
  @State online:boolean = true;
  private monitor?:network.NetConnection;
  private networkChanged = ():void => {
    if (!this.monitor) return;
    let online = false;
    try { online = network.getDefaultNetSync().netId > 0; } catch (_) {}
    const restored = !this.online && online;
    this.online = online;
    if (restored && this.connection) {
      this.refreshDirectory();
      this.reload(false);
    }
  };
  aboutToAppear():void {
    this.monitor = network.createNetConnection();
    this.monitor.on('netAvailable',this.networkChanged);
    this.monitor.on('netLost',this.networkChanged);
    this.monitor.register(() => {});
    this.networkChanged();
    this.refreshDirectory();
  }
  aboutToDisappear():void {
    this.sequence++;
    this.directoryKey = '';
    this.monitor?.unregister(() => {});
    this.monitor = undefined;
  }
  private async refreshDirectory():Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const key = conn && this.supports('session_agent_v1') && this.supports('agent_catalog_v1') ?
      JSON.stringify([conn.origin,conn.owner,conn.headers,this.device]) : '';
    if (key === this.directoryKey) return;
    const seq = ++this.sequence;
    this.directoryKey = key;
    if (!key || !conn) return;
    try {
      const catalog = await readAgentDirectory(historyRequest(conn),this.device);
      if (seq === this.sequence && conn === AppStorage.get<InputConnection>('remoteInputConnection')) this.onDirectory(this.device,catalog);
    } catch (_) { if (seq === this.sequence) this.directoryKey = ''; }
  }
  private choices(forAgents: boolean): FilterChoice[] {
    const options = new Map<string,string>();
    if (!forAgents) {
      this.devices.filter(readable).forEach((d: Desktop) => options.set(d.deviceId,deviceName(d)));
    }
    for (const session of this.sessions) {
      if (forAgents && this.device && this.device !== session.deviceId) { continue; }
      const id = forAgents ? session.agentId : session.deviceId;
      if (id) { options.set(id,forAgents ? session.agentName || this.tr('当前 Agent') : session.deviceName || id); }
    }
    if (forAgents) {
      this.directory?.items.forEach(item => options.set(item.agentId,item.name));
      if (this.agent && !options.has(this.agent)) options.set(this.agent,this.tr('当前 Agent'));
    }
    const rows: FilterChoice[] = [];
    options.forEach((name: string,id: string) => rows.push({id:id,name:name}));
    rows.sort((a:FilterChoice,b:FilterChoice) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    rows.unshift({id:'',name:this.tr('全部')});
    return rows;
  }
  private rows(): LocalConversation[] {
    const agent = this.supports('session_agent_v1') ? this.agent : '';
    return this.sessions.filter((item: LocalConversation) => (!this.device || item.deviceId === this.device) &&
      (!agent || item.agentId === agent)).sort((a: LocalConversation,b: LocalConversation) =>
      (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0));
  }
  private preview(item: LocalConversation): string {
    if (item.preview !== undefined) { return item.preview.replace(/\*\*|__/g,'').replace(/\s+/g,' ').trim(); }
    for (let i = item.messages.length - 1; i >= 0; i--) {
      const message = item.messages[i];
      const text = (message.text || (message.blocks ?? []).filter(b =>
        b.type === 'markdown' || b.type === 'text').map(b => b.text ?? '').join(' ')).trim();
      if (text) { return text.replace(/\*\*|__/g,'').replace(/\s+/g,' '); }
    }
    return '';
  }
  private selectFilter(forAgents:boolean,id:string):void {
    if (id === (forAgents ? this.agent : this.device)) return;
    analytics.record('history_action',{operation:forAgents ? 'filter_agent' : 'filter_device',
      outcome:id ? 'selected' : 'all'});
    if (forAgents) { this.agent = id; } else { this.device = id; this.agent = ''; }
    this.limit = 50; this.scroller.scrollTo({xOffset:0,yOffset:0});
    if (this.online) this.reload(false);
  }
  @Builder
  filters(forAgents: boolean) {
    Row({space:10}) {
      Row({space:5}) {
        Image(forAgents ? $r('app.media.agent_avatar_brain') : $r('app.media.drawer_computer')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
        Text(forAgents ? 'Agent' : this.tr('电脑')).fontSize(13).fontColor($r('app.color.secondary')).maxLines(1)
      }.constraintSize({minWidth:58})
      Scroll() {
        Row({space:8}) {
          ForEach(this.choices(forAgents),(choice: FilterChoice) => {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Text(choice.name).maxLines(1).fontSize(14).fontWeight(FontWeight.Medium)
                .padding({left:10,right:10,top:8,bottom:8}).borderRadius(10)
                .fontColor(choice.id === (forAgents ? this.agent : this.device) ? $r('app.color.ink') : $r('app.color.secondary'))
                .backgroundColor(choice.id === (forAgents ? this.agent : this.device) ? $r('app.color.history_filter_selected') : Color.Transparent)
            }.constraintSize({minWidth:48,minHeight:48}).padding(0).backgroundColor(Color.Transparent)
              .accessibilitySelected(choice.id === (forAgents ? this.agent : this.device)).onClick(() => {
                if (choice.id !== (forAgents ? this.agent : this.device)) playTapFeedback();
                this.selectFilter(forAgents,choice.id);
              })
          },(choice: FilterChoice) => choice.id)
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).layoutWeight(1)
    }.width('100%').padding({left:16,right:16})
  }
  @Builder
  moreButton() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      if (this.syncing) { ActivityIndicator() }
      else { Text(this.tr('显示更多')).fontSize(14).fontColor($r('app.color.history_neutral')) }
    }.id('history-next-page').width('100%').constraintSize({minHeight:44}).backgroundColor(Color.Transparent)
      .enabled(!this.syncing && !this.refreshing).onClick(() => this.nextPage(true))
  }
  build() {
    Column({space:4}) {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('会话历史')).width('100%').padding({left:48,right:48}).textAlign(TextAlign.Center)
          .fontSize(17).lineHeight('24fp').fontWeight(600)
        Button({type:ButtonType.Circle,stateEffect:false}) { glassBackFace() }
          .padding(0).id('history-back').width(48).height(48).backgroundColor(Color.Transparent).accessibilityText(this.tr('返回')).onClick(this.back)
        if (this.cloudAvailable()) {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            Stack() {
              Image(this.cloud ? $r('app.media.search_cloud') : $r('app.media.drawer_computer')).width(20).height(20)
                .colorFilter(iconTint($r('app.color.ink')))
            }.width(40).height(40).borderRadius(20).attributeModifier(glassControl)
          }.align(Alignment.End).width(48).height(48).padding(0).backgroundColor(Color.Transparent)
            .accessibilityText(this.tr(this.cloud ? '当前云端，切换到电脑' : '当前电脑，切换到云端'))
            .onClick(() => { playTapFeedback(); this.cloud = !this.cloud; })
        }
      }.width('100%').constraintSize({minHeight:56}).padding(navigationPadding())
      if (this.cloud && this.cloudAvailable()) {
        CloudHistoryList({account:this.businessAccount,sample:this.sample,online:this.online})
      } else {
      this.filters(false)
      if (this.supports('session_agent_v1')) { this.filters(true) }
      if (!this.online && this.rows().length) {
        Text(this.tr('网络不可用，请检查网络连接。')).fontSize(13).width('100%')
          .padding({left:16,right:16,top:6,bottom:6}).fontColor($r('app.color.history_neutral'))
      }
      Refresh({refreshing:$$this.refreshing,builder:refreshIndicator}) {
        List({space:12,scroller:this.scroller}) {
          if (!this.rows().length) {
            ListItem() {
              Column() {
                if (!this.online) {
                  ReadStateContent({icon:$r('app.media.device_wifi_off'),title:this.tr('暂时无法加载会话'),
                    message:this.tr('网络不可用，联网后将自动加载。')})
                } else if (this.syncing && !this.refreshing) {
                  Row({space:12}) {
                    ActivityIndicator()
                    Text(this.tr('正在同步会话…')).fontSize(16).fontColor($r('app.color.secondary'))
                  }
                } else if (this.failed) {
                  ReadStateContent({icon:$r('app.media.reply_alert_circle'),title:this.tr('暂时无法加载会话'),
                    message:this.tr('暂时无法完成操作，请稍后重试'),controlId:'history-reload',retryLabel:this.tr('重新加载'),
                    retryEnabled:!this.syncing && !this.refreshing,retry:() => this.reload(true)})
                } else if (this.more) {
                  this.moreButton()
                } else {
                  ReadStateContent({icon:$r('app.media.drawer_messages'),title:this.tr('暂无远程会话'),
                    message:this.tr('电脑端同步的会话会显示在这里')})
                }
              }.width('100%').constraintSize({minHeight:Math.max(0,this.listHeight-22)}).justifyContent(FlexAlign.Center)
            }
          }
          ForEach(this.rows().slice(0,this.limit),(item: LocalConversation) => {
            ListItem() {
              SessionActionItem({controlId:'history-task-'+item.id,history:true,reason:this.deleteReason(item),
                open:() => { playTapFeedback('primary'); this.open(item.id); },remove:() => this.onDelete(item)}) {
                HistorySessionCard({item:item,preview:this.preview(item),failedUnread:this.unreadFailed.includes(item.id),
                  completedUnread:this.unreadDone.includes(item.id),online:this.online && this.devices.some(d => d.deviceId === item.deviceId && d.connectionStatus === 'online')})
              }
            }
          },(item: LocalConversation) => JSON.stringify([item.id,item.isForked,item.title,item.updatedAt,item.deviceHostName,item.deviceName,item.agentName,item.statusLabel,this.preview(item)]))
          if (this.online && this.more && !this.failed && this.rows().length && this.rows().length <= this.limit) {
            ListItem() { this.moreButton() }
          }
          if (this.online && this.failed && this.rows().length) {
            ListItem() {
              ReadRetryRow({label:this.tr('加载失败，点击重试'),controlId:'history-more-retry',
                retryEnabled:!this.syncing && !this.refreshing,retry:() => this.reload(true)})
            }
          }
        }.width('100%').height('100%').padding({left:16,right:16,top:6,bottom:16})
          .onAreaChange((_old,area) => { this.listHeight = Number(area.height); })
          .onScrollIndex((_first: number,last: number) => {
            if (last >= this.limit - 3 && (this.limit < this.rows().length || this.more)) this.nextPage();
          })
      }.layoutWeight(1).onRefreshing(async () => { try { if (this.online && !this.syncing) { this.directoryKey = ''; this.refreshDirectory(); await this.reload(false); } } finally { this.refreshing = false; } })
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
  }
}
