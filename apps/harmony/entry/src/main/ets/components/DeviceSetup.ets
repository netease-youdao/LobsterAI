import { analytics } from '../model/AppAnalytics';
import { orderedDevices } from '../model/DeviceListOrder';
import { moreHorizontalIcon } from './MoreHorizontalIcon';
import { SystemBarLayer } from '../model/AppTheme';
import { deviceSetupContent, DeviceSetupContent, mobileSetupCode } from '../model/DeviceSetupGuide';
import { ActivityIndicator, refreshIndicator } from './ActivityIndicator';
import { ReadStateContent } from './ReadStateContent';
import { NoticeDialog } from './NoticeDialog';
import { deviceInfo } from '@kit.BasicServicesKit';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { desktopConnection, settingsRequest } from '../model/AgentSettingsRequest';
import { discoveryRead, StartupCapabilities } from '../model/RemoteDiscovery';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { InputConnection } from '../model/RemoteInputFile';
import { DesktopSyncDisplay } from '../model/DesktopSyncDisplay';
import { systemDateTime } from '@kit.BasicServicesKit';
import { canCreate } from '../model/RemoteContinue';
import { connection } from '@kit.NetworkKit';
import { iconTint } from './IconTint';
import { drawerMenuFace } from './DrawerMenuFace';
import { interfaceText } from '../model/InterfaceText';
import { Desktop, deviceMetadata, deviceStatus, lastSeenLabel, readable, syncOnly } from '../model/DesktopCatalog';
import { common } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';
import { pasteboard } from '@kit.BasicServicesKit';

interface MobileIdentity { shortLabel:string; registeredName?:string }
interface MobileConnectionPage { currentDevice?:MobileIdentity }

const website = 'https://lobsterai.youdao.com/';

@Component
export struct DeviceSetup {
  @Prop @Watch('syncChanged') devices: Desktop[] = [];
  @Prop used: number | undefined = undefined;
  @Prop maximum: number | undefined = undefined;
  @Prop presenceAvailable: boolean | undefined = undefined;
  @Prop loaded:boolean = false;
  @Prop @Watch('loadingChanged') loading: boolean = false;
  @Prop @Watch('syncFailed') error: string = '';
  @Prop selected: string = '';
  @Prop accessBusy:string = '';
  @Prop approvalPending:string = '';
  requestAccess:(d:Desktop) => void = () => {};
  retire:(d:Desktop) => void = () => {};
  @Prop submitting:boolean = false;
  use: (device: Desktop) => void = () => {};
  menu: () => void = () => {};
  check: () => void = () => {};
  @State refreshThrottled:boolean = false;
  @State pullRequested:boolean = false;
  private throttleTimer:number = -1;
  private canRefresh():boolean { return this.online && !this.loading && !this.refreshThrottled; }
  private loadingChanged():void { if (!this.loading) this.pullRequested = false; }
  private refreshManually(entry:string = 'devices'):void {
    if (!this.canRefresh()) return;
    if (entry !== 'devices_pull') playTapFeedback();
    analytics.record('device_action',{operation:'refresh',entry});
    this.pullRequested = entry === 'devices_pull';
    this.refreshThrottled = true;
    this.throttleTimer = setTimeout(() => {
      this.refreshThrottled = false;
      if (!this.loading) this.pullRequested = false;
    },3000);
    this.check();
  }
  @State narrow:boolean = false;
  @State wide: boolean = false;
  @State copied: boolean = false;
  private timer: number = -1;

  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State online:boolean = true;
  @State expanded:boolean = false;
  private net?:connection.NetConnection;
  private tr(text:string):string { return interfaceText(text,this.language); }
  private updateNetwork = ():void => {
    try { this.online = connection.hasDefaultNetSync(); } catch (_) {}
  };
  private syncDisplay = new DesktopSyncDisplay();
  private presenceDisplay = new DesktopSyncDisplay('connection');
  @State displayConnection:Map<string,string> = new Map<string,string>();
  @State displaySync:Map<string,string> = new Map<string,string>();
  private confirmationTimer:number = -1;
  private syncChanged():void {
    if (!this.devices.length) this.expanded = false;
    if (!this.devices.some(d => d.deviceId === this.managementId)) this.managementId = '';
    const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    this.syncDisplay.update(this.devices,now);
    this.presenceDisplay.update(this.devices,now);
    this.publishSync();
  }
  private syncFailed():void {
    if (this.error) { this.presenceDisplay.confirmationFailed(); this.syncDisplay.confirmationFailed(); this.publishSync(); }
  }
  private publishSync():void {
    const statuses = new Map<string,string>();
    const connections = new Map<string,string>();
    for (const d of this.devices) {
      statuses.set(d.deviceId,this.syncDisplay.status(d));
      connections.set(d.deviceId,this.presenceDisplay.status(d));
    }
    this.displayConnection = connections;
    this.displaySync = statuses;
    if (!this.syncDisplay.needsConfirmation && !this.presenceDisplay.needsConfirmation) {
      clearTimeout(this.confirmationTimer);
      this.confirmationTimer = -1;
    } else if (this.confirmationTimer === -1) {
      this.confirmationTimer = setTimeout(() => {
        this.confirmationTimer = -1;
        const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
        this.syncDisplay.expire(now);
        this.presenceDisplay.expire(now);
        this.publishSync();
        if (this.online && !this.loading) this.check();
      },4000);
    }
  }
  aboutToAppear():void {
    this.identityChanged();
    this.syncChanged();
    this.net = connection.createNetConnection();
    this.net.on('netAvailable',this.updateNetwork);
    this.net.on('netLost',this.updateNetwork);
    this.net.register(() => {});
    this.updateNetwork();
  }
  aboutToDisappear(): void { this.helpDialog?.close(); this.identityEpoch++; clearTimeout(this.codeTimer); this.managementId = ''; clearTimeout(this.confirmationTimer); clearTimeout(this.timer); clearTimeout(this.throttleTimer); this.net?.unregister(() => {}); }
  @Builder
  glyph(icon:Resource,size:number,tint:ResourceColor = $r('app.color.ink')) {
    Image(icon).width(size).height(size).scale({x:1.05,y:1.05}).colorFilter(iconTint(tint))
  }

