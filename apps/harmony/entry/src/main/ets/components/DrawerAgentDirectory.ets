import { glassMenu } from './GlassSurface';
import { discoveryRead } from '../model/RemoteDiscovery';
import { moreHorizontalIcon } from './MoreHorizontalIcon';
import { SystemBarLayer } from '../model/AppTheme';
import { drawerAttentionBadge, drawerFailureBadge } from './DrawerStatusBadges';
import { playTapFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { router } from '@kit.ArkUI';
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { Desktop,deviceName,openable } from '../model/DesktopCatalog';
import { LocalConversation } from '../model/Conversation';
import { AgentDirectory,agentLabel,loadAgentDirectory,usableAgent } from '../model/AgentCatalog';
import { desktopConnection } from '../model/AgentSettingsRequest';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { DrawerAgent,drawerAgents,drawerAgentId,otherAgentBadge } from '../model/DrawerAgents';
import { interfaceText } from '../model/InterfaceText';
import { AgentAvatar } from './AgentAvatar';

type DirectorySection = 'pinned' | 'active' | 'history';

@Component
export struct DrawerAgentDirectory {
  private directoryBars = new SystemBarLayer();
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @Prop @Watch('refreshRows') device:Desktop;
  @Prop @Watch('refreshRows') multi:boolean = false;
  @Prop @Watch('refreshRows') sessions:LocalConversation[] = [];
  @Prop @Watch('refreshRows') unreadDone:string[] = [];
  @Prop @Watch('refreshRows') unreadFailed:string[] = [];
  @State @Watch('refreshRows') now:number = Date.now();
  private tick:number = -1;
  @Prop @Watch('publishSelection') selected:string = '';
  @Prop cloudAttention:boolean = false;
  all:()=>void = () => {};
  home:(id:string,fresh:boolean)=>void = () => {};
  selectionChanged:(device:string,id:string,label:string,canCreate:boolean,multi:boolean)=>void = () => {};
  choose:(agent:DrawerAgent,multi:boolean)=>void = () => {};
  @StorageProp('appLanguage') @Watch('publishSelection') language:string = 'zh-Hans';
  @Prop @Watch('refreshRows') catalog?:AgentDirectory = undefined;
  onDirectory:(device:string,catalog:AgentDirectory)=>void = () => {};
  @BuilderParam header:(openDirectory?:()=>void)=>void;
  @State open:boolean = false;
  @State query:string = '';
  @State @Watch('refreshRows') pins:string[] = [];
  private scope:string = '';
  private live:boolean = false;
  private tr(s:string):string { return interfaceText(s,this.language); }
  @State rows:DrawerAgent[] = [];
  private refreshRows():void {
    this.rows = drawerAgents(this.device.deviceId,this.sessions,this.catalog,this.pins,this.unreadDone,this.unreadFailed,this.now,this.multi);
    if (this.rows.length < 6) this.query = '';
    if (this.rows.length < 2) this.open = false;
    this.publishSelection();
  }
  private publishSelection():void {
    if (!this.selected || !this.current()) return;
    const agent = this.rows.find(a => a.id===this.selected);
    if (agent) this.selectionChanged(this.device.deviceId,agent.id,this.label(agent),this.canCreate(agent),this.multi);
    else if (this.catalog?.syncStatus==='ready') this.all();
  }
  private label(a:DrawerAgent):string { return agentLabel(a.id,a.name,a.main,this.tr('主 Agent')); }
  private matches():DrawerAgent[] {
    const q = this.query.trim().toLowerCase();
    return this.rows.filter(a => [a.name,a.id,this.label(a)].some(v => v.toLowerCase().includes(q)));
  }
  private current():boolean {
    const conn = desktopConnection();
    return this.live && !!conn && this.scope===JSON.stringify([conn.origin,conn.owner,this.device.deviceId]);
  }
  private store():preferences.Preferences {
    return preferences.getPreferencesSync(this.getUIContext().getHostContext() as common.UIAbilityContext,{name:'drawer_agent_pins'});
  }
  private pinKey():string {
    const conn = desktopConnection();
    return JSON.stringify([conn?.origin,conn?.owner,this.device.deviceId]);
  }
  aboutToAppear():void {
    this.live = true; this.refreshRows();
    this.tick = setInterval(() => { this.now = Date.now(); },60000);
    const conn = desktopConnection();
    if (!conn) return;
    // Registration owner includes device and data generation. The bearer can
    // rotate in place while this directory remains mounted.
    this.scope = JSON.stringify([conn.origin,conn.owner,this.device.deviceId]);
    this.pins = this.readPins();
    loadAgentDirectory(discoveryRead(conn,historyRequest(conn)),this.device.deviceId).then(c => {
      if (this.current() && c && (!conn.accountOwner || desktopConnection() === conn)) this.onDirectory(this.device.deviceId,c);
    }).catch(() => {});
  }
  aboutToDisappear():void { this.directoryBars.hide(); clearInterval(this.tick); this.live = false; this.open = false; }
  private readPins():string[] {
    const value = this.store().getSync(this.pinKey(),[]);
    if (!Array.isArray(value)) return [];
    return (value as string[]).filter((id:string) => typeof id === 'string' && !!id);
  }
  private pin(a:DrawerAgent):void {
    if (!this.current() || !this.rows.some(row => row.id === a.id)) return;
    const pins = this.readPins();
    this.pins = pins.includes(a.id) ? pins.filter(id => id!==a.id) : pins.concat(a.id);
    const store = this.store();
    store.putSync(this.pinKey(),this.pins);
    store.flush().catch(() => { console.warn('Unable to persist Agent pins'); });
    playTapFeedback();
  }
  private settings(item:DrawerAgent):void {
    const conn = desktopConnection();
    const a = this.rows.find(row => row.id === item.id);
    if (!this.current() || !conn || !a || a.history) return;
    playTapFeedback();
    this.open = false;
    router.pushUrl({url:'pages/AgentSettings',params:{owner:conn.owner,origin:conn.origin,device:this.device.deviceId,
      deviceName:deviceName(this.device),deviceStatus:this.device.connectionStatus,agent:a.id,name:this.label(a),main:a.main,icon:a.icon,
      agents:this.catalog?.items,modelLabel:this.catalog?.items.find(item => item.agentId===a.id)?.defaultModelLabel || ''}});
  }
  @Builder
  actionItem(label:string, icon:Resource|undefined, activate:()=>void, divider:boolean = false) {
    MenuItem() {
      Column() {
        if (divider) { Divider().strokeWidth(0.5).color($r('app.color.action_menu_border')).margin({left:16,right:16,top:4,bottom:4}) }
        Row({space:14}) {
          if (icon) {
            Image(icon).width(21).height(21).colorFilter(iconTint($r('app.color.ink')))
          } else {
            moreHorizontalIcon(21,$r('app.color.ink'))
          }
          Text(this.tr(label)).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink')).layoutWeight(1)
        }.width('100%').padding({left:20,right:20,top:8,bottom:8}).constraintSize({minHeight:46})
      }.width('100%')
    }.accessibilityText(this.tr(label)).onClick(activate)
  }

  @Builder
  actions(a:DrawerAgent) {
    Menu() {
      this.actionItem(this.pins.includes(a.id) ? '取消置顶' : '置顶 Agent',
        this.pins.includes(a.id) ? $r('app.media.drawer_menu_pin_slash') : $r('app.media.drawer_pushpin'), () => this.pin(a))
      if (!a.history) { this.actionItem('Agent 设置', undefined, () => this.settings(a),true) }
    }.width(240).constraintSize({maxWidth:'calc(100% - 24vp)'})
      .attributeModifier(glassMenu)
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:26}).borderRadius(26)
  }
  private sectionRows(section:DirectorySection):DrawerAgent[] {
    return this.matches().filter(agent => {
      const pinned = !this.query.trim() && this.pins.includes(agent.id);
      if (section === 'pinned') return pinned;
      return !pinned && agent.history === (section === 'history');
    });
  }
  @Builder
  group(section:DirectorySection) {
    if (this.sectionRows(section).length) {
      Column({space:6}) {
        if (section !== 'active' || this.sectionRows('pinned').length > 0) {
          Text(this.tr(section === 'active' ? '其他 Agent' : section === 'history' ? '仅历史记录' : '已置顶'))
            .id('directory-title-'+section).width('100%').fontSize(12).fontWeight(600).lineHeight('17fp')
            .fontColor($r('app.color.secondary')).padding({left:6})
        }
        Column() {
          ForEach(this.sectionRows(section),(a:DrawerAgent,index:number) => {
            if (index > 0) { Divider().margin({left:58}).strokeWidth(0.5).color($r('app.color.profile_separator')) }
            Row() {
              Row({space:12}) {
                AgentAvatar({icon:a.icon,main:a.main,diameter:32})
                Column() {
                  Text(this.label(a)).fontSize(15).lineHeight('20fp').fontWeight(this.selected===a.id ? 600 : 500).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
                  if (a.reason) { Text(this.tr(a.reason)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')) }
                }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                if (a.badge==='failed') {
                  drawerFailureBadge(this.tr('执行失败'))
                } else if (a.badge==='attention') {
                  drawerAttentionBadge(this.tr('待确认'))
                } else if (a.badge==='unread') {
                  Circle().width(8).height(8).foregroundColor($r('app.color.unread_done')).accessibilityText(this.tr('已完成，未查看'))
                }
              }.id('directory-row-'+a.id).constraintSize({minHeight:52}).padding({left:14,right:4,top:9,bottom:9}).layoutWeight(1).onClick(() => {
                if (this.current()) { this.open = false; this.openAgent(a); }
              }).bindContextMenu(this.actions(a),ResponseType.LongPress,{placement:Placement.BottomLeft})
              Button({type:ButtonType.Circle,stateEffect:false}) {
                if (this.pins.includes(a.id)) {
                  Image($r('app.media.drawer_pushpin_filled')).width(15).height(15).rotate({angle:35})
                } else {
                  Image($r('app.media.drawer_pushpin')).width(15).height(15).colorFilter(iconTint($r('app.color.profile_menu_arrow')))
                }
              }.id('directory-pin-'+a.id).width(38).height(44).padding(0).backgroundColor(Color.Transparent)
                .accessibilityText(this.tr(this.pins.includes(a.id) ? '取消置顶' : '置顶 Agent')).onClick(() => this.pin(a))
              if (!a.history) {
                Button({type:ButtonType.Circle,stateEffect:false}) {
                  moreHorizontalIcon(16.8,$r('app.color.profile_menu_arrow'))
                }.id('directory-settings-'+a.id).width(38).height(44).padding(0).backgroundColor(Color.Transparent)
                  .accessibilityText(this.tr('Agent 设置')).onClick(() => this.settings(a))
              }
            }.width('100%').padding({right:8})
          },(a:DrawerAgent,index:number) => JSON.stringify([a,index === 0]))
        }.width('100%').borderRadius(18).backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:18})
      }.width('100%')
    }
  }
  @Builder
  sheet() {
    Column() {
      Row() {
        Text(this.tr('我的 Agent')).layoutWeight(1).fontSize(17).lineHeight('24fp').fontWeight(600)
        Button({type:ButtonType.Circle}) {
          Stack() {
            Image($r('app.media.close')).width(13).height(13).colorFilter(iconTint($r('app.color.secondary')))
          }.width(30).height(30).borderRadius(15).backgroundColor($r('app.color.device_secondary_surface'))
        }.width(44).height(44).padding(0).backgroundColor(Color.Transparent).id('directory-close')
          .accessibilityText(this.tr('关闭')).onClick(() => { this.open = false; })
      }.width('100%').padding({left:20,right:10,bottom:this.rows.length>=6 ? 6 : 8})
        .parallelGesture(TapGesture().onAction(() => this.getUIContext().getFocusController().clearFocus()))
      if (this.rows.length>=6) {
        Row({space:8}) {
          Image($r('app.media.drawer_search')).width(15.75).height(15.75).colorFilter(iconTint($r('app.color.profile_menu_arrow')))
          TextInput({text:this.query,placeholder:this.tr('搜索 Agent')}).id('directory-search').layoutWeight(1)
            .placeholderColor($r('app.color.profile_secondary')).fontColor($r('app.color.ink')).caretColor($r('app.color.ink'))
            .height(38).fontSize(14).padding(0).backgroundColor(Color.Transparent).onChange(v => { this.query = v; })
          if (this.query.length) {
            Button({type:ButtonType.Circle,stateEffect:false}) {
              Image($r('app.media.directory_clear')).width(16.8).height(16.8)
            }.id('directory-clear').width(36).height(36).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText(this.tr('清除搜索')).onClick(() => { this.query = ''; })
          }
        }.width('calc(100% - 32vp)').padding({left:12,right:12}).margin({bottom:12}).borderRadius(11)
          .backgroundColor($r('app.color.device_secondary_surface'))
      }
      Scroll() {
        Column({space:16}) {
          if (!this.matches().length) {
            Column({space:8}) {
              Image($r('app.media.drawer_search')).width(25.2).height(25.2).colorFilter(iconTint($r('app.color.profile_menu_arrow')))
              Text(this.tr('没有匹配的 Agent')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
            }.width('100%').padding({top:48})
          }
          this.group('pinned')
          this.group('active')
          this.group('history')
        }.width('100%').padding({left:16,right:16,top:this.rows.length>=6 ? 0 : 4,bottom:24})
      }.layoutWeight(1).width('100%').align(Alignment.Top)
        .parallelGesture(TapGesture().onAction(() => this.getUIContext().getFocusController().clearFocus()))
    }.width('100%').height('100%')
  }
  private canCreate(a:DrawerAgent):boolean {
    const entry = this.catalog?.items.find(item => item.agentId===a.id);
    return openable(this.device) && this.catalog?.syncStatus==='ready' && !!entry && usableAgent(entry);
  }
  private openAgent(a:DrawerAgent):void {
    if (!this.current()) return;
    const current = this.rows.find(row => row.id===a.id);
    if (!current) return;
    playTapFeedback(current.history ? 'selection' : 'primary');
    if (current.history) this.choose(current,this.multi);
    else this.home(current.id,false);
  }
  private allBadge():string {
    const unassigned = this.sessions.filter(row => row.deviceId===this.device.deviceId && !drawerAgentId(row,this.catalog,this.multi));
    return otherAgentBadge(this.rows,this.selected,unassigned,this.unreadDone,this.unreadFailed,this.cloudAttention,this.now);
  }
  @Builder
  tileMenu(a:DrawerAgent) {
    Menu() {
      if (!a.history) { this.actionItem('进入主页', $r('app.media.drawer_menu_open_space'), () => this.openAgent(a)) }
      this.actionItem(this.pins.includes(a.id) ? '取消置顶' : '置顶 Agent',
        this.pins.includes(a.id) ? $r('app.media.drawer_menu_pin_slash') : $r('app.media.drawer_pushpin'), () => this.pin(a),!a.history)
      if (this.canCreate(a)) { this.actionItem('新建任务', $r('app.media.drawer_compose'), () => { if (this.current() && this.rows.some(row => row.id===a.id && !row.history) && this.canCreate(a)) { playTapFeedback('primary'); this.home(a.id,true); } },true) }
    }.width(240).constraintSize({maxWidth:'calc(100% - 24vp)'})
      .attributeModifier(glassMenu)
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:26}).borderRadius(26)
  }
  @Builder
  badge(value:string,pinned:boolean) {
    if (value==='failed') {
      drawerFailureBadge(this.tr('执行失败'),12)
    } else if (value==='attention' || value==='unread') {
      Circle().width(6).height(6).foregroundColor(value==='attention' ? $r('app.color.drawer_attention') : $r('app.color.unread_done'))
        .accessibilityText(this.tr(value==='attention' ? '待确认' : '已完成，未查看'))
    } else if (pinned) {
      Image($r('app.media.drawer_pushpin_filled')).width(9).height(9).rotate({angle:35}).opacity(0.6)
    }
  }
  @Builder
  tile(a?:DrawerAgent) {
    Stack({alignContent:Alignment.Center}) {
      Column({space:7}) {
        if (a) { AgentAvatar({icon:a.icon,main:a.main,diameter:34}) }
        else {
          Stack() {
            Image(this.selected ? $r('app.media.drawer_stack') : $r('app.media.drawer_stack_selected')).width(17.85).height(17.85).colorFilter(iconTint($r('app.color.ink')))
          }.width(34).height(34).borderRadius(17).backgroundColor(this.selected ? $r('app.color.drawer_selected') : $r('app.color.surface'))
        }
        Text(a ? this.label(a) : this.tr('全部')).fontSize(12.5).lineHeight('17fp')
          .fontColor(this.selected===(a?.id || '') ? $r('app.color.ink') : $r('app.color.secondary')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
      }.padding({left:4,right:4,top:8,bottom:8})
      Row() { this.badge(a ? a.badge || '' : this.allBadge(),!!a && this.pins.includes(a.id)) }
        .align(Alignment.TopEnd).padding(5)
    }.width(a ? 76 : 64).constraintSize({minHeight:84}).borderRadius(14)
      .backgroundColor(this.selected===(a?.id || '') ? $r('app.color.drawer_selected') : Color.Transparent)
      .id(a ? 'drawer-agent-'+a.id : 'drawer-agent-all').accessibilitySelected(this.selected===(a?.id || '')).onClick(() => {
        if (!this.current()) return;
        if (!a) { playTapFeedback(this.selected ? 'selection' : 'primary'); this.all(); }
        else if (this.selected===a.id) this.openAgent(a);
        else { playTapFeedback(); this.choose(a,this.multi); }
      })
  }
  build() {
    Column() {
      if (this.rows.length>1) {
        this.header(() => { playTapFeedback(); this.query = ''; this.now = Date.now(); this.open = true; })
        Scroll() {
          Row({space:6}) {
            this.tile()
            ForEach(this.rows.slice(0,Math.max(8,this.pins.length)),(a:DrawerAgent) => {
              Column() { this.tile(a) }.bindContextMenu(this.tileMenu(a),ResponseType.LongPress,{placement:Placement.BottomLeft})
            },(a:DrawerAgent) => JSON.stringify([a,this.selected,this.pins.includes(a.id)]))
          }.padding({left:6,right:6})
        }.id('drawer-agent-strip').width('100%').align(Alignment.Start).margin({top:8,bottom:14}).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          .bindSheet($$this.open,this.sheet(),{
            borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
            maskColor:$r('app.color.profile_sheet_scrim'),onWillAppear:() => this.directoryBars.sheet(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.profile_canvas'),$r('app.color.profile_sheet_scrim')),onWillDisappear:() => this.directoryBars.hide(),width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:'50%',detents:['50%',SheetSize.LARGE],dragBar:true,radius:{topLeft:36,topRight:36},showClose:false,backgroundColor:$r('app.color.profile_canvas')})
      } else { this.header(undefined) }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
