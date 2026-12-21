import { playTapFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { SystemBarLayer } from '../model/AppTheme';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { common } from '@kit.AbilityKit';
import { maintainCache, displayBytes, CacheSizes } from '../model/ProfileCache';

const labels: string[] = ['对话缓存','文件缓存','临时文件'];
const hints: string[] = ['本机保存的对话消息与执行记录，再次查看需重新同步','任务产物与会话附件的本地副本，清理后需重新下载','已失效的分享、反馈打包与媒体中转文件'];
@CustomDialog
struct CacheDialog {
  bars:SystemBarLayer = new SystemBarLayer();
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  controller?: CustomDialogController;
  scan: () => Promise<CacheSizes> = async () => { throw new Error('missing context'); };
  clear: () => void = () => {};
  canAct: () => boolean = () => true;
  @State sizes: number[] = [-1,-1,-1];
  @State scanning: boolean = true;
  @State stacked: boolean = false;

  private scanRevision:number = 0;
  private async refresh(): Promise<void> {
    const revision = ++this.scanRevision;
    this.scanning = true;
    try {
      const result = await this.scan();
      if (revision !== this.scanRevision) return;
      this.sizes = [result.conversationsFailed ? -1 : result.conversations,result.filesFailed ? -1 : result.files,result.temporaryFailed ? -1 : result.temporary];
    } catch (_) { if (revision === this.scanRevision) this.sizes = [-1,-1,-1]; }
    finally { if (revision === this.scanRevision) this.scanning = false; }
  }
  aboutToAppear(): void {
    this.bars.nativeDialog(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.refresh();
  }
  aboutToDisappear(): void {
    this.scanRevision++;
    this.closing = true;
    this.bars.hide();
  }
  private total(): number { return this.sizes.includes(-1) ? -1 : this.sizes.reduce((a,b) => a+b,0); }
  private summary(): string {
    if (this.scanning) { return '正在计算缓存大小，清理范围包含以下本机数据：'; }
    if (this.total() < 0) { return '部分缓存大小未能读取。'; }
    if (this.total() === 0) { return '当前暂无可清理的本机缓存，以下数据产生后可在此清理：'; }
    return this.language === 'en' ? 'Clears the following local cache data ('+displayBytes(this.total())+' total):' : '将清理以下本机缓存，共可释放 ' + displayBytes(this.total()) + '：';
  }
  @Builder
  cancel() {
    Button(this.tr('取消'),{stateEffect:false}).id('cache-cancel').width('100%').constraintSize({minHeight:46}).fontSize(15.5).fontWeight(600).backgroundColor($r('app.color.modal_button_surface'))
      .fontColor($r('app.color.ink')).onClick(() => this.dismiss())
  }
  private primaryLabel():string {
    if (this.total() === 0) return this.language === 'en' ? 'Got it' : '知道了';
    return this.tr(this.total() < 0 ? '重试' : '确认清理');
  }
  private closing:boolean = false;
  private dismiss():void {
    // A native dialog can still receive a queued tap during its exit animation.
    if (this.closing) return;
    this.closing = true;
    this.scanRevision++;
    this.controller?.close();
  }
  private proceed():void {
    if (this.scanning || this.closing || !this.canAct()) return;
    const total = this.total();
    if (total < 0) { this.refresh(); return; }
    this.dismiss();
    if (total > 0) this.clear();
  }
  @Builder
  primary() {
    Button(this.primaryLabel(),{stateEffect:false}).id('cache-primary')
      .width('100%').constraintSize({minHeight:46}).fontSize(15.5).fontWeight(600).backgroundColor($r('app.color.primary_action_surface')).fontColor($r('app.color.primary_action_text')).onClick(() => this.proceed())
  }
  build() {
    Scroll() {
      Column({space:14}) {
        Text(this.tr('清理缓存')).fontColor($r('app.color.ink')).fontSize(17).lineHeight('24fp').fontWeight(600)
        Text(this.tr(this.summary())).id('cache-summary').fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
        Column() {
          ForEach(labels,(label: string,index: number) => {
            if (index > 0) { Divider().strokeWidth(0.5).color($r('app.color.profile_separator')) }
            Column({space:3}) {
              Row() {
                Text(this.tr(label)).fontColor($r('app.color.ink')).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium).layoutWeight(1)
                Text(this.scanning ? '…' : displayBytes(this.sizes[index])).id('cache-size-' + index).fontSize(13.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
              }.width('100%')
              Text(this.tr(hints[index])).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
            }.alignItems(HorizontalAlign.Start).padding({top:10,bottom:10})
          },(label: string) => label)
        }.width('100%').padding({left:14,right:14}).borderRadius(14).backgroundColor($r('app.color.profile_canvas'))
        Text(this.tr('不会删除云端与远端记录、登录状态、草稿及待发送内容。')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
        if (this.scanning) { this.cancel() }
        else if (this.total() === 0) { this.primary() }
        else if (this.stacked) { this.primary(); this.cancel() }
        else {
          Row({space:10}) { Column() { this.cancel() }.layoutWeight(1); Column() { this.primary() }.layoutWeight(1) }
        }
      }.width('100%').padding(22).alignItems(HorizontalAlign.Start)
    }.width('calc(100% - 40vp)').constraintSize({maxWidth:352,maxHeight:'calc(100% - 40vp)'}).backgroundColor($r('app.color.surface')).borderRadius(26)
      .border({width:0.5,color:$r('app.color.session_modal_border'),radius:26})
      .onAreaChange((_old: Area,area: Area) => { this.stacked = Number(area.width) < 300 ||
        ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.4; })
  }
}

@Component
export struct ProfileCacheRow {
  @Prop compact:boolean = false;
  onDialogVisible:(visible:boolean) => void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @State totalBytes: number = -1;
  @State clearing: boolean = false;
  private revision: number = 0;
  private dialog?:CustomDialogController;
  private dialogActive:boolean = false;
  private openDialog():void {
    if (this.clearing || this.dialog) return;
    playTapFeedback();
    const dialogBars = new SystemBarLayer();
    this.dialog = new CustomDialogController({
      onWillDisappear:() => { dialogBars.hide(); this.dialogActive = false; },
      builder:CacheDialog({bars:dialogBars,scan:() => this.scan(),clear:() => this.clear(),canAct:() => this.dialogActive}),
      onWillAppear:() => { this.dialogActive = true; this.onDialogVisible(true); },
      onDidDisappear:() => { this.dialog = undefined; this.onDialogVisible(false); },
      customStyle:true,alignment:DialogAlignment.Center,autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.dialog.open();
  }
  private context(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private async scan(): Promise<CacheSizes> {
    const revision = ++this.revision;
    try {
      const result = await maintainCache(this.context(),false);
      if (revision === this.revision) {
        this.totalBytes = result.conversationsFailed || result.filesFailed || result.temporaryFailed ? -1 :
          result.conversations + result.files + result.temporary;
      }
      return result;
    } catch (error) {
      if (revision === this.revision) this.totalBytes = -1;
      throw error as Error;
    }
  }
  aboutToAppear(): void { this.clearing = false; this.refreshTotal(); }
  aboutToDisappear(): void { this.revision++; this.dialogActive = false; this.dialog?.close(); }
  private async refreshTotal():Promise<void> {
    try { await this.scan(); } catch (_) { /* scan records the unreadable total. */ }
  }
  private async clear(): Promise<void> {
    if (this.clearing) { return; }
    const revision = ++this.revision;
    this.clearing = true;
    const operation = analytics.begin('storage_action',{operation:'clear',category:'caches'});
    let message = this.tr('部分内容未能清理，请重试。');
    try {
      const result = await maintainCache(this.context(),true);
      const partial = result.conversationsFailed || result.filesFailed || result.temporaryFailed;
      operation.finish(partial ? 'partial' : 'success');
      if (!partial) {
        playTapFeedback('success');
        const freed = displayBytes(result.conversations + result.files + result.temporary);
        message = this.language === 'en' ? 'Cleaned '+freed+' (conversation, file & temp cache)' :
          '已清理 ' + freed + '（对话、文件及临时缓存）';
      }
    } catch (e) { operation.failure(e as Error); }
    // Navigation may dispose this row while disk maintenance is in flight.
    if (revision !== this.revision) return;
    this.clearing = false;
    this.getUIContext().getPromptAction().showToast({message:message});
    await this.refreshTotal();
  }
  build() {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:14}) {
        Stack() { Image($r('app.media.profile_cache_trash')).width(19).height(19).colorFilter(iconTint($r('app.color.ink'))).opacity(.86) }.width(20).height(20)
        Text(this.tr('清理缓存')).fontColor($r('app.color.ink')).fontSize(15).lineHeight('24fp').maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
        Text(this.clearing ? this.tr('正在清理…') : displayBytes(this.totalBytes)).id('profile-cache-total').fontSize(14.5).lineHeight('20fp')
          .fontColor($r('app.color.secondary')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).constraintSize({maxWidth:140})
      }.width('100%').constraintSize({minHeight:this.compact ? 48 : 54}).padding({left:18,right:18,top:12,bottom:12})
    }.width('100%').padding(0).borderRadius(0).backgroundColor(Color.Transparent).id('profile-cache')
      .enabled(!this.clearing).onClick(() => this.openDialog())
  }
}