  @StorageProp('remoteInputConnection') @Watch('identityChanged') account?:InputConnection = undefined;
  @State mobileIdentity?:MobileIdentity = undefined;
  @State copiedCode:boolean = false;
  private identityEpoch:number = 0;
  private codeTimer:number = -1;
  private identityChanged():void {
    const label = mobileSetupCode(desktopConnection()?.mobileShortLabel);
    this.mobileIdentity = label ? {shortLabel:label,registeredName:deviceInfo.productModel.slice(0,100)} : undefined;
    this.copiedCode = false;
    clearTimeout(this.codeTimer);
    this.readMobileIdentity();
  }
  private async readMobileIdentity():Promise<void> {
    const epoch = ++this.identityEpoch;
    const conn = desktopConnection();
    const label = mobileSetupCode(conn?.mobileShortLabel);
    if (!conn || !label) return;
    const current = ():boolean => {
      const active = desktopConnection();
      return this.identityEpoch === epoch && conn.owner === active?.owner && conn.origin === active?.origin && label === mobileSetupCode(active?.mobileShortLabel);
    };
    try {
      // Other screens can share capability discovery even after this page is dismissed.
      const discover = discoveryRead(conn,historyRequest(conn));
      const caps = JSON.parse(await discover('/api/remote/v1/capabilities')) as StartupCapabilities;
      if (!current() || !Array.isArray(caps.capabilities) || !caps.capabilities.includes('mobile_connection_management_v1') ||
          caps.mobileConnectionPolicy?.managementAvailable !== true) return;
      const get = settingsRequest(conn,current);
      const response = JSON.parse(await get('/api/remote/v1/mobile-connections?limit=50')) as MobileConnectionPage;
      const device = response.currentDevice;
      if (current() && device && mobileSetupCode(device.shortLabel) === label) {
        this.mobileIdentity = {shortLabel:label,registeredName:device.registeredName?.trim() || deviceInfo.productModel.slice(0,100)};
      }
    } catch (_) { /* Older servers may have no mobile connection information. */ }
  }
  private mobileLabel(device:MobileIdentity):string {
    return this.language === 'en' ? 'This phone: '+device.registeredName+' · ID '+device.shortLabel :
      '此手机：'+device.registeredName+' · 识别码 '+device.shortLabel;
  }
  private async copyMobileCode(code:string):Promise<void> {
    const epoch = this.identityEpoch;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,code));
      if (epoch !== this.identityEpoch) return;
      clearTimeout(this.codeTimer); this.copiedCode = true;
      this.codeTimer = setTimeout(() => { this.copiedCode = false; },2000);
      playCopyFeedback();
    } catch (_) { if (epoch === this.identityEpoch && !this.copiedCode) this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')}); }
  }
  @Builder
  currentMobileCard(device:MobileIdentity) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:8}) {
        this.glyph($r('app.media.device_phone'),14,$r('app.color.supporting_icon'))
        Text(this.mobileLabel(device)).layoutWeight(1).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
        if (this.copiedCode) {
          Image($r('app.media.device_check')).id('mobile-id-copied').width(14).height(14).scale({x:1.05,y:1.05}).accessibilityLevel('no').colorFilter(iconTint($r('app.color.cloud_online')))
        } else {
          Image($r('app.media.preview_copy')).id('mobile-id-copy').width(14).height(14).scale({x:1.05,y:1.05}).accessibilityLevel('no').colorFilter(iconTint($r('app.color.supporting_icon')))
        }
      }.width('100%').padding({left:12,right:12})
    }.id('current-mobile-code').constraintSize({minHeight:44}).width('100%').padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(this.mobileLabel(device)+', '+this.tr(this.copiedCode ? '设备识别码已复制' : '复制设备识别码'))
      .onClick(() => this.copyMobileCode(device.shortLabel))
  }
  private async copy(): Promise<void> {
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,website));
      clearTimeout(this.timer); this.copied = true;
      this.timer = setTimeout(() => { this.copied = false; },2000);
      playCopyFeedback();
    } catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')}); }
  }
  private async share(): Promise<void> {
    const data = new systemShare.SharedData({utd:'general.plain-text',
      content:this.tr('在电脑浏览器打开下载 LobsterAI，即可用手机远程控制电脑执行任务：')+' '+website});
    try {
      await new systemShare.ShareController(data).show(this.getUIContext().getHostContext() as common.UIAbilityContext,{});
    } catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('分享失败')}); }
  }
  @Builder
  item(title: string, subtitle: string) {
    Column() {
      Text(this.tr(title)).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium)
      Text(this.tr(subtitle)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
    }.alignItems(HorizontalAlign.Start)
  }
  @Builder
  feature(icon:Resource,title:string,detail:string) {
    Row({space:12}) { this.glyph(icon,18); this.item(title,detail) }.alignItems(VerticalAlign.Top)
  }
  @Builder
  introduction(compact:boolean = false) {
    Column({space:12}) {
      if (compact) {
        Button({ type: ButtonType.Normal, stateEffect: false }) {
          Row({space:12}) {
            Stack() { this.glyph($r('app.media.add'),16) }
              .width(38).height(38).borderRadius(11).backgroundColor($r('app.color.device_auxiliary'))
            Column() {
              Text(this.tr('连接另一台电脑')).fontColor($r('app.color.ink')).fontSize(15.5).fontWeight(600)
              Text(this.tr('在公司或家里电脑安装，多机统一管理')).fontSize(12.5).fontColor($r('app.color.secondary'))
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Image($r('app.media.down')).width(16).height(16).scale({x:1.05,y:1.05}).rotate({angle:this.expanded ? 180 : 0})
              .colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
          }.width('100%')
        }.id('device-download-toggle').width('100%').constraintSize({ minHeight: 44 }).padding(0)
          .backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('连接另一台电脑') + (this.language === 'en' ? ', ' : '，') + this.tr(this.expanded ? '收起' : '展开'))
          .onClick(() => { playTapFeedback(); this.expanded = !this.expanded; })
      } else {
      Text(this.tr('电脑远程控制')).fontSize(12.5).lineHeight('17fp')
      Text(this.tr('把电脑变成你的随身 AI 工作站')).fontSize(26).lineHeight(34).fontWeight(FontWeight.Bold)
      Text(this.tr('手机随时派发任务，直接指挥电脑执行并验收结果。')).fontSize(14).lineHeight('20fp')
      Image($r('app.media.device_management_hero')).width('100%').height(184).objectFit(ImageFit.Contain).accessibilityLevel('no')
      this.feature($r('app.media.device_folder_filled'),'操作本地文件与代码库','直接读写电脑里的文档、表格与项目目录')
      this.feature($r('app.media.device_terminal'),'调用本机工具与运行环境','在你的电脑上执行命令、脚本与本地工作流')
      this.feature($r('app.media.device_check_circle_filled'),'后台长时执行，手机随时审批','离开工位也能实时查看进度并远程确认操作')
      }
      if (!compact || this.expanded) {
      if (compact) { Divider().strokeWidth(0.5).color($r('app.color.border')); Text(this.tr('在电脑端安装 LobsterAI、登录同一账号并开启“手机控制电脑”，回到此页刷新即可自动关联。')).fontSize(12.5).lineHeight('17fp') }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:8}) {
          this.glyph($r('app.media.device_share'),16,$r('app.color.primary_action_text'))
          Text(this.tr('发送下载链接到电脑')).fontColor($r('app.color.primary_action_text')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
        }
      }.borderRadius(12).id('device-share').width('100%').constraintSize({minHeight:44}).padding({left:12,right:12,top:8,bottom:8})
        .backgroundColor($r('app.color.primary_action_surface')).onClick(() => this.share())
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:4}) {
          Text('lobsterai.youdao.com').fontSize(14).lineHeight('20fp').layoutWeight(1).fontColor($r('app.color.ink'))
          Image(this.copied ? $r('app.media.device_check') : $r('app.media.preview_copy')).width(15).height(15).scale({x:1.05,y:1.05}).accessibilityLevel('no').colorFilter(iconTint($r('app.color.ink')))
          Text(this.tr(this.copied ? '已复制' : '复制链接')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
        }.width('100%').padding({left:12,right:12})
      }.padding(0).id('device-copy').width('100%').constraintSize({minHeight:44}).borderRadius(12).backgroundColor($r('app.color.device_auxiliary'))
        .accessibilityText('lobsterai.youdao.com, ' + this.tr(this.copied ? '已复制' : '复制链接')).onClick(() => this.copy())
      }
    }.width('100%').padding({left:compact ? 16 : 18,right:compact ? 16 : 18,top:compact ? 14 : 18,bottom:compact ? 14 : 18}).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.surface')).borderRadius(18).border({width:0.5,color:$r('app.color.border'),radius:18})
  }
  @Builder
  steps() {
    Column({space:12}) {
      Text(this.tr('3 步连接你的电脑')).fontSize(15.5).fontWeight(600)
      this.item('1.  '+this.tr('电脑安装 LobsterAI 桌面版'),'在电脑浏览器打开 lobsterai.youdao.com 下载安装')
      this.item('2.  '+this.tr('登录同一账号并开启远控'),'在电脑端设置中开启“手机控制电脑”')
      this.item('3.  '+this.tr('回到 App 立即开始遥控'),'同账号电脑会自动关联，随时切过去发任务')
      Button(this.tr(this.loading ? '正在检测电脑…' : '我已开启，检查连接'),{type:ButtonType.Normal,stateEffect:false}).borderRadius(12).fontSize(15.5).fontWeight(600).enabled(this.canRefresh()).id('device-check').width('100%').constraintSize({minHeight:44})
        .fontColor($r('app.color.ink')).backgroundColor($r('app.color.device_secondary_action')).onClick(() => this.refreshManually('devices_empty_check'))
    }.width('100%').padding(18).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.surface')).borderRadius(18).border({width:0.5,color:$r('app.color.border'),radius:18})
  }
  private needsRecovery(d:Desktop):boolean {
    return d.connection?.connectionState === 'removed' || !d.remoteEnabled || !!d.connectionBlockReason || (this.displayConnection.get(d.deviceId) ?? d.connectionStatus) !== 'online';
  }
  private currentDevice(d:Desktop):boolean { return readable(d) && d.deviceId === this.selected; }
  private primaryAction(d:Desktop):boolean { return this.currentDevice(d) && !this.needsRecovery(d); }
  private actionColor(d:Desktop):Resource {
    return this.primaryAction(d) ? $r('app.color.primary_action_text') : $r('app.color.ink');
  }
  private actionLabel(d:Desktop):string {
    const selected = this.currentDevice(d);
    if (this.needsRecovery(d)) return this.tr(selected ? '查看历史任务' : '切换到此电脑 · 查看历史');
    if (!selected) return this.tr('切换到此电脑');
    return this.tr(syncOnly(d) ? '查看同步任务' : '向此电脑发任务');
  }
  private helpDialog?: CustomDialogController;
  private showNotice(title: string, message: string): void {
    const dialogBars = new SystemBarLayer();
    this.helpDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder: NoticeDialog({bars:dialogBars, controlId:'device-notice', title: this.tr(title), message: this.tr(message), confirmLabel: this.tr('知道了') }),
      alignment: DialogAlignment.Center, customStyle: true, autoCancel: true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.helpDialog.open();
  }
  private openRecoveryHelp(d:Desktop):void {
    const message = d.connection?.resumeRequiresUpgrade ? '请先将这台电脑上的 LobsterAI 更新至支持恢复连接的版本，再进入“手机控制电脑”相关设置，恢复远程连接。完成后，回到 App，点击右上角刷新查看连接状态。' :
      d.connection?.connectionState === 'removed' ? '请在这台电脑上打开 LobsterAI，进入“手机控制电脑”相关设置，恢复远程连接。完成后，回到 App，点击右上角刷新查看连接状态。App 暂不支持直接重新连接电脑。' :
      '请确认电脑已联网，并在 LobsterAI 中检查“手机控制电脑”相关设置。如果此前断开过电脑连接，请先在电脑端恢复；若提示需要更新，请先更新电脑版。完成后回到 App，点击右上角刷新。';
    this.showNotice('如何恢复', message);
  }
  private openSyncHelp(d:Desktop):void {
    this.showNotice('记录同步异常', canCreate(d) ? '电脑当前在线，仍可正常发送新任务，但历史记录同步暂时失败。请检查电脑网络是否稳定、确认桌面版 LobsterAI 正在运行，然后回到 App 点击刷新重试。' :
      '电脑当前在线，但历史记录同步暂时失败。请检查电脑网络是否稳定、确认桌面版 LobsterAI 正在运行，然后回到 App 点击刷新重试。');
  }
  @Link managementId:string;
  @State menuX:number = 0;
  @State menuY:number = 0;
  @State opensAbove:boolean = false;
  @State menuWidth:number = 250;
  private menuActions(d:Desktop):string[] {
    const actions:string[] = [];
    if (readable(d)) actions.push('use');
    else if (!this.needsRecovery(d)) actions.push('request');
    if (this.needsRecovery(d)) actions.push('help');
    else if (this.displaySync.get(d.deviceId) === 'error' && readable(d)) actions.push('sync');
    actions.push('retire');
    return this.opensAbove ? actions.reverse() : actions;
  }
  @State menuMaxHeight:number = 1;
  private positionManagement(d:Desktop,measuredHeight?:number):void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const anchor = utils.getRectangleById('device-manage-'+d.deviceId);
    const root = utils.getRectangleById('device-screen');
    const width = ui.px2vp(root.size.width);
    const height = ui.px2vp(root.size.height);
    const right = ui.px2vp(anchor.windowOffset.x-root.windowOffset.x+anchor.size.width);
    const top = ui.px2vp(anchor.windowOffset.y-root.windowOffset.y);
    const below = top+5;
    const bottom = top+ui.px2vp(anchor.size.height)-5;
    this.menuMaxHeight = Math.max(1,height-32);
    const count = this.menuActions(d).length;
    const menuHeight = measuredHeight ?? Math.min(this.menuMaxHeight,count*46+16+(count > 1 ? 18.5 : 0));
    this.menuWidth = Math.min(250,width-32);
    this.opensAbove = menuHeight > height-16-below && bottom-16 > height-16-below;
    this.menuX = Math.max(16,Math.min(right-this.menuWidth,width-this.menuWidth-16));
    this.menuY = Math.max(16,Math.min(this.opensAbove ? bottom-menuHeight : below,height-menuHeight-16));
  }
  private showManagement(d:Desktop):void {
    playTapFeedback();
    this.positionManagement(d);
    this.managementId = d.deviceId;
  }
  private managementColor(key:string):Resource {
    return key === 'retire' ? $r('app.color.device_menu_danger') : $r('app.color.device_menu_text');
  }
  private managementLabel(d:Desktop,key:string):string {
    if (key === 'use') return this.currentDevice(d) ? '向此电脑发任务' : '切换到此电脑';
    if (key === 'request') return '申请连接授权';
    if (key === 'help') return '查看恢复方法';
    if (key === 'sync') return '查看原因';
    return '从账号移除此电脑';
  }
  private managementIcon(key:string):Resource {
    if (key === 'use') return $r('app.media.device_menu_arrow_circle');
    if (key === 'request') return $r('app.media.device_menu_link');
    if (key === 'retire') return $r('app.media.profile_cache_trash');
    return $r('app.media.profile_help_circle');
  }
  private activateManagement(d:Desktop,key:string):void {
    if (this.managementId !== d.deviceId) return;
    this.managementId = '';
    if (this.accessBusy || !this.online || (this.approvalPending === d.deviceId && !readable(d))) return;
    if (key === 'use' && !this.submitting) this.use(d);
    if (key === 'request') this.requestAccess(d);
    if (key === 'help') this.openRecoveryHelp(d);
    if (key === 'sync') this.openSyncHelp(d);
    if (key === 'retire') this.retire(d);
  }
  @Builder
  managementPanel(d:Desktop) {
    Scroll() {
    Column() {
      ForEach(this.menuActions(d),(key:string) => {
        if (key === 'retire' && !this.opensAbove && this.menuActions(d).length > 1) { Divider().strokeWidth(0.5).color($r('app.color.action_menu_border')).margin({left:24,right:24,top:9,bottom:9}) }
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Row({space:16}) {
            Stack() {
              this.glyph(this.managementIcon(key),key === 'use' ? 21.25 : (key === 'help' || key === 'sync' ? 20.5 : 22),
                this.managementColor(key))
            }.width(22).height(22).scale({y:key === 'retire' ? 1.05 : 1})
            Text(this.tr(this.managementLabel(d,key))).fontSize(17).lineHeight('24fp').fontColor(this.managementColor(key))
              .layoutWeight(1)
          }.width('100%').padding({left:32,right:32,top:8,bottom:8})
        }.id('device-action-'+key).width('100%').constraintSize({minHeight:46}).padding(0)
          .backgroundColor(Color.Transparent).enabled(key !== 'use' || !this.submitting)
          .accessibilityText(this.tr(this.managementLabel(d,key))).onClick(() => this.activateManagement(d,key))
        if (key === 'retire' && this.opensAbove && this.menuActions(d).length > 1) { Divider().strokeWidth(0.5).color($r('app.color.action_menu_border')).margin({left:24,right:24,top:9,bottom:9}) }
      },(key:string) => key)
    }.width('100%').padding({top:8,bottom:8})
    }.id('device-management-panel').width(this.menuWidth).constraintSize({maxHeight:this.menuMaxHeight})
      .scrollBar(BarState.Off).borderRadius(26).clip(true)
      .backgroundColor($r('app.color.device_menu_fill')).backdropBlur(36)
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:26})
      .onAreaChange((old,area) => {
        if (this.managementId === d.deviceId && area.height !== old.height) this.positionManagement(d,Number(area.height));
      })
      .shadow({radius:7,color:'#22000000',offsetY:2}).position({x:this.menuX,y:this.menuY})
  }
  private largeText(): boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5;
  }
  @Builder
  deviceNotice(summary:string,label:string,refresh:boolean,enabled:boolean,id:string,action:() => void) {
    Flex({direction:this.largeText() ? FlexDirection.Column : FlexDirection.Row,
      alignItems:this.largeText() ? ItemAlign.Start : ItemAlign.Center}) {
      Text(this.tr(summary)).fontColor($r('app.color.history_neutral')).width(this.largeText() ? '100%' : undefined).flexGrow(this.largeText() ? 0 : 1)
        .flexBasis(this.largeText() ? 'auto' : 0).fontSize(12.5).lineHeight('17fp')
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:3}) {
          if (refresh) { this.glyph($r('app.media.device_refresh'),12,$r('app.color.device_help_link')) }
          Text(this.tr(label)).fontSize(12.5).lineHeight('17fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.device_help_link'))
          if (!refresh) { this.glyph($r('app.media.next'),10,$r('app.color.device_help_link')) }
        }.justifyContent(FlexAlign.End)
      }.id(id).margin({left:this.largeText() ? 0 : 12,top:this.largeText() ? 4 : 0}).constraintSize({minHeight:36,minWidth:44})
        .flexShrink(0).padding(0).backgroundColor(Color.Transparent).enabled(enabled).onClick(action)
    }.width('100%').padding({left:12,right:12,top:6,bottom:6}).backgroundColor($r('app.color.device_secondary_surface')).borderRadius(12)
  }
  @Builder
  recoveryHelp(d:Desktop) {
    this.deviceNotice(d.connection?.connectionState === 'removed' ? '远程同步与控制已暂停。请在电脑端恢复后刷新此列表。' : '请检查电脑网络与远程连接',
      '恢复帮助',false,true,'device-recovery-'+d.deviceId,() => this.openRecoveryHelp(d))
  }
  @Builder
  syncNotice(d:Desktop,stale:boolean) {
    this.deviceNotice(stale ? (canCreate(d) ? '可正常发任务，最新记录可能稍后同步' : '电脑端最新记录可能稍后同步') :
      (canCreate(d) ? '仍可发任务，记录暂未更新' : '电脑端最近记录暂未更新'),stale ? '刷新' : '查看原因',
      stale,!stale || this.canRefresh(),'device-sync-'+d.deviceId,() => {
        if (stale) this.refreshManually('devices_sync_stale'); else this.openSyncHelp(d);
      })
  }
  private connected(d:Desktop):boolean { return !this.needsRecovery(d) && readable(d); }
  private statusLabel(d:Desktop):string {
    if (this.approvalPending === d.deviceId && !readable(d)) return this.tr('等待电脑确认');
    if (d.connection?.releaseState === 'pending') return this.tr('正在断开电脑连接');
    if (d.connection?.connectionState === 'removed') return this.tr('连接已断开，需在电脑端恢复');
    const presence = this.displayConnection.get(d.deviceId) ?? d.connectionStatus;
    const sync = this.displaySync.get(d.deviceId);
    const available = this.connected(d);
    const base = this.tr(available && d.syncStatus === 'syncing' ? '在线 · 同步中…' :
      available && sync === 'error' ? '在线 · 记录同步异常' :
      available && sync === 'stale' && !syncOnly(d) ? '在线可用' : deviceStatus(d,sync,presence));
    const seen = presence === 'offline' && d.remoteEnabled && !d.connectionBlockReason ?
      lastSeenLabel(d.lastSeenAt,this.language,Date.now(),true) : '';
    return seen ? base+' · '+seen : base;
  }
  private statusColor(d:Desktop,dot:boolean = false):Resource {
    if (this.approvalPending === d.deviceId && !readable(d)) return $r('app.color.drawer_attention');
    if (!this.connected(d)) return dot ? $r('app.color.profile_secondary') : $r('app.color.history_neutral');
    if (this.displaySync.get(d.deviceId) === 'error') return $r('app.color.drawer_attention');
    return dot ? $r('app.color.cloud_online') : $r('app.color.history_success');
  }
  private atLimit():boolean {
    return this.used != null && this.maximum != null && this.used >= this.maximum;
  }
  private quotaLabel():string {
    if (this.presenceAvailable === false || this.used == null || this.maximum == null) {
      return this.tr('连接名额暂不可用');
    }
    if (this.atLimit()) {
      return this.language === 'en' ? 'Computer connection slots used: '+this.used+' (maximum '+this.maximum+', including reconnect reservations)' :
        '电脑连接已占用 '+this.used+' 台（最多 '+this.maximum+' 台，含断线重连保留）';
    }
    return this.language === 'en' ? 'Up to '+this.maximum+' computers can be online at once' : '最多支持 '+this.maximum+' 台电脑同时在线';
  }
  private onlineCount():number {
    return this.used ?? this.devices.filter(d => d.connectionStatus === 'online').length;
  }
  @Builder
  computers() {
    Column({space:14}) {
      Row() {
        Text(this.tr('我的电脑')).fontSize(22).lineHeight('29fp').fontWeight(600).layoutWeight(1)
        Row({space:6}) {
          Circle().width(6).height(6).foregroundColor(this.onlineCount() > 0 ? $r('app.color.cloud_online') : $r('app.color.supporting_icon'))
          Text(this.tr('在线')+' '+this.onlineCount()+(this.maximum && this.maximum > 0 ? ' / '+this.maximum : ''))
            .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
        }.padding({left:10,right:10,top:5,bottom:5}).backgroundColor($r('app.color.surface'))
          .borderRadius(16).border({width:0.5,color:$r('app.color.border'),radius:16})
      }.width('100%').padding({left:2,right:2})
      ForEach(orderedDevices(this.devices,this.displayConnection,this.selected),(d: Desktop) => {
        Column({space:12}) {
          Row({space:12}) {
            Stack({alignContent:Alignment.TopEnd}) {
              Stack() {
                this.glyph(['darwin','macos','osx','mac'].includes((d.platform || '').trim().toLowerCase()) ?
                  $r('app.media.device_laptop') : $r('app.media.drawer_computer'),19,
                  this.connected(d) ? $r('app.color.ink') : $r('app.color.device_inactive_icon'))
              }.width(44).height(44).borderRadius(12).backgroundColor($r('app.color.device_secondary_surface'))
              Circle().id('device-status-dot-'+d.deviceId).width(9).height(9).foregroundColor(this.statusColor(d,true))
                .border({width:2,color:$r('app.color.surface'),radius:5}).translate({x:2,y:-2})
            }
            Column({space:4}) {
              Flex({direction:this.largeText() ? FlexDirection.Column : FlexDirection.Row,
                alignItems:this.largeText() ? ItemAlign.Start : ItemAlign.Center}) {
                Text(d.name?.trim() ? d.name : d.hostName || this.tr('未命名电脑')).id('device-name-'+d.deviceId)
                  .fontSize(15.5).lineHeight('22fp').fontWeight(600).maxLines(2)
                  .textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(this.largeText() ? 0 : 1)
                if (this.currentDevice(d)) {
                  Text(this.tr('当前使用')).id('device-current-'+d.deviceId).fontSize(11.5).lineHeight('16fp').fontWeight(500)
                    .flexShrink(0).margin({left:this.largeText() ? 0 : 6,top:this.largeText() ? 4 : 0})
                    .padding({left:7,right:7,top:2,bottom:2})
                    .fontColor($r('app.color.primary_action_surface')).backgroundColor($r('app.color.history_filter_selected')).borderRadius(12)
                }
              }.width('100%')
              if (deviceMetadata(d)) {
                Text(deviceMetadata(d)).fontSize(12.5).lineHeight('17fp').maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
                  .fontColor($r('app.color.history_neutral'))
              }
              Text(this.statusLabel(d)).fontSize(12.5).lineHeight('17fp').fontColor(this.statusColor(d))
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            if (this.accessBusy === d.deviceId || (this.approvalPending === d.deviceId && !readable(d))) {
              ActivityIndicator()
                .id('device-busy-'+d.deviceId).accessibilityText(this.tr('正在加载'))
            } else {
              Button({type:ButtonType.Circle,stateEffect:false}) {
                Stack() { moreHorizontalIcon(16.8,$r('app.color.history_neutral')) }
                  .width(34).height(34).borderRadius(17).backgroundColor($r('app.color.device_secondary_surface'))
              }.id('device-manage-'+d.deviceId).width(44).height(44).padding(0).backgroundColor(Color.Transparent)
                .enabled(this.online && !this.accessBusy).accessibilityText(this.tr('管理此电脑'))
                .onClick(() => this.showManagement(d))
            }
          }.width('100%').alignItems(VerticalAlign.Top)
          if (!this.needsRecovery(d) && readable(d) &&
            (this.displaySync.get(d.deviceId) === 'stale' || this.displaySync.get(d.deviceId) === 'error')) {
            this.syncNotice(d,this.displaySync.get(d.deviceId) === 'stale')
          }
          if (this.approvalPending === d.deviceId && !readable(d)) {
            Text(this.tr('请在电脑端弹窗中确认授权')).width('100%').fontSize(14).fontColor($r('app.color.secondary'))
              .padding({left:12,right:12,top:9,bottom:9}).backgroundColor($r('app.color.device_auxiliary')).borderRadius(12)
          } else if (this.needsRecovery(d)) { this.recoveryHelp(d) }
          else if (!readable(d)) {
            Button(this.tr(this.accessBusy === d.deviceId ? '连接中…' : '连接'),{type:ButtonType.Normal,stateEffect:false})
              .id('device-connect-'+d.deviceId).width('100%').constraintSize({minHeight:44}).borderRadius(12)
              .fontSize(15.5).fontWeight(600).fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
              .enabled(this.online && !this.accessBusy).onClick(() => this.requestAccess(d))
          }
          if (readable(d)) {
            if (!this.needsRecovery(d) && syncOnly(d)) { Text(this.tr('若要发送任务，请在电脑端开启“允许手机连接此电脑”。')).fontSize(12.5).lineHeight('17fp') }
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Row({space:8}) {
                Text(this.actionLabel(d)).layoutWeight(1).fontSize(14).lineHeight('20fp').fontWeight(500)
                  .fontColor(this.actionColor(d))
                this.glyph($r('app.media.device_action_arrow'),12,this.actionColor(d))
              }.width('100%').padding({left:12,right:12,top:8,bottom:8})
            }.id('device-use-' + d.deviceId).width('100%').constraintSize({minHeight:44}).padding(0)
              .borderRadius(12).backgroundColor(this.primaryAction(d) ? $r('app.color.primary_action_surface') :
                $r('app.color.device_secondary_surface')).accessibilityText(this.actionLabel(d)).enabled(!this.accessBusy && !this.submitting).onClick(() => this.use(d))
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({left:16,right:16,top:14,bottom:14})
          .backgroundColor($r('app.color.surface')).borderRadius(18).border({width:this.currentDevice(d) ? 0.75 : 0.5,
            color:this.currentDevice(d) ? $r('app.color.device_selected_border') : $r('app.color.border'),radius:18}).shadow({radius:2,offsetY:1,color:'#0B000000'})
      },(d: Desktop) => JSON.stringify(d))
      Text(this.quotaLabel()).id('device-quota').width('100%').padding({left:4,right:4})
        .fontSize(12.5).lineHeight('17fp').fontColor(this.atLimit() ? $r('app.color.drawer_attention') : $r('app.color.history_neutral'))
    }.width('100%')
  }
  @Builder
  readError() {
    if (this.online) {
      ReadStateContent({icon:$r('app.media.device_wifi_off'),title:this.tr('暂时无法加载电脑'),message:this.tr(this.error),
        controlId:'device-reload',retryLabel:this.tr('重新加载'),retryEnabled:this.canRefresh(),retry:() => this.refreshManually()})
    } else {
      ReadStateContent({icon:$r('app.media.device_wifi_off'),title:this.tr('暂时无法加载电脑'),
        message:this.tr('网络不可用，请检查网络连接。')})
    }
  }
  private content(): DeviceSetupContent {
    return deviceSetupContent({
      hasComputers: this.devices.length > 0, online: this.online, loaded: this.loaded,
      loading: this.loading, failed: !!this.error, hasConnection: !!this.account || !!desktopConnection()
    });
  }
  build() {
    Stack({alignContent:Alignment.TopStart}) {
    Column() {
      Stack() {
        Text(this.tr('连接电脑')).fontSize(17).lineHeight('24fp').fontWeight(600)
        Row() {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            drawerMenuFace()
          }.width(48).height(48).id('device-menu').backgroundColor(Color.Transparent).accessibilityText(this.tr('打开菜单')).onClick(this.menu)
          Blank()
          Button({type:ButtonType.Circle,stateEffect:false}) {
            if (this.loading && !this.pullRequested && this.content() !== 'loading') { ActivityIndicator() }
            else { this.glyph($r('app.media.device_refresh'),18) }
          }.id('device-refresh').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
            .opacity(this.loading || this.canRefresh() ? 1 : 0.45).enabled(this.canRefresh())
            .accessibilityText(this.tr(this.loading ? '正在加载' : '刷新电脑列表')).onClick(() => this.refreshManually())
        }.width('100%').padding({left:12,right:4})
      }.width('100%').height(56)
      Refresh({refreshing:this.pullRequested && this.loading,builder:refreshIndicator}) {
      Scroll() {
        Column({space:16}) {
          if (this.content() === 'error') {
            this.readError()
          } else if (this.content() === 'loading') {
            Column({space:14}) {
              ActivityIndicator()
              Text(this.tr('设备加载中')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.secondary'))
            }.id('devices-initial-loading').width('100%').padding({top:32,bottom:32})
          } else if (this.error && this.content() === 'computers') {
            Text(this.tr(this.error)).id('device-refresh-error').width('100%').padding(12).fontSize(14).lineHeight('20fp')
              .fontColor($r('app.color.login_error')).backgroundColor($r('app.color.device_error_surface')).borderRadius(8)
          }
          if (this.content() === 'computers') { this.computers() }
          if (this.devices.length > 0) { this.introduction(true) } else if (this.content() === 'guide' && this.wide) {
            Row({space:16}) {
              Column() { this.introduction() }.layoutWeight(1)
              Column() { this.steps() }.layoutWeight(1)
            }.alignItems(VerticalAlign.Top)
          } else if (this.content() === 'guide') {
            Column({space:16}) { this.introduction(); this.steps() }
          }
          if (this.mobileIdentity) { this.currentMobileCard(this.mobileIdentity) }
        }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:8,bottom:32})
          .onAreaChange((_old: Area, area: Area) => { this.wide = Number(area.width) - 32 >= 640; })
      }.align(Alignment.Top).width('100%').height('100%')
      }.pullToRefresh(this.canRefresh()).onRefreshing(() => this.refreshManually('devices_pull')).width('100%').layoutWeight(1)
    }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
      .accessibilityLevel(this.managementId ? 'no-hide-descendants' : 'auto')
    if (this.managementId && this.devices.some(d => d.deviceId === this.managementId)) {
      Button({type:ButtonType.Normal,stateEffect:false}) {}.width('100%').height('100%').backgroundColor(Color.Transparent)
        .accessibilityText(this.tr('关闭菜单')).onClick(() => { this.managementId = ''; })
      this.managementPanel(this.devices.find(d => d.deviceId === this.managementId)!)
    }
    }.width('100%').height('100%').id('device-screen').onAreaChange((old,area) => {
      this.narrow = Number(area.width) < 400;
      if (area.width !== old.width || area.height !== old.height) this.managementId = '';
    })
  }
}
