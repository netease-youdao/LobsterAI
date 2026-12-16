import { analytics } from '../model/AppAnalytics';
import { ReadStateContent,ReadRetryRow } from './ReadStateContent';
import { CloudActivityWatch } from '../model/CloudActivityWatch';
import { common } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { cloudRead, CloudReadFailure } from '../model/CloudRequest';
import { CloudAccess, cloudAccess, CloudTaskPages, SearchRow } from '../model/CloudTasks';
import { InputConnection } from '../model/RemoteInputFile';
import { interfaceText } from '../model/InterfaceText';
import { HistorySessionCard } from './HistorySessionCard';

@Component
export struct CloudHistoryList {
  @Prop @Watch('reset') account?:InputConnection = undefined;
  @Prop @Watch('reset') sample:boolean = false;
  @Prop @Watch('connectivity') online:boolean = true;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State rows:SearchRow[] = [];
  @State busy:boolean = false;
  @State refreshing:boolean = false;
  @State failed:boolean = false;
  @State more:boolean = false;
  private retryMore:boolean = false;
  private live:boolean = false;
  private activity = new CloudActivityWatch();
  private pages = new CloudTaskPages();
  private access?:CloudAccess;
  private retired = (origin:string,owner:string,env:string,id:string):void => {
    const conn = businessFormsConnection();
    if (conn?.origin === origin && conn.owner === owner && this.access?.environment === env) {
      this.pages.retire(id);
      this.rows = this.pages.rows;
    }
  };
  private tr(text:string):string { return interfaceText(text,this.language); }
  aboutToAppear():void {
    this.live = true;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.activity.mount(ctx);
    ctx.getApplicationContext().eventHub.on('cloudTaskRetired',this.retired);
    this.reset();
  }
  aboutToDisappear():void {
    this.live = false;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.activity.unmount(ctx);
    ctx.getApplicationContext().eventHub.off('cloudTaskRetired',this.retired);
  }
  private reset():void {
    this.activity.stop();
    this.pages = new CloudTaskPages();
    this.access = undefined;
    this.rows = [];
    this.more = false;
    this.failed = false;
    this.busy = false;
    this.refreshing = false;
    if (this.live) this.load(false);
  }
  private connectivity():void { if (this.live && this.online) this.load(false); }
  private async load(next:boolean,activityCurrent?:()=>boolean):Promise<void> {
    const conn = businessFormsConnection();
    if (!conn || !this.live || this.busy || (next && !this.more)) return;
    const pages = this.pages;
    const current = ():boolean => this.live && pages === this.pages && conn === businessFormsConnection();
    this.busy = true;
    this.failed = false;
    try {
      const read = cloudRead(conn);
      const access = this.access ?? cloudAccess(await read('capabilities',''));
      if (!current()) return;
      if (!access) throw new Error('云端服务暂不可用');
      this.access = access;
      this.activity.watch(conn,access,() => this.busy,active => this.load(false,active));
      if (activityCurrent) await pages.refresh(read,access,activityCurrent);
      else await pages.load(read,access,next);
      if (activityCurrent && !activityCurrent()) return;
      while (current() && !pages.rows.length && pages.cursor) await pages.load(read,access,true);
      if (current()) { this.rows = pages.rows; this.more = !!pages.cursor; }
    } catch (e) {
      if (current() && (!activityCurrent || activityCurrent())) {
        this.failed = true;
        this.retryMore = next && !(e instanceof CloudReadFailure && e.status === 410);
        if (next && !this.retryMore) { pages.cursor = ''; this.more = false; }
      }
    } finally { if (current()) this.busy = false; }
  }
  private open(row:SearchRow):void {
    const conn = businessFormsConnection();
    if (conn && this.access && this.rows.some(r => r.id === row.id))
      router.pushUrl({url:'pages/CloudTask',params:{id:row.id,title:row.title,composerWhileLoading:row.composerWhileLoading,owner:conn.owner,origin:conn.origin,environment:this.access.environment}});
  }
  build() {
    Refresh({refreshing:$$this.refreshing}) {
      List({space:12}) {
        ForEach(this.rows,(row:SearchRow) => {
          ListItem() {
            HistorySessionCard({item:row,cloud:true,preview:(row.preview || '').replace(/\*\*|__/g,'').replace(/\s+/g,' ').trim()})
          }.id('cloud-history-'+row.id).onClick(() => this.open(row))
        },(row:SearchRow) => JSON.stringify([row.id,row.title,row.preview,row.updatedAt,row.runStatus]))
        if (!this.rows.length && !this.more) {
          ListItem() {
            Column() {
              if (this.busy && !this.refreshing) {
                Row({space:12}) {
                  LoadingProgress().width(20).height(20).color($r('app.color.history_neutral'))
                  Text(this.tr('正在同步会话…')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.history_neutral'))
                }
              } else if (this.failed) {
                ReadStateContent({title:this.tr('暂时无法加载会话'),message:this.tr('暂时无法加载云端任务，请重试'),
                  controlId:'cloud-history-reload',retryLabel:this.tr('重新加载'),retryEnabled:!this.busy,retry:() => { analytics.record('history_action',{'operation':'retry','page':'cloud_history'}); this.load(false); }})
              } else {
                ReadStateContent({icon:$r('app.media.drawer_messages'),title:this.tr('暂无云端任务'),
                  message:this.tr('在首页发起对话后，云端任务会显示在这里')})
              }
            }.width('100%').constraintSize({minHeight:'100%'}).justifyContent(FlexAlign.Center)
          }
        } else if (this.failed) {
          ListItem() {
            ReadRetryRow({label:this.tr('加载失败，点击重试'),controlId:'cloud-history-more-retry',
              retryEnabled:!this.busy,retry:() => { analytics.record('history_action',{'operation':'retry','page':'cloud_history'}); this.load(this.retryMore); }})
          }
        } else if (this.more && !this.refreshing) {
          ListItem() {
            Row() {
              LoadingProgress().width(20).height(20).color($r('app.color.history_neutral'))
            }.width('100%').justifyContent(FlexAlign.Center).padding({top:10,bottom:10})
          }.onVisibleAreaChange([0,1],(visible:boolean) => {
            if (visible && this.more && !this.failed && !this.busy) this.load(true);
          })
        }
      }.width('100%').height('100%').padding({left:16,right:16,top:6,bottom:16})
        .onReachEnd(() => { if (this.more && !this.failed && !this.busy) this.load(true); })
    }.layoutWeight(1).onRefreshing(async () => { try { await this.load(false); } finally { this.refreshing = false; } })
  }
}
