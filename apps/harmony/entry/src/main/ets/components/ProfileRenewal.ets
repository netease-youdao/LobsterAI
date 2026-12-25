import { common } from '@kit.AbilityKit';
import { SystemBarLayer } from '../model/AppTheme';
import { Renewal, renewalService } from '../auth/WechatAvailability';
import { InputConnection } from '../model/RemoteInputFile';
import { CompactConfirmationDialog } from './CompactConfirmationDialog';
import { iconTint } from './IconTint';
import { playTapFeedback } from './CopyFeedback';

@Component
export struct ProfileRenewal {
  @StorageProp('businessConnection') @Watch('reset') connection?:InputConnection = undefined;
  @StorageProp('appLanguage') @Watch('reset') language:string = 'zh-Hans';
  @State items:Renewal[] = [];
  @State apple:string = '';
  @State failed:boolean = false;
  @State open:boolean = false;
  @State reading:boolean = false;
  @State sending:string = '';
  @State notice:string = '';
  private revision:number = 0;
  private sheetBars:SystemBarLayer = new SystemBarLayer();
  private timer:number = -1;
  private dialog?:CustomDialogController;

  private label(zh:string,en:string):string { return this.language === 'en' ? en : zh; }
  private summary():string {
    if (this.failed) return this.label('查看状态','Check status');
    if (this.items.length === 1 && !this.apple) return this.items[0].status;
    if (!this.items.length && this.apple === 'available') return 'App Store';
    return this.label('查看','View');
  }
  aboutToAppear():void { this.refresh(); }
  aboutToDisappear():void {
    this.revision++;
    this.dialog?.close();
    clearTimeout(this.timer);
  }
  private reset():void {
    this.revision++;
    this.dialog?.close();
    this.open = false;
    this.items = [];
    this.apple = '';
    this.notice = '';
    this.sending = '';
    this.failed = false;
    this.reading = false;
    this.refresh();
  }
  private async refresh():Promise<void> {
    clearTimeout(this.timer);
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (!conn || !renewalService || this.sending) return;
    const revision = ++this.revision;
    const current = ():boolean => revision === this.revision && conn === AppStorage.get<InputConnection>('businessConnection');
    this.reading = true;
    try {
      const result = await renewalService.read(conn,this.language === 'en',current);
      if (!current()) return;
      this.failed = false;
      this.items = result.items;
      this.apple = result.apple;
      const polls = result.items.map(row => row.pollMs).filter(ms => ms > 0);
      if (polls.length) this.timer = setTimeout(() => { if (current()) this.refresh(); },Math.min(...polls));
    } catch (_) {
      if (current()) this.failed = true;
    } finally { if (current()) this.reading = false; }
  }
  private inFlight():string {
    return this.label('本期扣款正在处理中，关闭续费不会撤回已发起的扣款。',
      'A payment is being processed. Turning off renewal won’t withdraw that payment.');
  }
  private confirm(item:Renewal):void {
    if (!item.canClose || this.sending || this.reading || this.failed) return;
    const revision = this.revision;
    const end = item.end ? this.label('当前套餐权益可用至 '+item.end+'。','Current benefits remain available through '+item.end+'.') : '';
    const message = [item.name,end,item.inFlight ? this.inFlight() : ''].filter(line => !!line).join('\n');
    clearTimeout(this.timer);
    const dialogBars = new SystemBarLayer();
    this.dialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      onDidDisappear:() => { if (revision === this.revision && !this.sending) this.refresh(); },
      builder:CompactConfirmationDialog({bars:dialogBars,destructive:true,title:this.label('关闭微信自动续费？','Turn off WeChat auto-renewal?'),
        message:message,cancelLabel:this.label('保留续费','Keep renewal'),confirmLabel:this.label('确认关闭','Turn off'),
        cancelId:'renewal-keep',confirmId:'renewal-confirm',confirmAction:() => {
          if (this.open && revision === this.revision) this.cancel(item.id);
        }}),customStyle:true,alignment:DialogAlignment.Center,autoCancel:true,maskColor:$r('app.color.modal_scrim')});
    this.dialog.open();
  }
  private async cancel(id:string):Promise<void> {
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (!conn || !renewalService || this.sending || this.reading || this.failed ||
      !this.items.some(row => row.id === id && row.canClose)) return;
    const revision = ++this.revision;
    const current = ():boolean => revision === this.revision && conn === AppStorage.get<InputConnection>('businessConnection');
    this.sending = id;
    this.notice = '';
    try {
      await renewalService.cancel(this.getUIContext().getHostContext() as common.UIAbilityContext,conn,current,id);
    } catch (_) {
      if (current()) this.notice = this.label('未能确认关闭结果，请核对最新续费状态。','Couldn’t confirm the change. Check the latest renewal status.');
    } finally {
      if (current()) {
        this.sending = '';
        this.refresh();
      }
    }
  }
  @Builder
  detail(title:string,value:string) {
    Row({space:12}) {
      Text(title).fontSize(14).fontColor($r('app.color.secondary')).layoutWeight(1)
      Text(value).fontSize(15).fontWeight(600).fontColor($r('app.color.ink')).constraintSize({maxWidth:'62%'})
    }.width('100%')
  }
  @Builder
  agreement(item:Renewal) {
    if (this.items.length > 1 || this.apple) { Divider().color($r('app.color.profile_separator')) }
    Row({space:12}) {
      Text(item.name).fontSize(this.items.length === 1 && !this.apple ? 18 : 16).fontWeight(600)
        .fontColor($r('app.color.ink')).layoutWeight(1)
      Text(item.status).fontSize(14).fontColor($r('app.color.secondary')).id('renewal-status')
    }.width('100%')
    if (this.items.length === 1 && !this.apple) { Divider().color($r('app.color.profile_separator')) }
    if (item.nextDate) { this.detail(this.label('下次扣费日期','Next charge date'),item.nextDate) }
    if (item.price) {
      this.detail(item.estimated ? this.label('预计下次扣费','Estimated next charge') :
        this.label('下次扣费金额','Next charge amount'),item.price)
    }
    if (item.end) { this.detail(this.label('权益有效期至','Benefits valid through'),item.end) }
    if (item.inFlight) { Text(this.inFlight()).fontSize(14).fontColor($r('app.color.secondary')) }
    if (item.reference) { Text(this.label('客服参考号 ','Support reference ')+item.reference).fontSize(14) }
    if (item.canClose) {
      Button(this.sending === item.id ? this.label('正在提交…','Submitting…') : this.label('关闭自动续费','Turn off auto-renewal'))
        .width('100%').constraintSize({minHeight:48}).border({radius:24,width:1,color:$r('app.color.profile_tertiary')})
        .backgroundColor(Color.Transparent).fontColor($r('app.color.ink')).fontSize(15).enabled(!this.sending && !this.reading)
        .id('renewal-close').onClick(() => this.confirm(item))
    }
  }
  @Builder
  sheet() {
    Column({space:12}) {
      if (this.items.length !== 1 || this.apple || this.failed) {
        Text(this.label('自动续费','Auto-renewal')).fontSize(18).fontWeight(600).fontColor($r('app.color.ink'))
      }
      if (this.failed) {
        Text(this.label('暂时无法获取续费状态','Couldn’t load renewal status'))
        Button(this.label('重试','Retry')).backgroundColor(Color.Transparent).fontColor($r('app.color.ink'))
          .enabled(!this.reading).onClick(() => this.refresh())
      } else {
        if (!this.items.length && !this.apple) {
          Text(this.reading ? this.label('正在查询…','Checking…') : this.label('当前没有自动续费项目','No auto-renewal agreements'))
        }
        ForEach(this.items,(row:Renewal) => { this.agreement(row) },(row:Renewal) => JSON.stringify(row))
        if (this.apple) {
          Text(this.apple === 'available' ? this.label('Apple 订阅请前往 App Store 管理。','Manage your Apple subscription in the App Store.') :
            this.label('暂时无法查询 Apple 订阅状态。','Apple subscription status is temporarily unavailable.'))
        }
      }
      if (this.notice) { Text(this.notice).fontSize(14).fontColor($r('app.color.secondary')) }
      Button(this.label('完成','Done')).width('100%').constraintSize({minHeight:48}).fontSize(15)
        .backgroundColor(Color.Transparent).fontColor($r('app.color.ink')).id('renewal-done').onClick(() => { this.open = false; })
    }.width('100%').padding({left:24,right:24,bottom:20,top:8}).alignItems(HorizontalAlign.Start)
  }
  build() {
    Column() {
      if (this.open || this.failed || this.items.length || this.apple) {
        Row({space:14}) {
          Image($r('app.media.device_refresh')).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
          Text(this.label('自动续费','Auto-renewal')).fontSize(15).fontColor($r('app.color.ink')).layoutWeight(1)
          Text(this.summary()).fontSize(14).fontColor($r('app.color.secondary')).constraintSize({maxWidth:'45%'})
          Image($r('app.media.profile_disclosure')).width(12).height(12).colorFilter(iconTint($r('app.color.profile_tertiary')))
        }.width('100%').constraintSize({minHeight:54}).padding({left:18,right:18,top:12,bottom:12})
          .id('profile-renewal').onClick(() => { playTapFeedback(); this.notice = ''; this.open = true; this.refresh(); })
        Divider().strokeWidth(0.5).color($r('app.color.profile_separator')).margin({left:52,right:18})
      }
    }.width('100%').bindSheet($$this.open,this.sheet(),{
      borderWidth:0.75,borderColor:$r('app.color.sheet_border'),maskColor:$r('app.color.profile_sheet_scrim'),
      onWillAppear:() => this.sheetBars.sheet(this.getUIContext().getHostContext() as common.UIAbilityContext,
        $r('app.color.surface'),$r('app.color.profile_sheet_scrim')),
      onWillDisappear:() => this.sheetBars.hide(),
      preferType:SheetType.BOTTOM,height:SheetSize.FIT_CONTENT,showClose:false,dragBar:true,
      radius:{topLeft:26,topRight:26},backgroundColor:$r('app.color.surface')})
  }
}
