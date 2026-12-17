import { ActivityIndicator } from './ActivityIndicator';
import { playTapFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { ImageOperation,imageAction,imageStatus,pendingImageOperation,readImageOperations,visibleImageOperation } from '../model/CloudImageOperation';
import { CloudReadFailure,cloudOperationMessage } from '../model/CloudFailure';
import { interfaceText } from '../model/InterfaceText';

interface DecisionReceipt {commandId:string; operationId:string}

@Component
export struct CloudImagePanel {
  runId:string = '';
  @Prop @Watch('resume') foreground:boolean = false;
  @Prop @Watch('resume') online:boolean = true;
  @Prop @Watch('resume') active:boolean = false;
  // undefined is a cancelled read, not a service failure requiring manual retry.
  read:(path:string,body?:string)=>Promise<string | undefined> = async () => undefined;
  refreshTask:()=>Promise<void> = async () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State items:ImageOperation[] = [];
  @State now:number = Date.now();
  @State error:string = '';
  @State failed:boolean = false;
  @State busy:boolean = false;
  @State loaded:boolean = false;
  private commands = new Map<string,string>();
  private mounted:boolean = false;
  private timer:number = -1;
  private expiry:number = -1;
  private generation:number = 0;
  private needsRefresh:boolean = false;
  private tr(text:string):string { return interfaceText(text,this.language); }
  aboutToAppear():void { this.mounted = true; this.resume(); }
  aboutToDisappear():void { this.mounted = false; this.resume(); }
  private resume():void {
    clearTimeout(this.timer); clearTimeout(this.expiry);
    if (!this.foreground || !this.mounted || !this.online) {
      this.generation++; this.busy=false;
      if (this.mounted && this.foreground) this.scheduleExpiry();
      return;
    }
    this.scheduleExpiry();
    this.query();
  }
  private valid(gen:number):boolean { return this.mounted && this.foreground && this.generation===gen; }
  private scheduleExpiry():void {
    clearTimeout(this.expiry);
    this.now=Date.now();
    const dates=this.items.filter(i=>i.state==='awaiting_confirmation').map(i=>Date.parse(i.quote?.expiresAt || '')).filter(t=>t>this.now);
    if (dates.length) this.expiry=setTimeout(()=>this.scheduleExpiry(),Math.min(2147483647,Math.min(...dates)-this.now+1));
  }
  private schedule():void {
    clearTimeout(this.timer); this.scheduleExpiry();
    if (this.online && !this.failed && (this.active || this.items.some(pendingImageOperation))) this.timer=setTimeout(()=>this.query(),4000);
  }
  private async query(item?:ImageOperation,action:string=''):Promise<void> {
    if (!this.mounted || !this.foreground || !this.online || this.busy) return;
    if (item && (this.failed || !this.items.some(i=>i.operationId===item.operationId && i.version===item.version && imageAction(i,action,Date.now())))) return;
    if (item) playTapFeedback(action === 'approve' || action === 'claim' ? 'primary' : 'selection');
    const path='runs/'+this.runId+'/media-operations', gen=this.generation;
    this.busy=true;
    try {
      if (item) {
        const key=JSON.stringify([item.operationId,item.version,action]), commandId=this.commands.get(key) || util.generateRandomUUID();
        this.commands.set(key,commandId); this.error='';
        try {
          const claim=action==='claim';
          const raw=await this.read(path+'/'+item.operationId+(claim ? '/deliveries' : '/decisions'),
            JSON.stringify({commandId,expectedVersion:item.version,decision:claim ? undefined : action}));
          if (raw === undefined || !this.valid(gen)) return;
          const result=JSON.parse(raw) as DecisionReceipt;
          if (result.commandId!==commandId || result.operationId!==item.operationId) throw new Error('回执与当前操作不匹配');
        } catch(e) {
          if (!this.valid(gen)) return;
          this.error=e instanceof CloudReadFailure && e.reason==='IMAGE_CREDITS_INSUFFICIENT' ? '积分不足，可在报价到期前补充积分并重新确认。' :
            e instanceof CloudReadFailure && e.reason==='BILLING_CONTEXT_CHANGED' ? '资金账户已变更，请使用当前账户重新发起请求。' :
            e instanceof CloudReadFailure && e.status===409 && e.code===48014 ? '报价或操作状态已变更，请核对最新信息。' : cloudOperationMessage(e as Error);
        }
        if (!this.valid(gen)) return;
        this.needsRefresh=true;
      }
      const raw = await this.read(path);
      if (raw === undefined || !this.valid(gen)) return;
      const next=readImageOperations(raw);
      if (next.some(i=>i.deliveryStatus==='ready' && !this.items.some(old=>old.operationId===i.operationId && old.deliveryStatus==='ready'))) this.needsRefresh=true;
      if (this.needsRefresh) { await this.refreshTask(); if (!this.valid(gen)) return; this.needsRefresh=false; }
      if (this.failed) this.error='';
      this.items=next; this.loaded=true; this.failed=false;
    } catch (e) { if (this.valid(gen)) { this.failed=true; this.error=cloudOperationMessage(e as Error); } }
    finally { if (this.valid(gen)) { this.busy=false; this.schedule(); } }
  }
  private largeText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale || 1)>=1.5;
  }
  private canRetryQuery():boolean { return !this.busy && this.foreground && this.online; }
  @Builder
  action(item:ImageOperation,key:string,label:string,primary:boolean) {
    Button(this.tr(label),{stateEffect:false}).width('100%').height(44).fontSize(15)
      .backgroundColor(primary ? $r('app.color.ink') : $r('app.color.context'))
      .fontColor(primary ? $r('app.color.surface') : $r('app.color.ink')).enabled(this.foreground && this.online && !this.busy && !this.failed)
      .onClick(()=>this.query(item,key))
  }
  build() {
    Column({space:8}) {
      if (!this.error && !this.items.some(i=>visibleImageOperation(i,this.now)) && (!this.loaded || this.active && !this.items.length)) { ActivityIndicator() }
      ForEach(this.items.filter(i=>visibleImageOperation(i,this.now)),(item:ImageOperation)=>{
        Column({space:6}) {
          Row({space:6}) {
            Image($r('app.media.message_photo')).width(15).height(15).colorFilter(iconTint($r('app.color.secondary')))
            Text(this.tr(imageStatus(item))+(item.billingStatus==='refunded' ? ' · '+this.tr('积分已退回') : '')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
          }
          if (item.state==='awaiting_confirmation' && item.quote) {
            Text(item.quote.prompt || '').fontSize(16)
            Text([item.quote.modelDisplayName,item.quote.params?.size,item.quote.params?.output_format?.toUpperCase()].filter(Boolean).join(' · ')).fontSize(12)
            if (Number.isFinite(Date.parse(item.quote.expiresAt || ''))) {
              Text(this.tr('最多扣除 %@ 积分，报价有效至 %@').replace('%@',String(item.quote.maxCredits ?? '')).replace('%@',new Date(item.quote.expiresAt!).toLocaleString(this.language,{dateStyle:'short',timeStyle:'short'}))).fontSize(14)
            }
            if (imageAction(item,'approve',this.now)) {
              if (this.largeText()) {
                this.action(item,'approve','确认生成',true)
                this.action(item,'decline','拒绝',false)
              } else {
                Row({space:10}) {
                  Column(){ this.action(item,'decline','拒绝',false) }.layoutWeight(1)
                  Column(){ this.action(item,'approve','确认生成',true) }.layoutWeight(1)
                }.width('100%')
              }
            }
          }
          if (item.canCancel) { this.action(item,'cancel','取消生成',false) }
          if (item.canClaim) { this.action(item,'claim','领取图片',true) }
        }.width('100%').alignItems(HorizontalAlign.Start)
      },(item:ImageOperation)=>JSON.stringify(item))
      if (this.error) { Text(this.tr(this.error)).fontSize(14).fontColor($r('app.color.secondary')) }
      if (this.failed) {
        Button({type:ButtonType.Capsule,stateEffect:false}) {
          Text(this.tr('重新查询')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
            .fontColor(this.canRetryQuery() ? $r('app.color.ink') : $r('app.color.secondary'))
        }.width(this.largeText() ? '100%' : undefined).height('auto').constraintSize({minWidth:66,minHeight:44})
          .padding({left:18,right:18,top:8,bottom:8}).backgroundColor(Color.Transparent)
          .border({width:1,color:$r('app.color.session_modal_border'),radius:100}).opacity(this.canRetryQuery() ? 1 : 0.45)
          .enabled(this.canRetryQuery()).onClick(() => this.query())
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
