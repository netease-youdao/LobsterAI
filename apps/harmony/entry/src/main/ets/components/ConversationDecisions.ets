import { playTapFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { commandErrorMessage } from '../model/RemoteContinue';
import { LocalConversation } from '../model/Conversation';
import { iconTint } from './IconTint';
import { ConversationMessageSpacing } from '../model/ConversationMessageSpacing';
import { LengthMetrics } from '@kit.ArkUI';
import { ConversationChoiceMark } from './ConversationChoiceMark';
import { QuestionMarkdown } from './QuestionMarkdown';
import { ReadRetryRow } from './ReadStateContent';
import { interfaceText } from '../model/InterfaceText';
import { ApprovalDetails,approvalDetails,shownPreview } from '../model/ApprovalDetails';
import { DesktopRunNotice } from './DesktopRunNotice';
import { util } from '@kit.ArkTS';
import { systemDateTime } from '@kit.BasicServicesKit';
import { settingsRequest } from '../model/AgentSettingsRequest';
import { SettingsRejected } from '../model/AgentSettings';
import { Desktop } from '../model/DesktopCatalog';
import { InputConnection } from '../model/RemoteInputFile';
import { Decision,DecisionCaps,DecisionView,QuestionItem,QuestionOption,Answers,decisionAllowed,confirmedDecisionBody,
  MediaQuestion,mediaQuestion,decisionKey,decisionProjection,readDecisions,validAnswer } from '../model/RemoteDecisions';

interface CommandReceipt { commandId:string; sessionId:string; deviceId?:string; status:string; error?:ReceiptError }
interface ReceiptError { code?:number; message?:string }
interface Submitted { id:string; expires:number }
const submitted = new Map<string,Submitted>();
function uptime():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }

@Component
export struct ConversationDecisions {
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @Prop session:string;
  @Prop contextVersion:string = '';
  conversation:()=>LocalConversation|undefined = () => undefined;
  private presentation(d:Decision):ApprovalDetails {
    const row = this.conversation();
    return approvalDetails(d.title || '',d.summary || '',d.runId,
      row?.id === this.session && row.deviceId === this.deviceId ? row : undefined);
  }
  @Prop deviceId:string;
  @Prop device?:Desktop = undefined;
  @Prop @Watch('runChanged') run:string = '';
  @Prop status:string = '';
  @Prop baseline:boolean = false;
  @Prop networkAvailable:boolean = true;
  @Prop canStopExpired:boolean = false;
  @Prop stopping:boolean = false;
  stopExpired:(run:string)=>void = () => {};
  @Prop maxPanelHeight:number = 300;
  @Prop approvalHeight:number = 300;
  private warningHeight():number { return Math.max(68,Math.min(280,this.approvalHeight*0.28)); }
  private approvalBodyHeight(warning:boolean):number {
    // Leave space for the collapse handle, title, paging and both action buttons.
    const vertical = this.getUIContext().px2vp(this.getUIContext().fp2px(16)) >= 24;
    const controls = vertical ? 256 : 180;
    return Math.max(88,Math.min(350,this.approvalHeight-controls-(warning ? this.warningHeight() : 0)));
  }
  @State view?:DecisionView = undefined;
  @State caps?:DecisionCaps = undefined;
  @State selected:string = '';
  @State folded:boolean = false;
  @State previewExpanded:boolean = false;
  @State promptWidth:number = 0;
  @State step:number = 0;
  @State choices:Map<string,string[]> = new Map();
  @State other:Map<string,string> = new Map();
  @State pending:boolean = false;
  @State busy:boolean = false;
  @State stale:boolean = false;
  @State retrying:boolean = false;
  onReplyFocus:(focused:boolean)=>void = () => {};
  private replyFocused:boolean = false;
  private setReplyFocus(focused:boolean):void {
    if (this.replyFocused === focused) return;
    this.replyFocused = focused;
    this.onReplyFocus(focused);
  }
  private dismissReply():void {
    if (!this.replyFocused) return;
    this.getUIContext().getFocusController().clearFocus();
    this.setReplyFocus(false);
  }
  private panel:Scroller = new Scroller();
  private epoch:number = 0;
  private timer:number = -1;
  private clockOffset:number = 0;
  private conn?:InputConnection;
  aboutToAppear():void { this.conn = AppStorage.get<InputConnection>('remoteInputConnection'); this.refresh(); }
  aboutToDisappear():void { this.setReplyFocus(false); this.epoch++; clearTimeout(this.timer); this.conn = undefined; }
  private runChanged():void {
    if (this.conn && !this.busy) { this.schedule(0); }
  }
  private valid(epoch:number):boolean {
    return epoch === this.epoch && !!this.conn && this.conn === AppStorage.get<InputConnection>('remoteInputConnection');
  }
  private row():Decision | undefined { return this.view?.rows.find(d=>decisionKey(d) === this.selected); }
  private now():number { return uptime()+this.clockOffset; }
  private requestKey(d:Decision):string { return JSON.stringify([this.conn?.origin,this.conn?.owner,this.deviceId,this.session,decisionKey(d)]); }
  private choose(d?:Decision,previous?:Decision):void {
    const key = d ? decisionKey(d) : '';
    if (this.selected !== key) {
      this.dismissReply();
      this.selected = key;
      // Reconnection can advance the version without changing the question.
      const sameQuestion = d && previous && d.questionId && d.questionId === previous.questionId &&
        d.runId === previous.runId && d.operationDigest && d.operationDigest === previous.operationDigest;
      if (!sameQuestion) {
        this.folded = false; this.previewExpanded = false; this.step = 0;
        this.choices = new Map(); this.other = new Map();
      }
    }
    this.pending = !!d && submitted.has(this.requestKey(d));
  }
  private schedule(delay:number):void { clearTimeout(this.timer); this.timer = setTimeout(() => { this.refresh(); },delay); }
  private async retryStatus():Promise<void> {
    if (!this.conn || this.busy || !this.stale || this.retrying) return;
    clearTimeout(this.timer);
    this.retrying = true;
    try { await this.refresh(); } finally { this.retrying = false; }
  }
  private request(caps:DecisionCaps,epoch:number) {
    return settingsRequest(this.conn!,()=>this.valid(epoch),String(decisionProjection(caps)));
  }
  private async refresh():Promise<void> {
    if (!this.conn || this.busy) { return; }
    const epoch = ++this.epoch;
    try {
      const caps = this.caps ?? JSON.parse(await settingsRequest(this.conn,()=>this.valid(epoch))('/api/remote/v1/capabilities')) as DecisionCaps;
      if (!this.valid(epoch)) { return; }
      this.caps = caps;
      if (!decisionProjection(caps)) { return; }
      const request = this.request(caps,epoch);
      const view = await readDecisions(request,caps,this.session,this.deviceId);
      if (!this.valid(epoch)) { return; }
      if (this.view && (this.view.seq.length > view.seq.length || this.view.seq.length === view.seq.length && this.view.seq > view.seq)) {
        throw new Error('会话状态正在同步');
      }
      this.clockOffset = view.serverTime-uptime();
      if (view.ready) {
        this.view?.rows.forEach(old => {
          if (!view.rows.some(d => decisionKey(d) === decisionKey(old))) { submitted.delete(this.requestKey(old)); }
        });
      }
      const previous = this.row();
      this.view = view; this.stale = false;
      this.choose(this.row() ?? view.rows[0],previous);
      const row = this.row();
      const command = row && submitted.get(this.requestKey(row));
      if (row && command) {
        try {
          const receipt = JSON.parse(await request('/api/remote/v1/commands/'+encodeURIComponent(command.id))) as CommandReceipt;
          if (this.valid(epoch)) { this.observe(receipt,row,command.id); }
        } catch (e) {
          if (this.valid(epoch) && e instanceof SettingsRejected && e.code === 47016 && view.serverTime >= command.expires) {
            submitted.delete(this.requestKey(row)); this.pending = false;
          }
        }
      }
    } catch (_) { if (this.valid(epoch)) { this.stale = true; } }
    finally {
      if (this.valid(epoch) && (this.stale || this.view?.rows.length || this.run &&
        !['succeeded','completed','failed','cancelled','interrupted','timed_out'].includes(this.status))) {
        this.schedule(this.stale ? 4000 : this.view?.rows.length || this.status.startsWith('waiting') ? 1500 : 5000);
      }
    }
  }
  private observe(receipt:CommandReceipt,row:Decision,id:string):void {
    if (receipt.commandId !== id || receipt.sessionId !== this.session || receipt.deviceId && receipt.deviceId !== this.deviceId) {
      throw new Error('回执与当前会话不匹配');
    }
    if (receipt.status === 'expired' || receipt.status === 'rejected') {
      submitted.delete(this.requestKey(row)); this.pending = false;
      this.getUIContext().getPromptAction().showToast({message:this.tr(commandErrorMessage(receipt.error?.code,receipt.error?.message || '请求未执行，请刷新后重试'))});
    }
  }
  private canRespond(row:Decision):boolean {
    return !this.stopping && this.networkAvailable && !!this.view && !!this.caps && this.baseline && !this.stale && !this.busy && !this.pending &&
      this.run === this.view.run && decisionAllowed(row,this.view,this.caps,this.device,this.now());
  }
  private async send(row:Decision,action:string,answers:Answers):Promise<void> {
    if (!this.canRespond(row) || !this.conn || !this.caps) { return; }
    playTapFeedback(action === 'cancel' || action === 'deny' ? 'selection' : 'primary');
    this.busy = true; clearTimeout(this.timer);
    const epoch = ++this.epoch;
    const key = this.requestKey(row);
    const command = row.questionId ? 'question_response' : 'approval_response';
    const operation = analytics.begin('remote_command',{operation:command,command_type:command,decision:action});
    let posting = false;
    try {
      const caps = JSON.parse(await settingsRequest(this.conn,()=>this.valid(epoch))('/api/remote/v1/capabilities')) as DecisionCaps;
      const request = this.request(caps,epoch);
      const fresh = await readDecisions(request,caps,this.session,this.deviceId);
      if (!this.valid(epoch)) { operation.finish('cancelled','target_changed'); return; }
      if (submitted.has(key)) { throw new Error('正在核对处理结果'); }
      const id = util.generateRandomUUID();
      const body = confirmedDecisionBody(id,row,fresh,caps,this.device,this.run,this.baseline,action,answers);
      submitted.set(key,{id,expires:fresh.serverTime+30000}); this.pending = true; posting = true;
      const receipt = JSON.parse(await request('/api/remote/v1/commands',body)) as CommandReceipt;
      posting = false;
      if (this.valid(epoch)) { this.observe(receipt,row,id); }
      operation.command(receipt.status,id);
    } catch (e) {
      operation.failure(e as Error);
      if (posting && e instanceof SettingsRejected && e.code !== 47011) { submitted.delete(key); }
      if (this.valid(epoch)) {
        this.pending = submitted.has(key);
        this.getUIContext().getPromptAction().showToast({message:this.pending ? this.tr('正在核对处理结果') : this.tr(commandErrorMessage(e instanceof SettingsRejected ? e.code : undefined,(e as Error).message,e as Error))});
      }
    } finally { if (this.valid(epoch)) { this.busy = false; this.refresh(); } }
  }
  private values(q:QuestionItem):string[] {
    const selected = this.choices.get(q.questionId) ?? [];
    const options = (q.options ?? []).map(o=>o.label).filter(label=>selected.includes(label));
    const text = (this.other.get(q.questionId) || '').trim();
    if (!q.isOther || !text) { return options; }
    return q.multiSelect ? options.includes(text) ? options : options.concat([text]) : [text];
  }
  private editable(d:Decision,q:QuestionItem):boolean {
    return !this.folded && this.selected === decisionKey(d) &&
      d.questions?.[this.step]?.questionId === q.questionId && this.canRespond(d);
  }
  private goTo(d:Decision,index:number):void {
    if (this.selected !== decisionKey(d) || this.busy || !d.questions?.[index]) return;
    this.dismissReply();
    if (index !== this.step) playTapFeedback();
    this.step = index;
    this.panel.scrollEdge(Edge.Top);
  }
  private writeReply(d:Decision,q:QuestionItem,value:string):void {
    if (!q.isOther || !this.editable(d,q)) return;
    const other = new Map(this.other); other.set(q.questionId,value); this.other = other;
    if (!q.multiSelect && value.trim()) {
      const choices = new Map(this.choices); choices.delete(q.questionId); this.choices = choices;
    }
  }
  private toggle(d:Decision,q:QuestionItem,label:string):void {
    if (!this.editable(d,q)) return;
    playTapFeedback();
    if (!q.multiSelect) this.dismissReply();
    const prev = this.choices.get(q.questionId) ?? [];
    const next = new Map(this.choices);
    next.set(q.questionId,prev.includes(label) ? prev.filter(v=>v!==label) : q.multiSelect ? prev.concat([label]) : [label]);
    this.choices = next;
    if (!q.multiSelect) { const text = new Map(this.other); text.delete(q.questionId); this.other = text; }
  }
  private canAdvance(d:Decision,q:QuestionItem):boolean {
    const values = this.values(q);
    return this.editable(d,q) && validAnswer(q,values) &&
      (values.length>0 || !q.isOther && !q.options?.length || this.step===d.questions!.length-1);
  }
  private advance(d:Decision,q:QuestionItem,skip:boolean):void {
    if (skip ? !q.allowSkip || !this.editable(d,q) : !this.canAdvance(d,q)) return;
    this.dismissReply();
    const items = d.questions!;
    if (skip) {
      const id = items[this.step].questionId;
      const choices = new Map(this.choices); choices.delete(id); this.choices = choices;
      const other = new Map(this.other); other.delete(id); this.other = other;
    }
    if (this.step < items.length-1) { this.goTo(d,this.step+1); return; }
    const missing = items.findIndex(q=>!validAnswer(q,this.values(q)));
    if (missing>=0) { this.goTo(d,missing); return; }
    const answers = JSON.parse('{'+items.map(q => JSON.stringify(q.questionId)+':'+JSON.stringify(this.values(q))).join(',')+'}') as Answers;
    this.send(d,'answer',answers);
  }
  private title(d:Decision):string {
    const media = mediaQuestion(d.questions);
    if (media) { return d.title?.trim() || this.tr(media.video ? '确认生成视频？' : '继续生成图片？'); }
    return !d.title?.trim() || /^ask_?user_?question$/i.test(d.title.trim()) ? this.tr('等待你的回答') : d.title.trim();
  }
  private nextLabel(d:Decision):string {
    const items = d.questions!;
    if (this.step < items.length-1) { return this.tr('下一步'); }
    const missing = items.findIndex(q=>!validAnswer(q,this.values(q)));
    return missing>=0 && validAnswer(items[this.step],this.values(items[this.step])) ? this.tr('去答第 %@ 题').replace('%@',String(missing+1)) : this.tr('提交');
  }
  private promptCanExpand(text:string):boolean {
    if (text.length > 90 || text.split('\n').length > 3) return true;
    if (this.promptWidth <= 0) return false;
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({
      textContent:text,fontSize:'14fp',lineHeight:'20fp',constraintWidth:this.promptWidth+'vp'
    });
    return Number(size.height) > ui.fp2px(60) + 1;
  }

  @Builder
  mediaAction(label:string,primary:boolean,submit:()=>void) {
    Button({type:ButtonType.Capsule}) {
      Text(label).fontSize(15.5).fontWeight(primary ? 600 : FontWeight.Medium)
        .textAlign(TextAlign.Center).fontColor(primary ? $r('app.color.primary_action_text') : $r('app.color.ink'))
    }.width(this.largeQuestions() ? '100%' : undefined).constraintSize({minWidth:66,minHeight:44})
      .padding({left:18,right:18,top:8,bottom:8})
      .backgroundColor(primary ? $r('app.color.primary_action_surface') : Color.Transparent)
      .border({width:primary ? 0 : 1,color:$r('app.color.session_modal_border')})
      .onClick(()=>submit())
  }
  @Builder
  mediaDetails(q:QuestionItem,info:MediaQuestion) {
    if (q.header) { Text(q.header).fontWeight(FontWeight.Medium).padding(8).borderRadius(12).backgroundColor($r('app.color.context')) }
    if (info.text) { Text(info.text).fontSize(15) }
    if (info.prompt) {
      Column({space:5}) {
        Text(this.tr('生成描述')).fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary'))
        Text(info.prompt).width('100%').fontSize(14).lineHeight('20fp')
          .maxLines(this.previewExpanded ? undefined : 3).textOverflow({overflow:TextOverflow.Ellipsis})
          .onAreaChange((_old:Area,area:Area) => { this.promptWidth = Number(area.width); })
        if (this.promptCanExpand(info.prompt)) {
          Row({space:3}) {
            Text(this.tr(this.previewExpanded ? '收起' : '展开')).fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary'))
            Image($r('app.media.media_prompt_down')).width(10).height(10).rotate({angle:this.previewExpanded ? 180 : 0})
          }.width('100%').padding({top:2}).accessibilityGroup(true).accessibilityText(this.tr(this.previewExpanded ? '收起' : '展开'))
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick(() => { playTapFeedback(); this.getUIContext().animateTo({duration:160,curve:Curve.EaseOut},() => { this.previewExpanded = !this.previewExpanded; }); })
        }
      }.width('100%').alignItems(HorizontalAlign.Start).borderRadius(14).padding({left:12,right:12,top:10,bottom:10})
        .backgroundColor($r('app.color.context'))
    }
    if (info.specs.length) {
      Flex({wrap:FlexWrap.Wrap,space:{main:LengthMetrics.vp(6)}}) {
        ForEach(info.specs,(spec:string)=>{ Text(spec).fontSize(12.5).lineHeight('17fp').padding({left:9,right:9,top:5,bottom:5})
          .borderRadius(8).backgroundColor($r('app.color.context')).border({width:0.5,color:$r('app.color.session_modal_border')}) })
      }.width('100%')
    }
  }
  @Builder
  media(d:Decision,q:QuestionItem,info:MediaQuestion) {
    Scroll() {
      Column({space:8}) {
        this.mediaDetails(q,info)
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').constraintSize({maxHeight:Math.min(300,this.maxPanelHeight)})
      .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
    Divider().strokeWidth(0.5).color($r('app.color.session_modal_border'))
    if (info.cost) { Text(info.cost).fontSize(14).lineHeight('20fp').fontColor(info.video ? $r('app.color.ink') : $r('app.color.secondary')) }
    if (this.canRespond(d)) {
      Flex({wrap:FlexWrap.Wrap,justifyContent:FlexAlign.End,space:{main:LengthMetrics.vp(8),cross:LengthMetrics.vp(8)}}) {
        if (d.allowCancel) { this.mediaAction(this.tr('取消'),false,()=>this.send(d,'cancel',{})) }
        ForEach((q.options ?? []).slice(0,2).reverse(),(o:QuestionOption)=>{
          this.mediaAction(o.label,o.label===q.options![0].label,()=>{
            const answers:Answers = {};
            answers[q.questionId] = [o.label];
            this.send(d,'answer',answers);
          })
        },(o:QuestionOption)=>o.label)
      }.width('100%')
    }
    if (q.options?.[1]?.description?.trim() || info.video) {
      Text(q.options?.[1]?.description?.trim() || this.tr('生成开始后通常无法取消，结果也可在个人主页查看。'))
        .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
    }
  }
  private largeQuestions():boolean {
    return this.getUIContext().px2vp(this.getUIContext().fp2px(16))>=24;
  }
  private header(d:Decision,q:QuestionItem):string {
    const name = q.header?.trim() || '';
    return name !== d.title?.trim() && name !== q.question.trim() ? name : '';
  }
  private bodyHeight(d:Decision,q:QuestionItem):number {
    // Scroll only the options on ordinary screens. Keep the reply and actions in reach.
    const metadata = d.questions!.length>1 ? 44 : q.multiSelect || this.header(d,q) ? 28 : 0;
    const extra = (this.view?.rows.length ?? 0)>1 ? 44 : 0;
    return Math.max(68,Math.min(350,this.approvalHeight-166-metadata-extra-(q.isOther ? 52 : 0)-(this.largeQuestions() ? 76 : 0)));
  }
  @Builder
  questionArrow(d:Decision,delta:number) {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Image($r('app.media.reply_chevron_right')).width(14).height(14).rotate({angle:delta>0 ? 0 : 180})
        .colorFilter(iconTint($r('app.color.ink')))
    }.id(delta>0 ? 'question-next' : 'question-previous').width(36).height(36).backgroundColor(Color.Transparent)
      .accessibilityText(this.tr(delta>0 ? '下一题' : '上一题')).enabled(!this.busy && !!d.questions?.[this.step+delta])
      .opacity(!this.busy && d.questions?.[this.step+delta] ? 1 : 0.35)
      .onClick(()=>this.goTo(d,this.step+delta))
  }
  @Builder
  questionActions(d:Decision,q:QuestionItem,stacked:boolean) {
    if (q.allowSkip || d.allowCancel) {
      Button({type:ButtonType.Capsule,stateEffect:false}) {
        Text(this.tr(q.allowSkip ? '跳过' : '取消')).fontSize(15.5).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
      }.id(q.allowSkip ? 'question-skip' : 'question-cancel').width(stacked ? '100%' : undefined)
        .constraintSize({minWidth:66,minHeight:44}).padding({left:18,right:18,top:8,bottom:8})
        .backgroundColor(Color.Transparent).border({width:1,color:$r('app.color.session_modal_border')})
        .onClick(()=>{
          if (q.allowSkip) this.advance(d,q,true);
          else if (d.allowCancel && this.editable(d,q)) { this.dismissReply(); this.send(d,'cancel',{}); }
        })
    }
    Button({type:ButtonType.Capsule,stateEffect:false}) {
      Text(this.nextLabel(d)).fontSize(15.5).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
        .fontColor(this.canAdvance(d,q) ? $r('app.color.primary_action_text') : $r('app.color.secondary'))
    }.id('question-advance').width(stacked ? '100%' : undefined).constraintSize({minWidth:66,minHeight:44})
      .padding({left:18,right:18,top:8,bottom:8}).enabled(this.canAdvance(d,q)).opacity(this.canAdvance(d,q) ? 1 : 0.45)
      .backgroundColor(this.canAdvance(d,q) ? $r('app.color.primary_action_surface') : $r('app.color.disabled_send'))
      .onClick(()=>this.advance(d,q,false))
  }
  @Builder
  question(d:Decision,q:QuestionItem) {
    if (d.questions!.length>1 || !!this.header(d,q) || q.multiSelect) {
      Row({space:6}) {
        if (d.questions!.length>1) {
          this.questionArrow(d,-1)
          Text(String(this.step+1)+' / '+d.questions!.length).id('question-step').fontSize(14).fontColor($r('app.color.ink'))
          this.questionArrow(d,1)
        }
        Text(this.header(d,q)).layoutWeight(1).fontSize(11.5).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          .textAlign(d.questions!.length>1 ? TextAlign.End : TextAlign.Start).fontColor($r('app.color.secondary'))
        if (q.multiSelect) { Text(this.tr('可多选')).fontSize(11.5).fontColor($r('app.color.secondary')) }
      }.width('100%')
    }
    Scroll() {
      Column({space:12}) {
        QuestionMarkdown({source:q.question,textSize:17,lineHeight:'24fp',weight:400})
        Column() {
          ForEach(q.options ?? [],(option:QuestionOption,index:number)=>{
            if (index>0) { Divider().strokeWidth(0.5).color($r('app.color.session_modal_border')) }
            Row({space:14}) {
              ConversationChoiceMark({multiple:!!q.multiSelect,checked:(this.choices.get(q.questionId) ?? []).includes(option.label)})
              Column({space:3}) {
                QuestionMarkdown({source:option.label,textSize:15,lineHeight:'22fp',weight:400})
                if (option.description) { QuestionMarkdown({source:option.description,textSize:13,lineHeight:'18fp',weight:400,color:$r('app.color.secondary')}) }
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            }.id('question-choice-'+index).width('100%').constraintSize({minHeight:44}).padding({top:11,bottom:11})
              .alignItems(option.description ? VerticalAlign.Top : VerticalAlign.Center).accessibilityGroup(true)
              .accessibilityRole(q.multiSelect ? AccessibilityRoleType.CHECKBOX : AccessibilityRoleType.RADIO)
              .accessibilityChecked((this.choices.get(q.questionId) ?? []).includes(option.label))
              .enabled(this.canRespond(d)).opacity(this.canRespond(d) ? 1 : 0.6).onClick(()=>this.toggle(d,q,option.label))
          },(o:QuestionOption)=>o.label)
        }.width('100%')
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.id('question-body').width('100%').constraintSize({maxHeight:this.bodyHeight(d,q)})
      .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
    if (q.isOther && this.canRespond(d)) {
      TextInput({text:this.other.get(q.questionId) || '',placeholder:this.tr('回复...')}).id('desktop-question-answer')
        .width('100%').constraintSize({minHeight:44}).border({width:1,color:$r('app.color.session_modal_border'),radius:12})
        .padding({left:14,right:14,top:10,bottom:10}).fontSize(15).fontColor($r('app.color.ink')).caretColor($r('app.color.ink'))
        .backgroundColor(Color.Transparent).placeholderColor($r('app.color.secondary')).enabled(this.canRespond(d))
        .enterKeyType(this.step<d.questions!.length-1 ? EnterKeyType.Next : EnterKeyType.Done)
        .onFocus(()=>this.setReplyFocus(true)).onBlur(()=>this.setReplyFocus(false)).onSubmit(()=>this.dismissReply())
        .onChange(value=>this.writeReply(d,q,value))
    }
    if (this.canRespond(d)) {
      if (this.largeQuestions()) { Column({space:8}) { this.questionActions(d,q,true) }.width('100%') }
      else { Row({space:8}) { this.questionActions(d,q,false) }.width('100%').justifyContent(FlexAlign.End) }
    }
  }
  private approvalInk(destructive:boolean):Resource {
    return destructive ? $r('app.color.approval_destructive') : $r('app.color.approval_caution');
  }
  private previewInk(info:ApprovalDetails,line:string,index:number):ResourceColor {
    if (info.diff && line.startsWith('+')) return this.dark ? '#6EE7B7' : '#047857';
    if (info.diff && /^[-−]/.test(line)) return this.approvalInk(true);
    return info.finding?.line===index+1 ? this.approvalInk(false) : $r('app.color.ink');
  }
  private approvalCopy(text:string,info:ApprovalDetails):string {
    return this.tr(text).replace('%@',this.tr(info.reason || ''));
  }
  @Builder
  approvalIcon(info:ApprovalDetails) {
    if (info.reason) {
      Image(info.destructive ? $r('app.media.approval_danger_triangle') : $r('app.media.approval_warning_triangle'))
        .width(16).height(16).accessibilityLevel('no')
    } else {
      Image($r('app.media.conversation_shield')).width(16).height(16)
        .colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
    }
  }
  @Builder
  approvalWarning(info:ApprovalDetails) {
    Row({space:8}) {
      this.approvalIcon(info)
      Column({space:3}) {
        Text(this.approvalCopy(info.destructive ? '高危操作 · %@' : '需要确认 · %@',info))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.approvalInk(!!info.destructive))
        if (info.warning) {
          Text(info.verbatimWarning ? info.warning : this.tr(info.warning)).fontSize(12.5).fontColor(this.approvalInk(!!info.destructive))
        }
        if (info.finding && (info.finding.embedded || info.preview?.includes('\n') || (info.preview?.length ?? 0)>360)) {
          Text(this.tr('第 %@ 行触发确认').replace('%@',String(info.finding.line)))
            .fontSize(11.5).fontWeight(FontWeight.Medium).fontColor(this.approvalInk(!!info.destructive))
          Text(info.finding.snippet).fontFamily('monospace').fontSize(12.5).fontColor(this.approvalInk(!!info.destructive))
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.id('approval-warning').alignItems(VerticalAlign.Top).width('100%').padding(12).borderRadius(12)
      .backgroundColor(info.destructive ? this.dark ? '#271518' : '#FEF2F2' : this.dark ? '#241D12' : '#FFFBEB')
      .border({width:0.75,color:info.destructive ? $r('app.color.approval_destructive_border') : $r('app.color.approval_caution_border')})
  }
  @Builder
  approvalField(label:string,value:string) {
    Row({space:9}) {
      if (label!=='修改项' && label!=='智能体操作说明') {
        Image(label==='工作区' || label==='执行目录' ? $r('app.media.session_folder') :
          label==='删除目标' ? $r('app.media.session_trash') : label==='目标主机' ? $r('app.media.profile_language_globe') : $r('app.media.message_file_document'))
          .width(15).height(15).colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
      }
      Column({space:3}) {
        Text(this.tr(label)).fontSize(11.5).fontColor($r('app.color.secondary'))
        Text(value).fontFamily(label==='修改项' || label==='智能体操作说明' ? 'sans-serif' : 'monospace').fontSize(label==='修改项' || label==='智能体操作说明' ? 14 : 12.5)
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }.width('100%').padding({left:12,right:12,top:9,bottom:9}).borderRadius(12).backgroundColor($r('app.color.context'))
  }
  @Builder
  approval(info:ApprovalDetails) {
    Text(info.generatedTitle ? this.approvalCopy(info.title,info) : info.title).fontSize(16).fontWeight(FontWeight.Medium)
    if (info.text) {
      Text((info.generatedText ? this.approvalCopy(info.text,info) : info.text) +
        (info.sandboxNote ? ' '+this.tr('同时请求放宽工作区沙箱限制。') : '')).fontSize(14).fontColor($r('app.color.secondary'))
    }
    if (info.note) { this.approvalField('智能体操作说明',info.note) }
    if (info.workspace) { this.approvalField('工作区',info.workspace) }
    if (info.target) { this.approvalField(info.field || '',info.target) }
    if (info.preview) {
      Text(this.tr(info.label || '')).fontSize(11.5).fontColor($r('app.color.secondary'))
      Column() {
        ForEach(shownPreview(info.preview,this.previewExpanded).split('\n'),(line:string,index:number) => {
          Text(line || ' ').fontSize(12.5).fontFamily('monospace').fontColor(this.previewInk(info,line,index))
        },(line:string,i:number)=>JSON.stringify([i,line,info.finding?.line,info.diff,this.dark]))
        if (info.preview.length>360 || info.preview.split('\n').length>6) {
          Button(this.previewExpanded ? this.tr('收起') : this.tr('展开全部（%@ 行）').replace('%@',String(info.preview.split('\n').length)),{stateEffect:false})
            .id('approval-expand-preview').fontSize(13).fontColor($r('app.color.ink')).backgroundColor(Color.Transparent)
            .onClick(()=>{ playTapFeedback(); this.previewExpanded = !this.previewExpanded; })
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(12).backgroundColor($r('app.color.context'))
    }
  }
  @Builder
  approvalAction(d:Decision,allow:boolean,stacked:boolean) {
    Button({type:ButtonType.Capsule,stateEffect:false}) {
      Text(this.tr(allow ? '仅本次允许' : '拒绝')).fontSize(15).fontWeight(FontWeight.Medium)
        .textAlign(TextAlign.Center).fontColor(allow ? $r('app.color.primary_action_text') : $r('app.color.ink'))
    }.id(allow ? 'approval-allow-once' : 'approval-deny')
      .width(stacked ? '100%' : undefined).layoutWeight(stacked ? 0 : 1)
      .constraintSize({minHeight:44}).padding({left:18,right:18,top:8,bottom:8})
      .backgroundColor(allow ? $r('app.color.primary_action_surface') : Color.Transparent)
      .border({width:allow ? 0 : 1,color:$r('app.color.session_modal_border')})
      .onClick(()=>this.send(d,allow ? 'approve' : 'deny',{}))
  }
  @Builder
  approvalCard(d:Decision,info:ApprovalDetails) {
    Column({space:8}) {
      if (this.folded) {
        Row({space:10}) {
          this.approvalIcon(info)
          Text(info.reason ? this.approvalCopy(info.destructive ? '高危操作 · %@' : '需要确认 · %@',info) : d.title?.trim() || this.tr('需要确认'))
            .layoutWeight(1).fontSize(15.5).fontWeight(FontWeight.Medium)
          Text(this.tr('展开确认')).fontSize(11.5).fontWeight(FontWeight.Medium)
            .padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
            .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
        }.width('100%').padding({left:16,right:16,top:12,bottom:12}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(()=>{ playTapFeedback(); this.folded = false; })
      } else {
        Row({space:5}) {
          Image($r('app.media.down')).width(11).height(11)
          Text(this.tr('收起查看上下文')).fontSize(12.5).lineHeight('17fp')
        }.padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityText(this.tr('收起确认')).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick(()=>{ playTapFeedback(); this.folded = true; this.previewExpanded = false; })
        Column({space:8}) {
          Row({space:8}) {
            this.approvalIcon(info)
            Text(this.tr(info.destructive ? '高危操作确认' : '需要确认')).layoutWeight(1).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(info.destructive ? this.approvalInk(true) : $r('app.color.secondary'))
            this.decisionPager(d)
          }.width('100%')
          Scroll() {
            Column({space:12}) {
              this.approval(info)
              if (d.summaryTruncated) {
                Text(this.tr('部分内容已截断，完整操作请在电脑端查看。')).fontSize(12.5).fontColor(this.approvalInk(false))
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }.width('100%').constraintSize({maxHeight:this.approvalBodyHeight(!!info.reason)})
            .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
          if (info.reason) {
            Scroll() {
              this.approvalWarning(info)
            }.width('100%').constraintSize({maxHeight:this.warningHeight()})
              .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
          }
          if (this.canRespond(d)) {
            if (this.getUIContext().px2vp(this.getUIContext().fp2px(16))>=24) {
              Column({space:8}) {
                this.approvalAction(d,true,true)
                this.approvalAction(d,false,true)
              }.width('100%')
            } else {
              Row({space:10}) {
                this.approvalAction(d,false,false)
                this.approvalAction(d,true,false)
              }.width('100%')
            }
          } else { this.pendingStatus(d) }
        }.alignItems(HorizontalAlign.Start).width('100%').padding({left:18,right:18,top:14,bottom:16}).borderRadius(24)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
      }
    }.width('100%')
  }
  @Builder
  decisionArrow(d:Decision,step:number) {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Image($r('app.media.reply_chevron_right')).width(14).height(14).rotate({angle:step>0 ? 0 : 180})
        .colorFilter(iconTint($r('app.color.ink')))
    }.width(36).height(36).backgroundColor(Color.Transparent)
      .accessibilityText(this.tr(d.questionId ? step>0 ? '下一项' : '上一项' : step>0 ? '下一项确认' : '上一项确认'))
      .enabled(!this.busy && !!this.view?.rows[this.view!.rows.findIndex(v=>decisionKey(v)===this.selected)+step])
      .onClick(()=>{
        const index = this.view?.rows.findIndex(v=>decisionKey(v)===this.selected) ?? -1;
        const next = this.view?.rows[index+step];
        if (index>=0 && next && !this.busy) {
          this.panel.scrollEdge(Edge.Top);
          playTapFeedback();
          this.choose(next);
        }
      })
  }
  @Builder
  decisionPager(d:Decision) {
    if ((this.view?.rows.length ?? 0)>1) {
      Row() {
        this.decisionArrow(d,-1)
        Text(String(this.view!.rows.findIndex(v=>decisionKey(v)===this.selected)+1)+' / '+this.view!.rows.length).fontSize(14)
        this.decisionArrow(d,1)
      }
    }
  }

  @Builder
  mediaCard(d:Decision,info:MediaQuestion) {
    Column({space:8}) {
      if (this.folded) {
        Row({space:10}) {
          Image(info.video ? $r('app.media.media_confirmation_film') : $r('app.media.media_confirmation_photo')).width(16).height(16)
          Text(this.title(d)).layoutWeight(1).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).fontSize(15.5).fontWeight(600)
          Text(this.tr('展开确认')).fontSize(11.5).lineHeight('16fp').fontWeight(FontWeight.Medium)
            .padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
            .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
        }.width('100%').padding({left:16,right:16,top:12,bottom:12}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(()=>{ playTapFeedback(); this.folded = false; })
      } else {
        Row({space:5}) {
          Image($r('app.media.down')).width(11).height(11)
          Text(this.tr('收起查看上下文')).fontSize(12.5).lineHeight('17fp')
        }.padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityText(this.tr('收起确认')).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick(()=>{ playTapFeedback(); this.folded = true; this.previewExpanded = false; })
        Column({space:8}) {
          Row({space:12}) {
            Stack() {
              Image(info.video ? $r('app.media.media_confirmation_film_accent') : $r('app.media.media_confirmation_photo_accent')).width(17).height(17)
            }.width(36).height(36).borderRadius(11).backgroundColor('#1F007AFF').accessibilityLevel('no-hide-descendants')
            Column({space:2}) {
              Text(this.title(d)).fontSize(17).lineHeight('24fp').fontWeight(600)
              Text(this.tr('确认后开始生成，切换会话不影响生成，完成后结果会出现在对话中。'))
                .fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%')
          if (!this.canRespond(d)) { this.pendingStatus(d) }
          this.media(d,d.questions![0],info)
          this.questionStop(d)
        }.alignItems(HorizontalAlign.Start).width('100%').padding({left:18,right:18,top:14,bottom:16}).borderRadius(24)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
      }
      if ((this.view?.rows.length ?? 0)>1) { Row({space:8}) { this.decisionPager(d) } }
    }.width('100%')
  }
  private showsQuestionStop(d:Decision):boolean {
    return this.canStopExpired && !this.stopping && !this.busy && !this.pending && this.networkAvailable &&
      this.baseline && !this.stale && !!this.view?.ready && this.run === this.view.run && this.run === d.runId &&
      this.selected === decisionKey(d) && !!d.questionId && d.status === 'pending' && d.resolution?.phase === 'idle' &&
      Date.parse(d.expiresAt) <= this.now();
  }
  private decisionStatus(d:Decision):string {
    if (!d.questionId) {
      return this.busy ? '正在提交' : this.pending ? '正在核对处理结果' : this.stale || !this.view?.ready ? '状态正在同步' :
        Date.parse(d.expiresAt)<=this.now() ? '审批已失效' : '请在电脑处理';
    }
    if (this.stopping) return '正在停止，草稿会保留';
    if (this.pending || this.busy || d.resolution?.phase === 'submitting' || d.resolution?.phase === 'unknown') {
      return '正在核对回答，请勿重复提交';
    }
    const deadline = Date.parse(d.expiresAt);
    if (!Number.isFinite(deadline)) return '暂不支持手机回答，请在电脑处理';
    if (this.showsQuestionStop(d)) return '已超时，可在电脑回答或停止本轮';
    if (deadline <= this.now()) return '已超时，请在电脑回答';
    if (d.requiresLocalAction || !d.remoteAllowed) return '仅限在电脑上回答';
    if (!this.networkAvailable) return '手机已离线，请检查网络';
    if (this.device && this.device.connectionStatus !== 'online') return '电脑已离线，请检查连接';
    if (this.stale || !this.baseline || !this.view?.ready || !this.device || !this.caps ||
      this.run !== this.view.run || this.run !== d.runId) return '正在同步问题…';
    return '暂不支持手机回答，请在电脑处理';
  }
  @Builder
  pendingStatus(d:Decision) {
    Text(this.tr(this.decisionStatus(d))).id('question-status').fontSize(d.questionId ? 13 : 12.5)
      .fontColor($r('app.color.secondary')).width('100%').padding(d.questionId ? {left:10,right:10,top:8,bottom:8} : 0)
      .backgroundColor(d.questionId ? $r('app.color.session_modal_border') : Color.Transparent).borderRadius(10)
  }
  @Builder
  questionStop(d:Decision) {
    if (this.showsQuestionStop(d)) {
      this.mediaAction(this.tr('停止本轮'),false,()=>{
        if (this.showsQuestionStop(d)) this.stopExpired(d.runId);
      })
    }
  }
  @Builder
  questionCard(d:Decision) {
    Column({space:8}) {
      if (this.folded) {
        Row({space:10}) {
          Image($r('app.media.conversation_question_bubble')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.title(d)).layoutWeight(1).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).fontSize(15.5)
            .fontWeight(600).fontColor($r('app.color.ink'))
          if ((d.questions?.length ?? 0)>1) {
            Text(String(this.step+1)+' / '+d.questions!.length).fontSize(12.5).fontColor($r('app.color.secondary'))
          }
          Text(this.tr('展开回答')).fontSize(11.5).lineHeight('16fp').fontWeight(FontWeight.Medium)
            .padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
            .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
        }.id('question-reopen').width('100%').padding({left:16,right:16,top:12,bottom:12}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(()=>{ playTapFeedback(); this.folded = false; })
      } else {
        Row({space:5}) {
          Image($r('app.media.down')).width(11).height(11).colorFilter(iconTint($r('app.color.ink')))
          Text(this.tr('收起查看上下文')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
        }.id('question-collapse').padding({left:12,right:12,top:6,bottom:6}).borderRadius(20)
          .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
          .accessibilityGroup(true).accessibilityText(this.tr('收起问题')).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick(()=>{ playTapFeedback(); this.dismissReply(); this.folded = true; })
        Stack({alignContent:Alignment.Bottom}) {
          if (this.step+1<(d.questions?.length ?? 0)) {
            Row().width('calc(100% - 16vp)').height(28).borderRadius(22).backgroundColor(this.dark ? '#11141C' : '#E8EAF0')
              .border({width:0.75,color:$r('app.color.session_modal_border')})
          }
          Column({space:8}) {
            Row({space:8}) {
              Image($r('app.media.conversation_question_bubble')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
              Text(this.title(d)).layoutWeight(1).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary'))
            }.width('100%')
            if (!this.canRespond(d)) { this.pendingStatus(d) }
            if (d.questions?.[this.step]) {
              ForEach([d.questions![this.step]],(item:QuestionItem)=>{ this.question(d,item) },(item:QuestionItem)=>item.questionId)
            }
            this.questionStop(d)
          }.alignItems(HorizontalAlign.Start).width('100%').padding({left:18,right:18,top:14,bottom:16}).borderRadius(24)
            .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border')})
            .margin({bottom:this.step+1<(d.questions?.length ?? 0) ? 7 : 0})
        }.width('100%')
      }
      if ((this.view?.rows.length ?? 0)>1) { Row({space:8}) { this.decisionPager(d) } }
    }.width('100%')
  }
  build() {
    if (this.row()) {
      Scroll(this.panel) {
        Column() {
          ForEach([this.row()!],(decision:Decision) => {
            if (!decision.questionId) {
              this.approvalCard(decision,this.presentation(decision))
            } else if (mediaQuestion(decision.questions)) {
              this.mediaCard(decision,mediaQuestion(decision.questions)!)
            } else { this.questionCard(decision) }
          },(decision:Decision) => decisionKey(decision)+(decision.questionId ? '' : this.contextVersion))
        }.width('100%')
      }.width('100%').constraintSize({maxWidth:560,maxHeight:this.approvalHeight})
        .backgroundColor(Color.Transparent)
        .margin({top:this.folded ? ConversationMessageSpacing.noticeVertical : 0,
          bottom:this.folded ? ConversationMessageSpacing.noticeVertical : 0})
    } else if (this.stale && ['waiting_approval','waiting_user','waiting_local'].includes(this.status)) {
      ReadRetryRow({label:this.tr('状态同步失败，点击重试'),controlId:'decision-retry',
        retryEnabled:!this.busy && !this.retrying,retry:() => this.retryStatus()})
        .margin({top:ConversationMessageSpacing.noticeVertical,bottom:ConversationMessageSpacing.noticeVertical})
    } else if (this.status === 'waiting_local' || this.status === 'waiting_approval') {
      DesktopRunNotice({title:this.tr('任务正在等待确认'),informational:true,
        detail:this.tr(this.status === 'waiting_local' ? '请在电脑端查看并处理确认事项。' : '正在获取确认内容，请稍候；也可在电脑端查看。')})
        .id('decision-waiting')
    }
  }
}
