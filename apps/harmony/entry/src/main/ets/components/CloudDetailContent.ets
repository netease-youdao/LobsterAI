import { ActivityIndicator, refreshIndicator } from './ActivityIndicator';
import { SheetIconButton } from './SheetIconButton';
import { glassControl, glassBackFace, navigationBackdrop, navigationHeight } from './GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { messageCopyMenu } from './MessageCopyMenu';
import { ReadStateContent } from './ReadStateContent';
import { CameraDraftOwner } from '../model/CameraDraft';
import { cloudModelChanged,cloudOperationMessage,cloudSubmitMessage } from '../model/CloudFailure';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { ConversationTitleText } from './ConversationTitleText';
import { ConversationChoiceMark } from './ConversationChoiceMark';
import { SystemBarLayer } from '../model/AppTheme';
import { drawerMenuFace } from './DrawerMenuFace';
import { CompactConfirmationDialog } from './CompactConfirmationDialog';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { readCloudChunk } from '../model/CloudDownload';
import { ConversationMoreButton } from './ConversationMoreButton';
import { CloudImagePanel } from './CloudImagePanel';
import { CloudModelSheet } from './CloudModelSheet';
import { CloudDraftUploads,CloudFilePolicy,CloudInputAsset,validateCloudFiles } from '../model/CloudUploads';
import { uploadCloudInputs,cloudLocalFiles } from '../model/CloudInputUpload';
import { CloudPendingInput,withCloudPendingInput } from '../model/CloudPendingInput';
import { MessageAttachmentLabel } from './MessageAttachmentLabel';
import { HomeComposer, conversationDisclaimer } from './HomeComposer';
import { HomeAttachment } from '../model/HomeAttachment';
import { ConversationLoadingCurtain } from './ConversationLoadingCurtain';
import { ConversationTail, showReturnButton } from '../model/ConversationScroll';
import { ConversationBottomButton } from './ConversationBottomButton';
import { connection } from '@kit.NetworkKit';
import { ArtifactPreview } from './ArtifactPreview';
import { ArtifactGroup } from './ArtifactGroup';
import { ArtifactCard } from './ArtifactCard';
import { ConversationShare } from './ConversationShare';
import { ShareRow,selectedFor } from '../model/ConversationShare';
import { cloudFileSize, CloudShareFile,cloudShareRows,cloudLinkedFile,matchingOriginals,cloudArtifact,cloudLinkNames } from '../model/CloudShare';
import { Artifact, inlineImage } from '../model/Artifacts';
import { inputImageColumns, userAttachmentGroups } from '../model/InputAttachment';
import { downloadFailureMessage, OriginalVersion,httpFileSource,downloadOriginal } from '../model/ArtifactDownload';
import { pasteboard } from '@kit.BasicServicesKit';
import { CloudReplyDetails } from './CloudReplyDetails';
import { CloudUsage,mergeUsage,usageLabel,usageHosts,refreshCurrentUsage } from '../model/CloudCredits';
import { CloudRunNotice } from './CloudRunNotice';
import { recoverCloudWrites,activeCloudWrites,cloudTurnJournal,cloudCommandJournal } from '../model/CloudCommandStore';
import { textTurn,resolveFollowTurn,TurnModel } from '../model/CloudFollowTurn';
import { util } from '@kit.ArkTS';
import { CloudQuestion,CloudChoice,CloudPromptLayout,cloudPromptLayout,questionDraftKey,toggleAnswerOption,pendingQuestion,questionStatus,answeredQuestionSummary,cloudAnswer,sendCloudCommand } from '../model/CloudQuestions';
import { CloudMessageReference } from './CloudMessageReference';
import { ConversationMessageSpacing, CloudSpacingRow, cloudRowSpacing } from '../model/ConversationMessageSpacing';
import { ActivityRow,cloudActivityRows } from '../model/CloudActivity';
import { callTitle,replyTime } from '../model/ToolCalls';
import { ThinkingCard } from './ThinkingCard';
import { CloudToolContent } from './CloudToolContent';
import { ActivityRowLabel } from './ToolCallCard';
import { thinkingBody } from '../model/Thinking';
import { CloudTaskStream } from '../model/CloudTaskStream';
import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { CloudContentRef,RunNotice,cloudFailureNotice,Run,CloudHeader,CloudCompletion,cloudHeader,cloudReplyModel,runNotice,readPastRuns,CloudAccess,cloudAccess,CloudTaskDetail,cloudId,CloudMessage,CloudTool,cloudToolPath,cloudToolRef,cloudToolPreview,cloudToolTitle,cloudToolStatus,cloudToolDetails,CloudRead } from '../model/CloudTasks';
import { CloudModelChoice,followModelRows,selectedFollowModel } from '../model/CloudModels';
import { CloudReadFailure,cloudRead,turnRejected,withCloudReadAuthorization } from '../model/CloudRequest';
import { visibleText,cloudCopyText,conversationPageMaxWidth } from '../model/Conversation';
import { ReplyMarkdown } from './ReplyMarkdown';
import { QuestionMarkdown } from './QuestionMarkdown';
import { interfaceText } from '../model/InterfaceText';


interface ImageAvailability { available?:boolean }
interface NextFileOptions { imageGeneration?:ImageAvailability; inputPolicy?:CloudFilePolicy }
interface TaskFileOptions { id:string; version:string; inputPolicy?:CloudFilePolicy; nextRunOptions?:NextFileOptions }
interface AttachmentList { items:CloudShareFile[] }
class MissingTaskSnapshot extends Error {}
export interface CloudTaskParams { initialInput?:CloudPendingInput; composerWhileLoading?:boolean; title?:string; id:string; owner:string; origin:string; environment:string }

@Component
export struct CloudDetailContent {
  onScrollTouch?: (active:boolean) => void;
  private pageBars = new SystemBarLayer();
  private filesBars = new SystemBarLayer();
  private modelBars = new SystemBarLayer();
  @StorageProp('avatarDarkMode') dark:boolean = false;
  task:CloudTaskParams = {id:'',owner:'',origin:'',environment:''};
  onInitialInputConfirmed?:(requestId:string)=>void;
  @Prop @Watch('hostVisibilityChanged') hostVisible:boolean;
  onMenu?:()=>void;
  onExit:()=>void = () => {};
  registerBack?:(fn:()=>boolean)=>void;
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State rows:ActivityRow[] = [];
  @State modelRows:CloudModelChoice[] = [];
  @State modelExplicit?:CloudModelChoice = undefined;
  @State modelOpen:boolean = false;
  @State modelError:boolean = false;
  @State modelLoading:boolean = false;
  private imageOptionsVersion:string = '';
  private modelVersion:string = '';
  private modelRequest:number = 0;
  @State followVersion:string = '';
  @State stopRunStatus:string = '';
  @State stopping:boolean = false;
  @State deleteVersion:string = '';
  @State deleting:boolean = false;
  @State snapshotReady:boolean = false;
  @State fileTransfers:number = 0;
  @State sheetTransfer:string = '';
  @State filesOpen:boolean = false;
  @State menuOpen:boolean = false;
  @State deleteConfirmOpen:boolean = false;
  @State sheetFiles:CloudShareFile[] = [];
  @State moreFiles:boolean = false;
  @State filePageError:string = '';
  private fileRetryRefresh:boolean = false;
  @State filePageLoading:boolean = false;
  @State taskFileNames:string[] = [];
  private namedArtifacts?:CloudShareFile[];
  @State question?:CloudQuestion = undefined;
  @State questionOpen:boolean = false;
  @State questionComposerHeight:number = 108;
  @State answerFocused:boolean = false;
  private questionScroller:Scroller = new Scroller();
  private questionMounted:boolean = false;
  @State answerText:string = '';
  @State choices:string[] = [];
  @State followEditing:boolean = false;
  @State filePolicy?:CloudFilePolicy = undefined;
  private uploadDraft:string = util.generateRandomUUID();
  private stagedUploads:CloudDraftUploads = new CloudDraftUploads();
  private releaseUpload?: (id:string)=>void;
  private pendingTurn?: ()=>boolean;
  private discardUploads(confirmed:boolean = false):void {
    const staged = this.stagedUploads;
    let release = this.releaseUpload;
    try {
      if (confirmed || this.pendingTurn?.()) release = undefined;
    } catch (_) { release = undefined; }
    this.stagedUploads = new CloudDraftUploads();
    this.uploadDraft = util.generateRandomUUID();
    this.releaseUpload = undefined; this.pendingTurn = undefined;
    staged.discard(release);
  }
  @State @Watch('syncCameraDrafts') followAttachments:HomeAttachment[] = [];
  private cameraDrafts = new CameraDraftOwner();
  private syncCameraDrafts():void {
    this.cameraDrafts.update(this.followAttachments.concat(this.pendingInput?.attachments || []));
  }
  @State composerGeneration:number = 0;
  @StorageProp('keyboardVisible') keyboardVisible:boolean = false;
  @State @Watch('followDraftChanged') followDraft:string = '';
  @State rejection?:RunNotice = undefined;
  @State followError:string = '';
  @State sending:boolean = false;
  @State submitted:string = '';
  @State clock:number = Date.now();
  private questionTimer:number = -1;
  @State questionKey:string = '';
  private taskId:string = '';
  private usages:Map<string,CloudUsage> = new Map();
  private usageKey:string = '';
  private usageGeneration:number = 0;
  private pastRuns:Map<string,Run> = new Map();
  @State copiedId:string = '';
  private copyGeneration:number = 0;
  private copyTimer:number = -1;
  @State linkedOpen:boolean = false;
  private linkedFile:Artifact = {};
  private linkedPath:string = '';
  private linkPending:boolean = false;
  private linkGeneration:number = 0;
  @State shareBackRequest:number = 0;
  @State sharing:boolean = false;
  @State shareCandidates:ShareRow[] = [];
  @State shareSelection:string[] = [];
  private openingShare:boolean = false;
  private shareScope:()=>boolean = () => false;
  @State attachmentLoading:string[] = [];
  @State attachmentFailures:Map<string,string> = new Map();
  @State originals:Map<string,CloudShareFile[]> = new Map();
  private expandedGroups:string[] = [];
  @State expandedAnswers:string[] = [];
  private readonly stepHeight:number = 32;
  private readonly groupHeight:number = 36;
  private openThoughts:Set<string> = new Set();
  @State expandedTools:string[] = [];
  @State title:string = '';
  @State private titleSlotWidth:number = 248;
  @State header:CloudHeader = {kind:'idle',label:'云端运行'};
  @State completed:boolean = false;
  private completion = new CloudCompletion();
  private completionTimer:number = -1;
  private headerRun:string = '';
  private network?:connection.NetConnection;
  @State offline:boolean = false;
  @State activeWindow:boolean = false;
  private networkChanged = ():void => {
    const wasOffline = this.offline;
    try { this.offline = !connection.hasDefaultNetSync(); } catch (_) { return; }
    if (!this.activeWindow || !this.visible) return;
    this.syncHeader();
    if (wasOffline && !this.offline) {
      // An in-flight snapshot may still be timing out on the previous network.
      this.busy = false;
      this.load(false,false,!!this.access && this.snapshotReady);
    }
  };
  private syncHeader():void {
    if (!this.activeWindow) return;
    const run = this.detail.run;
    const next = cloudHeader(run,this.detail.messages,this.detail.tools,this.offline);
    const id = run?.id || '';
    if (next.kind!==this.header.kind || id!==this.headerRun) {
      clearTimeout(this.completionTimer);
      this.completed = this.completion.update(id,next);
      if (this.completed) this.completionTimer = setTimeout(() => { this.completed = false; },1200);
    }
    this.headerRun = id;
    this.header = next;
  }
  private titleTint():ResourceColor {
    if (this.completed) return $r('app.color.cloud_online');
    if (this.header.kind==='waiting') return $r('app.color.drawer_attention');
    if (this.header.kind==='error') return $r('app.color.login_error');
    return $r('app.color.secondary');
  }
  @State busy:boolean = false;
  @State failed:boolean = false;
  private readError?:Error;
  private readFailureMessage():string {
    if (this.offline) return this.tr('网络连接失败，请检查网络');
    return this.tr(this.readError ? cloudOperationMessage(this.readError) : '暂时无法完成操作，请稍后重试');
  }
  @State more:boolean = false;
  @State pullingHistory:boolean = false;
  private userScrolling:boolean = false;
  private stream?:CloudTaskStream;
  private reconnect:number = -1;
  private backoff:number = 2000;
  private scroller:Scroller = new Scroller();
  private firstVisible:number = 0;
  private lastVisible:number = -1;
  private listHeight:number = 0;
  private hasScrolled:boolean = false;
  @State showBottom:boolean = false;
  private lastRow():number {
    return this.rows.length - 1 + (this.snapshotReady && this.failed ? 1 : 0);
  }
  private distanceToEnd():number {
    const last = this.lastRow();
    if (last < 0 || this.listHeight <= 0) return 0;
    if (this.lastVisible < last) return Infinity;
    const rect = this.scroller.getItemRect(last);
    return rect.y + rect.height - this.listHeight;
  }
  private updateBottom():void {
    this.showBottom = showReturnButton(this.hasScrolled,this.pinned,this.distanceToEnd(),this.showBottom);
  }
  @State private settling:boolean = false;
  private tail:ConversationTail = new ConversationTail();
  private scrollTimer:number = -1;
  private canFollow():boolean {
    return this.pinned && !this.userScrolling && !this.pullingHistory && this.activeWindow && this.rows.length > 0;
  }
  private followLayout(immediate:boolean = false):void {
    if (!this.canFollow()) return;
    this.tail.schedule((animate:boolean):boolean => {
      if (!this.canFollow() || this.scroller.isAtEnd()) return false;
      if (animate && this.tail.canAnimate(this.distanceToEnd())) this.scroller.scrollEdge(Edge.Bottom,{velocity:1600});
      else this.scroller.scrollToIndex(this.lastRow(),false,ScrollAlign.END);
      return true;
    },immediate);
  }
  private viewportChanged(height:number):void {
    this.listHeight = height;
    this.updateBottom();
    if (height > 0) this.followLayout();
  }
  private trackScroll(dy:number,source:ScrollSource):void {
    if (!dy || source === ScrollSource.SCROLLER || source === ScrollSource.SCROLLER_ANIMATION) return;
    if (source === ScrollSource.DRAG || dy < 0) {
      clearTimeout(this.scrollTimer);
      this.userScrolling = true;
      this.hasScrolled = true;
      this.pinned = false;
    }
  }
  private scrollSettled():void {
    if (!this.userScrolling) return;
    this.userScrolling = false;
    this.pinned = this.scroller.isAtEnd();
    this.updateBottom();
  }
  @State pageHeight:number = 800;
  @State pinned:boolean = true;
  private visible:boolean = false;
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private suspendWatch = ():void => { this.deleteDialog?.close(); this.activeWindow = false; this.completion = new CloudCompletion(); this.headerRun = ''; clearTimeout(this.completionTimer); this.completed = false; this.epoch++; this.linkGeneration++; this.linkPending = false; this.pullingHistory = false; this.userScrolling = false; this.copyGeneration++; clearTimeout(this.copyTimer); this.copiedId = ''; this.usageGeneration++; this.usageKey = ''; clearTimeout(this.questionTimer); this.stopStream(); this.tail.reset(); clearTimeout(this.scrollTimer); this.busy = false; };
  private foreground = ():void => {
    if (this.visible && !this.busy) {
      this.activeWindow = true;
      if (this.snapshotReady) this.syncQuestion();
      this.load(false);
    }
  };
  aboutToAppear():void {
    this.pendingInput = this.task.initialInput;
    if (this.pendingInput) {
      this.title = this.task.title || '';
      this.updateRows();
    }
    this.registerBack?.(() => this.handleBack());
    this.network = connection.createNetConnection();
    this.network.on('netAvailable',this.networkChanged);
    this.network.on('netLost',this.networkChanged);
    this.network.register(() => {});
    this.networkChanged();
    this.host().getApplicationContext().eventHub.on('lobsterBackground',this.suspendWatch);
    this.host().getApplicationContext().eventHub.on('lobsterForeground',this.foreground);
    this.hostVisibilityChanged();
  }
  private followDraftChanged():void { this.followError = ''; }
  aboutToDisappear():void {
    this.tail.reveal.cancel();
    this.cameraDrafts.close();
    this.modelBars.hide();
    this.filesBars.hide();
    this.pageBars.hide();
    this.visible = false;
    this.discardUploads();
    this.network?.unregister(() => {});
    this.suspendWatch();
    this.host().getApplicationContext().eventHub.off('lobsterBackground',this.suspendWatch);
    this.host().getApplicationContext().eventHub.off('lobsterForeground',this.foreground);
  }
  private epoch:number = 0;
  private retryOlder:boolean = false;
  private detail = new CloudTaskDetail();
  private pendingInput?:CloudPendingInput;
  @State private access?:CloudAccess = undefined;
  private tr(text:string):string { return interfaceText(text,this.language); }
  private hostVisibilityChanged():void {
    if (!this.hostVisible) {
      this.pageBars.hide();
      this.composerGeneration++; this.visible = false; this.suspendWatch();
      return;
    }
    // Index owns the bars for the embedded conversation, including drawer drags.
    if (!this.onMenu) this.pageBars.page(this.host(),$r('app.color.home_canvas'));
    if (this.snapshotReady) this.syncQuestion();
    this.modelVersion = ''; this.activeWindow = true; this.visible = true; this.access = undefined; this.busy = false; this.load(false);
  }
  private handleBack():boolean {
    if (!this.visible) return false;
    if (this.sharing) { this.shareBackRequest++; return true; }
    if (this.linkedOpen) { this.linkedOpen = false; return true; }
    if (this.modelOpen) { this.modelOpen = false; return true; }
    if (this.filesOpen) { this.filesOpen = false; return true; }
    if (this.showQuestion()) { this.deferQuestion(); return true; }
    return false;
  }
  private stopStream():void {
    this.stream?.close(); this.stream = undefined; clearTimeout(this.reconnect);
  }
  private display():void {
    const index = this.firstVisible;
    const anchor = this.pinned ? undefined : this.rows[index]?.key;
    const offset = anchor ? this.scroller.getItemRect(index).y : 0;
    this.syncQuestion(); this.syncCurrentUsage(); this.updateRows(); this.title = this.detail.title; this.syncHeader();
    if (this.snapshotReady) {
      this.tail.reveal.start(this.rows.length > 0 && !this.task.initialInput,() => this.listHeight > 0 &&
        this.lastVisible >= this.lastRow() && this.scroller.isAtEnd(),() => { this.settling = false; });
      this.settling = this.tail.reveal.waiting;
    }
    this.more = !!(this.detail.cursor || this.detail.toolCursor || this.detail.questionCursor);
    if (this.pinned) this.followLayout();
    else if (!this.userScrolling && anchor && this.rows[index]?.key !== anchor) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => {
        if (this.userScrolling || this.pinned) return;
        const now = this.rows.findIndex(row => row.key === anchor);
        if (now >= 0 && now !== index) this.scroller.scrollToIndex(now,false,ScrollAlign.START,{extraOffset:LengthMetrics.vp(-offset)});
      },0);
    }
  }
  private watch(read:CloudRead,access:CloudAccess,p:CloudTaskParams,epoch:number):void {
    const original = businessFormsConnection();
    if (!original || original.owner !== p.owner || original.origin !== p.origin) return;
    const current = ():boolean => {
      const conn = businessFormsConnection();
      return this.epoch === epoch && !!conn && sameBusinessLogin(original,conn);
    };
    if (!current()) return;
    const stream = new CloudTaskStream(); this.stream = stream;
    const reconnect = ():void => {
      const delay = this.backoff; this.backoff = Math.min(30000,delay*2);
      const deadline = Date.now()+delay;
      const poll = async ():Promise<void> => {
        if (!current()) return;
        try {
          const result = await this.detail.replay(read,access,p.id);
          if (!current()) return;
          if (result === 'deleted') { this.retired(p,p.id); this.onExit(); return; }
          if (result === 'changed') {
            this.display();
            // Replay can fall back to a snapshot when the event history has gaps.
            this.loadModels();
          }
        } catch (e) {
          if (!current()) return;
          if (e instanceof MissingTaskSnapshot || e instanceof CloudReadFailure && e.status === 404) {
            this.retired(p,p.id); this.onExit(); return;
          }
          if (e instanceof CloudReadFailure && e.status === 410) { this.load(false,false,true); return; }
        }
        if (!current()) return;
        const remaining = deadline-Date.now();
        if (remaining <= 0) this.watch(read,access,p,epoch);
        else this.reconnect = setTimeout(poll,Math.min(3000,remaining));
      };
      this.reconnect = setTimeout(poll,Math.min(1000,delay));
    };
    stream.start(read,access,p.origin,p.id,this.detail.sequence,current,e => {
      const result = this.detail.apply(p.id,e);
      if (result === 'changed') this.display();
      if (result === 'deleted') { this.retired(p,p.id); this.stopStream(); this.onExit(); }
      if (result === 'refresh') { this.display(); this.load(false,false,true); }
    },() => { this.backoff = 2000; },refresh => { if (refresh) this.load(false,false,true); else reconnect(); });
  }
  private async pullHistory():Promise<void> {
    try {
      if (this.more && !this.busy) {
        this.pinned = false;
        await this.load(true);
      }
    } finally { this.pullingHistory = false; }
  }
  private selectedModel():CloudModelChoice|undefined {
    return selectedFollowModel(this.modelRows,this.modelExplicit,this.detail.run?.selection?.model?.modelRef || '');
  }
  private followModelLabel():string {
    const selected = this.selectedModel();
    if (selected) return selected.displayName;
    if (this.modelExplicit) return this.tr('选择模型');
    const previous = this.detail.run?.selection?.model;
    return previous?.displayName || previous?.modelRef || (this.followVersion && (this.modelRows.length || this.modelError) ? this.tr('选择模型') : '');
  }
  private async loadModels(force:boolean = false):Promise<void> {
    const p = this.task, access = this.access, conn = businessFormsConnection();
    const version = this.detail.followVersion(p.id);
    if (!access?.uploadTargetPolicy) this.filePolicy = version && access?.fileUpload ? access.limits : undefined;
    if (!version || !access || !conn || !access.turnSelection && !access.uploadTargetPolicy && !access.imageGeneration) {
      if (access?.uploadTargetPolicy) this.filePolicy = undefined;
      this.imageOptionsVersion = ''; this.modelRequest++; this.modelVersion = ''; this.modelRows = []; this.modelExplicit = undefined;
      this.modelLoading = false; this.modelError = false; this.modelOpen = false; return;
    }
    if (!force && version===this.modelVersion) return;
    const current = this.fileScope(true), request = ++this.modelRequest;
    if (!current()) return;
    if (this.modelVersion!==version) { this.modelRows = []; if (access.uploadTargetPolicy) this.filePolicy = undefined; }
    this.modelVersion = version; this.modelLoading = true; this.modelError = false;
    try {
      const raw = await cloudRead(conn)('tasks/'+cloudId(p.id)+(access.turnCredits ? '?includeTurnUsage=true' : ''),access.environment);
      const options = JSON.parse(raw) as TaskFileOptions;
      if (options.id!==p.id || options.version!==version) throw new Error('任务状态已变化，请刷新后重试');
      const rows = access.turnSelection ? followModelRows(raw,p.id,version) : [];
      if (request===this.modelRequest && current()) {
        this.imageOptionsVersion = options.nextRunOptions?.imageGeneration?.available===true ? version : '';
        this.modelRows = rows;
        if (access.uploadTargetPolicy && access.fileUpload) this.filePolicy = options.nextRunOptions?.inputPolicy || options.inputPolicy;
      }
    } catch (_) {
      if (request===this.modelRequest && current()) { this.imageOptionsVersion = ''; this.modelError = !!access.turnSelection; this.modelRows = []; if (access.uploadTargetPolicy) this.filePolicy = undefined; }
    } finally { if (request===this.modelRequest) this.modelLoading = false; }
  }
  @Builder
  modelSheet() {
    CloudModelSheet({rows:this.modelRows,selected:this.selectedModel(),busy:this.modelLoading || this.busy,locked:this.modelLoading || this.busy,
      emptyTitle:this.modelError ? '加载失败，点击重试' : '暂无可用模型',emptyHint:this.modelError ? '请稍后再试' : '当前账号还没有可用于云端对话的模型',
      onClose:() => { this.modelOpen = false; },onRefresh:() => this.load(false),onSelect:(choice:CloudModelChoice) => {
        if (this.detail.followVersion(this.taskId)!==this.modelVersion) return;
        if (this.selectedModel()?.modelRef!==choice.modelRef || this.selectedModel()?.version!==choice.version) this.modelExplicit = choice;
        this.modelOpen = false;
      }})
  }
  private async load(older:boolean,outputs:boolean = false,resync:boolean = false):Promise<void> {
    if (this.busy || !this.task.id) return;
    const current = resync ? this.fileScope(true) : undefined;
    if (resync && (!this.activeWindow || !this.snapshotReady || !this.access || !current?.())) return;
    this.stopStream();
    const epoch = ++this.epoch;
    let resumeStream:(()=>void)|undefined;
    this.filePageLoading = outputs;
    this.busy = true;
    if (!outputs) {
      if (!resync) { this.failed = false; this.readError = undefined; }
      this.retryOlder = older;
    }
    try {
      const p = this.task;
      this.taskId = p.id;
      if (!this.snapshotReady) this.title = p.title || '';
      const conn = businessFormsConnection();
      if (!conn || conn.owner !== p.owner || conn.origin !== p.origin) { this.onExit(); return; }
      let request = cloudRead(conn);
      const read:CloudRead = async (path:string,env:string,body?:string,ref?:CloudContentRef,images?:boolean):Promise<string> => {
        if (epoch !== this.epoch) throw new Error('页面已关闭');
        let raw:string;
        try {
          raw = await request(path,env,body,ref,images);
        } catch (e) {
          if (e instanceof CloudReadFailure && e.status===404 && path.split('?')[0]==='tasks/'+cloudId(p.id)+'/snapshot') {
            throw new MissingTaskSnapshot();
          }
          throw e as Error;
        }
        if (epoch !== this.epoch) throw new Error('页面已关闭');
        return raw;
      };
      const access = this.access || cloudAccess(await read('capabilities',''));
      if (!access || access.environment !== p.environment || epoch !== this.epoch) throw new Error('环境已切换');
      request = cloudRead(conn,access.errorContractV2);
      if (!this.access && !older) await this.recoverCommand(p,read);
      if (epoch !== this.epoch) return;
      this.access = access;
      resumeStream = () => this.watch(read,access,p,epoch);
      await this.detail.load(read,access,p.id,older,outputs);
      if (epoch !== this.epoch) return;
      this.snapshotReady = true;
      if (resync) { this.failed = false; this.readError = undefined; }
      if (outputs || !older) { this.filePageError = ''; this.fileRetryRefresh = false; }
      this.display(); this.watch(read,access,p,epoch);
      this.fetchPastRuns(read,access,p.id,epoch);
      this.loadModels(this.modelOpen || this.modelError);
    } catch (e) {
      if (epoch === this.epoch) {
        if (e instanceof MissingTaskSnapshot) {
          const p = this.task;
          if (this.taskId===p.id) this.retired(p,p.id);
          this.onExit(); return;
        }
        if (older && e instanceof CloudReadFailure && e.status===410) {
          this.busy = false;
          await this.load(false);
          if (outputs && this.failed) {
            this.filePageError = this.readFailureMessage();
            this.fileRetryRefresh = true;
          }
        } else {
          if (outputs) this.filePageError = cloudOperationMessage(e as Error);
          else { this.readError = e as Error; this.failed = true; }
          if (older) resumeStream?.();
          // An event gap invalidates the subscription. A transient snapshot
          // failure must not leave a previously live conversation disconnected.
          else if (current?.() && this.activeWindow && !this.offline &&
            (!(e instanceof CloudReadFailure) || e.retryable!==false && (e.status===408 || e.status===429 || e.status>=500))) {
            const delay = this.backoff;
            this.backoff = Math.min(30000,delay*2);
            this.reconnect = setTimeout(() => {
              if (epoch===this.epoch && this.activeWindow && !this.offline && current?.()) this.load(false,false,true);
            },delay);
          }
        }

      }
    }
    finally { if (epoch === this.epoch) { this.busy = false; this.filePageLoading = false; } }
  }
  private syncQuestion():void {
    clearTimeout(this.questionTimer);
    const now = Date.now(), run = this.detail.run;
    this.clock = now;
    const q = this.detail.questions.find(item => pendingQuestion(item,run?.id,run?.status,now));
    const key = questionDraftKey(this.taskId,q);
    if (key !== this.questionKey) {
      if (this.questionMounted) {
        this.getUIContext().getFocusController().clearFocus();
        this.questionScroller.scrollEdge(Edge.Top);
      }
      this.questionKey = key; this.questionOpen = !!q; this.answerText = ''; this.choices = []; this.submitted = '';
    }
    this.question = q;
    let next = Infinity;
    for (const item of this.detail.questions) {
      const expiry = Date.parse(item.expiresAt || '');
      if (item.status === 'pending' && expiry>now) next = Math.min(next,expiry);
    }
    if (Number.isFinite(next)) this.questionTimer = setTimeout(() => this.syncQuestion(),Math.min(2147483647,next-now+1));
  }
  private async recoverCommand(p:CloudTaskParams,read:CloudRead):Promise<void> {
    const key = JSON.stringify([p.origin,p.owner,p.environment]);
    const epoch = this.epoch;
    await recoverCloudWrites(this.host(),key,(path,body,images) => read(path,p.environment,body,undefined,images),(route,error) => {
      if (route!=='tasks/'+p.id+'/runs' || this.epoch!==epoch) return;
      if (!error) this.rejection = undefined;
      else if (error instanceof CloudReadFailure && error.failure) this.rejection = cloudFailureNotice(error.failure,[p.id,error.diagnosticId,error.requestId]);
    },id => this.retired(p,id));
  }
  private async checkPickedCloudFiles(items:HomeAttachment[]):Promise<void> {
    const current = this.fileScope(), version = this.followVersion;
    const files = await cloudLocalFiles(items,current,this.host().cacheDir);
    if (!current() || !version || this.followVersion!==version || !this.filePolicy || this.sending) throw new Error('当前输入已变化');
    validateCloudFiles(files,this.filePolicy,this.language.startsWith('en'));
  }
  private async sendFollowup(dictated:boolean = false):Promise<void> {
    const p = this.task, current = this.fileScope(), conn = businessFormsConnection();
    const key = JSON.stringify([p.origin,p.owner,p.environment]), version = this.detail.followVersion(p.id);
    const draft = this.followDraft, selected = this.selectedModel();
    const files = this.followAttachments.slice(), fileKey = JSON.stringify(files.map(f => f.id));
    const submit = analytics.begin('input_submit',{operation:'submit',page:'cloud_followup',conversation_state:'continue',
      input_mode:dictated ? 'voice' : 'text',attachment_count:String(files.length)});
    const blocked = (reason:string):void => submit.record('local_result','blocked',{'reason_code':reason});
    if (this.busy || this.sending || activeCloudWrites.has(key)) return blocked('busy');
    if (!conn || !current() || !version) return blocked('unavailable');
    if (!draft.trim() && !files.length) return blocked('empty_input');
    if (this.modelExplicit && (!selected?.modelRef || !selected.version || this.modelVersion!==version || this.modelLoading)) return blocked('model_unavailable');
    if (new util.TextEncoder().encodeInto(draft).length>(this.access?.textLimit || 65536)) {
      this.followError = '输入内容过长，请精简后重试。'; return blocked('input_limit');
    }
    const model:TurnModel|undefined = this.modelExplicit && selected?.modelRef && selected.version ?
      {modelRef:selected.modelRef,version:selected.version} : undefined;
    const request = cloudRead(conn,this.access?.errorContractV2), staged = this.stagedUploads;
    const journal = cloudTurnJournal(this.host(),key);
    this.pendingTurn = ():boolean => !!journal.get();
    this.releaseUpload = (id:string):void => {
      request('assets/uploads/'+cloudId(id)+'/abort',p.environment,JSON.stringify({requestId:util.generateRandomUUID()})).catch(() => {});
    };
    activeCloudWrites.add(key); this.sending = true; this.followError = ''; this.rejection = undefined;
    let postedRoute = '';
    let accepted = false;
    let reported = false;
    const pending:CloudPendingInput = {requestId:util.generateRandomUUID(),text:draft,attachments:files,afterSeq:this.detail.sequence};
    try {
      if (cloudCommandJournal(this.host(),key).get()) { this.followError = '上一项操作正在确认，请稍后重试'; return blocked('busy'); }
      submit.record('dispatch','started');
      this.pendingInput = pending;
      this.display();
      const scope = ():boolean => current() && this.stagedUploads===staged && this.detail.followVersion(p.id)===version && this.followDraft===draft &&
        (!this.modelExplicit && !model || !!model && this.modelVersion===version && this.selectedModel()?.modelRef===model.modelRef &&
          this.selectedModel()?.version===model.version) &&
        JSON.stringify(this.followAttachments.map(f => f.id))===fileKey;
      let assets:CloudInputAsset[] = [];
      if (files.length) {
        const policy = this.filePolicy;
        if (!policy || !this.access?.fileUpload) throw new Error('附件数量或大小超过限制');
        assets = await uploadCloudInputs(conn,p.environment,this.access.uploadTargetPolicy ? {taskId:p.id} : undefined,policy,this.uploadDraft,files,
          staged,scope,this.language.startsWith('en'),this.host().cacheDir,'cloud_followup');
        if (!scope()) {
          if (current()) this.followError = '任务状态已变化，请刷新后重试';
          return blocked('target_changed');
        }
      }
      const ok = await resolveFollowTurn(textTurn(p.id,version,draft,pending.requestId,model,assets,this.access?.imageGeneration===true && this.imageOptionsVersion===version),journal,
        (route,body,images) => { postedRoute = route; return request(route,p.environment,body,undefined,images); },turnRejected,
        (_task,run,message) => { pending.runId = run; pending.messageId = message; },
        (stage,outcome,id) => {
          reported = true;
          if (stage==='local_result' && outcome==='failed') submit.record(stage,outcome,{'reason_code':'persistence'});
          else submit.record(stage,outcome,{'command_id':id});
        });
      accepted = ok;
      if (!current()) return;
      if (postedRoute==='tasks/'+p.id+'/runs') this.rejection = undefined;
      if (ok && staged===this.stagedUploads && this.followDraft===draft && fileKey===JSON.stringify(this.followAttachments.map(f => f.id))) {
        this.followDraft = ''; this.modelExplicit = undefined; this.followAttachments = [];
      }
      if (ok && staged===this.stagedUploads) this.discardUploads(true);
      if (!ok) this.followError = '上次发送已确认，请再次发送当前消息';
      await this.load(false);
    } catch (e) {
      if (!reported) blocked('failed');
      if (current()) {
        if ((!postedRoute || postedRoute==='tasks/'+p.id+'/runs') && e instanceof CloudReadFailure && e.failure) {
          this.rejection = cloudFailureNotice(e.failure,[p.id,e.diagnosticId,e.requestId]);
        } else {
          this.getUIContext().getPromptAction().showToast({message:this.tr(cloudSubmitMessage(e as Error,false))});
        }
        if (postedRoute==='tasks/'+p.id+'/runs' && e instanceof CloudReadFailure && turnRejected(e) && e.status===422 && e.code===48023 && staged===this.stagedUploads) this.discardUploads();
        const changed = (!postedRoute || postedRoute==='tasks/'+p.id+'/runs') && cloudModelChanged(e as Error);
        if (changed) {
          // Invalidate a concurrent options read as well as the cached version.
          this.modelRequest++; this.modelVersion = ''; this.modelRows = []; this.modelLoading = false;
          this.imageOptionsVersion = '';
          if (this.access?.uploadTargetPolicy) this.filePolicy = undefined;
        }
        if (changed || e instanceof CloudReadFailure && [409,410].includes(e.status)) await this.load(false);
      }
    } finally {
      if (!accepted && this.pendingInput===pending) {
        this.pendingInput = undefined;
        this.syncCameraDrafts();
        this.updateRows();
      }
      this.sending = false; activeCloudWrites.delete(key);
    }
  }
  private retired(p:CloudTaskParams,id:string):void {
    this.host().getApplicationContext().eventHub.emit('cloudTaskRetired',p.origin,p.owner,p.environment,id);
  }
  private deleteDialog?:CustomDialogController;
  private confirmDelete():void {
    const version = this.deleteVersion, p = this.task, current = this.fileScope();
    if (!version || !current() || this.deleting) return;
    const dialogBars = new SystemBarLayer();
    this.deleteDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:CompactConfirmationDialog({bars:dialogBars,destructive:true,title:this.tr('删除任务？'),message:this.tr('删除后将无法再查看这个云端任务的聊天记录'),
        cancelLabel:this.tr('取消'),confirmLabel:this.tr('删除'),cancelId:'cloud-delete-cancel',confirmId:'cloud-delete-confirm',
        confirmAction:() => { if (current()) this.deleteTask(p,version,current); }}),
      onDidDisappear:() => { this.deleteConfirmOpen = false; },
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,width:'100%',
      maskColor:$r('app.color.modal_scrim')
    });
    this.deleteConfirmOpen = true;
    this.deleteDialog.open();
  }
  private async deleteTask(p:CloudTaskParams,version:string,current:()=>boolean):Promise<void> {
    const conn = businessFormsConnection(), key = JSON.stringify([p.origin,p.owner,p.environment]);
    if (!conn || !current() || activeCloudWrites.has(key) || this.deleting) return;
    if (this.detail.deletionVersion(p.id)!==version) {
      this.getUIContext().getPromptAction().showToast({message:this.tr('任务状态已变化，请重新确认')}); return;
    }
    const read = cloudRead(conn), journal = cloudCommandJournal(this.host(),key);
    activeCloudWrites.add(key); this.deleting = true;
    try {
      const ok = await sendCloudCommand({kind:'delete',task:p.id,version,command:util.generateRandomUUID()},journal,
        (path,body) => read(path,p.environment,body),e => e instanceof CloudReadFailure ? e.status : 0, id => this.retired(p,id),
        analytics.begin('conversation_action',{operation:'delete',page:'cloud_conversation'}));
      if (!current()) return;
      if (ok) { this.stopStream(); this.onExit(); }
      else { this.getUIContext().getPromptAction().showToast({message:this.tr('上次操作已确认，请刷新后重试')}); await this.load(false); }
    } catch (e) {
      if (current()) {
        this.getUIContext().getPromptAction().showToast({message:this.tr(cloudOperationMessage(e as Error))});
        await this.load(false);
      }
    } finally { activeCloudWrites.delete(key); this.deleting = false; }
  }
  private async stopCurrentRun():Promise<void> {
    const p = this.task, run = this.detail.run, current = this.fileScope();
    const key = JSON.stringify([p.origin,p.owner,p.environment]), conn = businessFormsConnection();
    if (!current() || !conn || !run?.id || !run.version || !this.stopRunStatus ||
      this.stopRunStatus==='cancelling' || activeCloudWrites.has(key)) return;
    const read = cloudRead(conn);
    this.stopping = true;
    activeCloudWrites.add(key);
    try {
      const confirmed = await sendCloudCommand({kind:'cancel',task:p.id,run:run.id,version:run.version,command:util.generateRandomUUID()},
        cloudCommandJournal(this.host(),key),(path,body) => read(path,p.environment,body),e => e instanceof CloudReadFailure ? e.status : 0,
        id => this.retired(p,id),analytics.begin('conversation_action',{operation:'cancel_run',page:'cloud_conversation'}));
      if (current() && !confirmed) this.getUIContext().getPromptAction().showToast({message:this.tr('上次操作已确认，请刷新后重试')});
    } catch (e) {
      if (current()) this.getUIContext().getPromptAction().showToast({message:this.tr(cloudOperationMessage(e as Error))});
    } finally {
      try { if (current()) await this.load(false); }
      finally { activeCloudWrites.delete(key); this.stopping = false; }
    }
  }
  private async submitAnswer():Promise<void> {
    if (!this.activeWindow || !this.visible) return;
    const q = this.question, run = this.detail.run;
    if (this.sending || this.stopping || this.deleting || this.submitted || !q ||
      !pendingQuestion(q,run?.id,run?.status,Date.now())) { this.syncQuestion(); return; }
    const answer = cloudAnswer(q,this.answerText,this.choices);
    if (!answer) return;
    const p = this.task, conn = businessFormsConnection();
    if (!conn || conn.owner !== p.owner || conn.origin !== p.origin) return;
    const read = cloudRead(conn), currentKey = this.questionKey, current = this.fileScope();
    if (!current()) return;
    const key = JSON.stringify([p.origin,p.owner,p.environment]);
    if (activeCloudWrites.has(key)) return;
    activeCloudWrites.add(key);
    playTapFeedback('primary');
    this.sending = true;
    try {
      const journal = cloudCommandJournal(this.host(),key);
      const confirmed = await sendCloudCommand({task:p.id,question:q.questionId,version:q.version,answer,command:util.generateRandomUUID()},
        journal,(path,body) => read(path,p.environment,body),e => e instanceof CloudReadFailure ? e.status : 0, id => this.retired(p,id),
        analytics.begin('conversation_action',{operation:'answer',page:'cloud_conversation'}));
      if (current() && this.activeWindow && currentKey === this.questionKey) {
        if (confirmed) {
          this.submitted = currentKey;
          if (this.questionOpen) this.deferQuestion();
        }
        else this.getUIContext().getPromptAction().showToast({message:this.tr('上次操作已确认，请刷新后重试')});
        await this.load(false);
      }
    } catch (e) {
      if (current() && this.activeWindow && this.questionKey === currentKey) {
        // Keep the answer and subscription intact. Inline errors at the end
        // of a long list of options can be outside the visible viewport.
        this.getUIContext().getPromptAction().showToast({message:this.tr(cloudOperationMessage(e as Error))});
      }
    } finally { activeCloudWrites.delete(key); this.sending = false; }
  }
  private showQuestion():boolean {
    return this.activeWindow && this.hostVisible && this.questionOpen && !!this.question && !this.submitted && !this.menuOpen && !this.deleteConfirmOpen &&
      !this.sharing && !this.filesOpen && !this.modelOpen && !this.linkedOpen;
  }
  private deferQuestion():void {
    if (this.questionOpen && !this.submitted) analytics.record('conversation_action',{operation:'defer_question',page:'cloud_conversation'});
    this.getUIContext().getFocusController().clearFocus();
    this.questionOpen = false;
  }
  private reopenQuestion(row:CloudQuestion):void {
    this.syncQuestion();
    if (!this.submitted && this.questionKey===questionDraftKey(this.taskId,row)) {
      playTapFeedback('primary');
      if (!this.questionOpen) analytics.record('conversation_action',{operation:'reopen_question',page:'cloud_conversation'});
      this.questionOpen = true;
    }
  }
  private questionBusy():boolean { return this.sending || this.stopping || this.deleting || !!this.submitted; }
  private canAnswer():boolean {
    return !this.questionBusy() && !!this.question && !!cloudAnswer(this.question,this.answerText,this.choices);
  }
  private largeQuestionText():boolean { return (this.host()?.config?.fontSizeScale ?? 1)>=1.5; }
  private promptLayout():CloudPromptLayout {
    return cloudPromptLayout(this.pageHeight,this.questionComposerHeight,this.keyboardVisible,this.largeQuestionText());
  }
  @Builder
  questionActions() {
    Button({type:ButtonType.Capsule,stateEffect:false}) {
      Text(this.tr('稍后')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
    }.id('cloud-question-later').width(this.largeQuestionText() ? '100%' : undefined).constraintSize({minWidth:66,minHeight:44})
      .padding({left:18,right:18,top:8,bottom:8}).backgroundColor(Color.Transparent)
      .border({width:1,color:$r('app.color.session_modal_border')}).onClick(() => { playTapFeedback(); this.deferQuestion(); })
    Button({type:ButtonType.Capsule,stateEffect:false}) {
      Text(this.tr(this.sending ? '正在提交回答' : '提交')).fontSize(15.5).lineHeight('22fp').fontWeight(600).textAlign(TextAlign.Center)
        .fontColor(this.canAnswer() ? $r('app.color.primary_action_text') : $r('app.color.secondary'))
    }.id('cloud-question-submit').width(this.largeQuestionText() ? '100%' : undefined).constraintSize({minWidth:66,minHeight:44})
      .padding({left:18,right:18,top:8,bottom:8}).enabled(this.canAnswer()).opacity(this.canAnswer() ? 1 : 0.45)
      .backgroundColor(this.canAnswer() ? $r('app.color.primary_action_surface') : this.dark ? '#2A2E3B' : '#E5E7EE')
      .onClick(() => this.submitAnswer())
  }
  @Builder
  questionSheet() {
    Column({space:8}) {
      Row({space:8}) {
        Image($r('app.media.conversation_question_bubble')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
        Text(this.tr('任务提问')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary')).layoutWeight(1)
        SheetIconButton({controlId:'cloud-question-close',label:this.tr('稍后'),action:() => { playTapFeedback(); this.deferQuestion(); }})
      }.width('100%')
      Scroll(this.questionScroller) {
        Column({space:12}) {
          QuestionMarkdown({source:this.question?.prompt || this.tr('待回答'),textSize:15.5,lineHeight:'22fp',weight:400})
          Column() {
          ForEach(this.question?.options || [],(option:CloudChoice,index:number) => {
            if (index>0) { Divider() }
            Row({space:14}) {
              ConversationChoiceMark({multiple:this.question?.inputPolicy?.multiple!==false,checked:this.choices.includes(option.id)})
              Column({space:3}) {
                QuestionMarkdown({source:option.label || option.id,textSize:16,lineHeight:'24fp',weight:400})
                if (option.description?.trim()) { QuestionMarkdown({source:option.description,textSize:12.5,lineHeight:'17fp',weight:400,color:$r('app.color.secondary')}) }
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            }.id('cloud-question-choice-'+index).width('100%').constraintSize({minHeight:44}).padding({top:11,bottom:11})
              .alignItems(option.description?.trim() ? VerticalAlign.Top : VerticalAlign.Center)
              .accessibilityGroup(true).accessibilityRole(this.question?.inputPolicy?.multiple!==false ? AccessibilityRoleType.CHECKBOX : AccessibilityRoleType.RADIO)
              .accessibilityChecked(this.choices.includes(option.id)).accessibilityText([option.label || option.id,option.description || '',this.tr(this.choices.includes(option.id) ? '已选中' : '未选中')].filter(Boolean).join('，'))
              .enabled(!this.questionBusy()).opacity(this.questionBusy() ? 0.6 : 1).onClick(() => {
              playTapFeedback();
              this.choices = toggleAnswerOption(this.choices,option.id,this.question?.inputPolicy?.multiple!==false);
            })
          },(o:CloudChoice) => JSON.stringify(o))
          }.width('100%')
          if (this.question?.inputPolicy?.allowText !== false) {
            TextArea({text:this.answerText,placeholder:this.tr('回复...')}).id('cloud-question-answer')
              .width('100%').constraintSize({minHeight:56}).padding({left:16,right:16,top:16,bottom:16})
              .fontSize(16).fontColor($r('app.color.ink')).placeholderColor($r('app.color.secondary')).caretColor($r('app.color.ink'))
              .backgroundColor(Color.Transparent).border({radius:10,width:this.answerFocused ? 2 : 1,
                color:this.answerFocused ? $r('app.color.ink') : $r('app.color.secondary')})
              .enabled(!this.questionBusy()).onChange(v => { this.answerText = v; })
              .onFocus(() => { this.answerFocused = true; this.questionScroller.scrollEdge(Edge.Bottom); })
              .onBlur(() => { this.answerFocused = false; })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.id('cloud-question-body').constraintSize({maxHeight:this.promptLayout().body}).width('100%')
        .onAppear(() => { this.questionMounted = true; })
        .onDisAppear(() => { this.questionMounted = false; this.answerFocused = false; })
        .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
        .onAreaChange((before,after) => {
          if (this.answerFocused && Number(after.height)<Number(before.height)) this.questionScroller.scrollEdge(Edge.Bottom);
        })
      if (this.largeQuestionText()) { Column({space:8}) { this.questionActions() }.width('100%') }
      else { Row({space:8}) { this.questionActions() }.width('100%').justifyContent(FlexAlign.End) }
    }.width('100%').constraintSize({maxWidth:560}).padding({left:16,right:16,top:6,bottom:16}).alignItems(HorizontalAlign.Start)
      .backgroundColor($r('app.color.session_modal_surface')).border({width:0.75,color:$r('app.color.session_modal_border'),radius:24})
      .shadow({radius:8,offsetY:3,color:this.dark ? '#50000000' : '#20000000'})

  }
  private recordUsage(id:string,raw?:CloudUsage):CloudUsage|undefined {
    const usage = mergeUsage(this.usages.get(id),raw);
    if (usage) this.usages.set(id,usage);
    return usage;
  }
  private syncCurrentUsage():void {
    const run = this.detail.run, access = this.access;
    if (!access?.turnCredits) this.usages.clear();
    const key = access?.turnCredits && run?.id && ['succeeded','failed','cancelled'].includes(run.status || '') ?
      JSON.stringify([this.taskId,run.id,run.status]) : '';
    if (key===this.usageKey) return;
    this.usageKey = key;
    const gen = ++this.usageGeneration;
    if (!key || !run?.id || !access || this.recordUsage(run.id,run.turnUsage)?.status==='settled') return;
    const p = this.task, conn = businessFormsConnection();
    if (!conn || conn.owner!==p.owner || conn.origin!==p.origin) return;
    const read = cloudRead(conn), id = run.id;
    refreshCurrentUsage(p.id,id,path => read(path,access.environment),() => this.visible && this.usageGeneration===gen,
      raw => { const usage = this.recordUsage(id,raw); this.updateRows(); return usage; },
      ms => new Promise<void>(resolve => { setTimeout(resolve,ms); }),e => e instanceof CloudReadFailure ? e.status : 0);
  }
  private async fetchPastRuns(read:CloudRead,access:CloudAccess,id:string,epoch:number):Promise<void> {
    const wanted = new Set<string>();
    for (const row of this.detail.timeline()) {
      const owner = row.message?.runId || row.tool?.runId || row.question?.runId;
      if (owner && owner!==this.detail.run?.id && (!this.pastRuns.has(owner) || access.turnCredits &&
        !['settled','unavailable'].includes(this.usages.get(owner)?.status || ''))) wanted.add(owner);
    }
    try {
      const fetched = await readPastRuns(read,access,id,wanted);
      if (epoch!==this.epoch || !fetched.length) return;
      fetched.forEach(run => { this.pastRuns.set(run.id!,run); if (access.turnCredits) this.recordUsage(run.id!,run.turnUsage); });
      this.display();
    } catch (_) { /* History remains readable when its run metadata is unavailable. */ }
  }
  private spaceTimeline(rows:ActivityRow[]):ActivityRow[] {
    const groups:CloudSpacingRow[] = [], starts:number[] = [];
    let lastKey = '';
    rows.forEach((row,index) => {
      row.rowTop = 0;
      row.rowBottom = 0;
      const key = row.sectionKey || row.key;
      if (index>0 && key===lastKey) return;
      lastKey = key;
      const section = row.sectionKind || (row.question ? 'questions' : row.artifact ? 'artifacts' : 'messages');
      groups.push({section,role:row.message?.role,endsWithTool:row.endsWithTool,questionStatus:row.question?.status,
        runId:row.owner || row.message?.runId || row.tool?.runId || row.question?.runId || row.artifact?.runId});
      starts.push(index);
    });
    starts.forEach((start,index) => {
      const spacing = cloudRowSpacing(groups,index,this.stopRunStatus ? this.detail.run?.id : undefined);
      rows[start].rowTop = spacing.top;
      rows[(starts[index+1] ?? rows.length)-1].rowBottom = spacing.bottom;
    });
    return rows;
  }
  private updateRows():void {
    this.followVersion = this.detail.followVersion(this.taskId);
    this.deleteVersion = this.detail.deletionVersion(this.taskId);
    const status = this.detail.run?.status || '';
    this.stopRunStatus = ['failed','succeeded','cancelled'].includes(status) ? '' : status;
    this.sheetFiles = this.detail.artifacts; this.moreFiles = !!this.detail.artifactCursor;
    this.syncFileNames();
    const run = this.detail.run;
    const authoritative = this.detail.timeline();
    const timeline = withCloudPendingInput(authoritative,this.pendingInput);
    if (timeline===authoritative && this.pendingInput?.messageId) {
      if (this.task.initialInput?.requestId === this.pendingInput.requestId) this.onInitialInputConfirmed?.(this.pendingInput.requestId);
      this.pendingInput = undefined;
      this.syncCameraDrafts();
    }
    const entries = cloudActivityRows(timeline,run?.id,run?.status,this.expandedGroups,
      tool => callTitle({active:false,input:{type:'tool_input',toolName:tool.name,text:tool.inputSummary}},this.language));
    const hosts = usageHosts(this.expandedGroups.length ? cloudActivityRows(timeline,run?.id,run?.status,[],() => '') : entries,run?.id);
    const amounts = new Map<string,string>();
    if (this.access?.turnCredits) this.usages.forEach((usage,id) => {
      const owner = run?.id===id ? run : this.pastRuns.get(id);
      const label = usageLabel(usage);
      if (label && owner && ['succeeded','failed','cancelled'].includes(owner.status || '')) amounts.set(id,label);
    });
    const last = new Map<string,number>();
    entries.forEach((r,i) => {
      const id = r.owner || r.message?.runId || r.tool?.runId || r.question?.runId || r.artifact?.runId;
      if (id && id!==run?.id) last.set(id,i);
    });
    const rows = this.spaceTimeline(entries);
    amounts.forEach((amount,id) => {
      const index = rows.findIndex(row => row.key === hosts.get(id));
      if (index>=0) {
        rows[index].credits = amount;
        rows[index].details = this.usages.get(id)?.details;
      }
    });
    for (let i=0;i<rows.length;i++) {
      const row = rows[i], m = row.message;
      if (row.processMessage || m?.role!=='assistant' || m.contentRef) continue;
      const owner = !m.runId || m.runId===run?.id ? run : this.pastRuns.get(m.runId);
      if (!cloudCopyText(m,!!m.contentRef,owner?.status)) continue;
      const label = cloudReplyModel(owner,m.modelLabel);
      row.modelLabel = label; row.replyFooter = true;
      row.shareable = !!owner && ['succeeded','failed','cancelled'].includes(owner.status || '');
    }
    for (const pair of Array.from(last.entries()).sort((a,b) => b[1]-a[1])) {
      const id = pair[0], index = pair[1];
      const older = this.pastRuns.get(id);
      const notice = older ? runNotice(this.taskId,older,[],[],true) : undefined;
      const credits = hosts.has(id) ? undefined : amounts.get(id);
      if (notice || credits) rows.splice(index+1,0,{key:'past-run/'+id,noticeRun:notice,historical:true,credits});
    }
    const current = run ? runNotice(this.taskId,run,this.detail.messages,this.detail.tools,false) : undefined;
    const fallback = run?.id && !hosts.has(run.id) ? amounts.get(run.id) : undefined;
    const tail = rows[rows.length-1];
    const tailRun = tail?.owner || tail?.message?.runId || tail?.artifact?.runId || tail?.tool?.runId;
    const inline = !!current && !!this.stopRunStatus && !!tail && (!tailRun || tailRun===run?.id) &&
      (tail.sectionKind==='activity' || (!tail.sectionKind && (!!tail.artifact || tail.message?.role==='assistant')));
    if (inline) tail.inlineNotice = current;
    if ((current && !inline) || fallback) rows.push({key:'current-run/'+(run?.id || ''),noticeRun:inline ? undefined : current,credits:fallback});
    const hint = this.detail.continuationHint();
    if (hint) rows.push({key:'continuation-hint',continuationHint:hint,rowTop:0,rowBottom:0});
    const files = this.detail.unassignedArtifacts();
    if (files.length) rows.push({key:'unassignedFiles',files});
    const imageRuns = new Set(this.detail.tools.filter(t => /^[a-zA-Z0-9_-]{1,64}$/.test(t.runId || '') && (t.mediaOperationId || t.name==='cloud_generate_image')).map(t => t.runId!));
    for (const id of imageRuns) {
      const index = rows.map(r => r.owner || r.message?.runId || r.tool?.runId || r.question?.runId || r.artifact?.runId).lastIndexOf(id);
      rows.splice(id===run?.id || index<0 ? rows.length : index+1,0,{key:'image/'+id,imageRun:id,rowTop:0,rowBottom:0});
    }
    this.rows = rows;
  }
  private toggleGroup(key:string):void {
    playTapFeedback();
    this.expandedGroups = this.expandedGroups.includes(key) ? this.expandedGroups.filter(k => k!==key) : this.expandedGroups.concat(key);
    this.updateRows();
  }
  @Builder
  activityStep(row:ActivityRow) {
    if (row.tool) { this.toolRow(row.tool!) }
    else if (row.notice) {
      Row({space:6}) {
        Image($r('app.media.activity_thinking')).width('14fp').height('14fp').colorFilter(iconTint($r('app.color.process_text')))
        Text(row.thought).fontSize(14).lineHeight('20fp').fontColor($r('app.color.process_text')).layoutWeight(1)
      }.width('100%').constraintSize({minHeight:this.stepHeight})
    } else if (row.thought) {
      ThinkingCard({body:thinkingBody(row.thought),minRowHeight:this.stepHeight,active:!!row.active,initiallyExpanded:this.openThoughts.has(row.key),onToggle:() => {
        if (this.openThoughts.has(row.key)) this.openThoughts.delete(row.key); else this.openThoughts.add(row.key);
      }})
    }
  }
  private toolRunStatus(tool:CloudTool):string {
    return this.detail.run?.id === tool.runId ? this.detail.run?.status || '' : this.pastRuns.get(tool.runId || '')?.status || '';
  }
  private toolDetails(tool:CloudTool):string {
    const details = cloudToolDetails(tool);
    if (details.trim()) return details;
    const status = cloudToolStatus(tool,this.toolRunStatus(tool));
    return status ? this.tr(status) : '';
  }
  private hasDetails(t:CloudTool):boolean {
    return !!(cloudToolRef(t,'input') || cloudToolRef(t,'output') || this.toolDetails(t));
  }
  private toggleTool(tool:CloudTool):void {
    if (!this.hasDetails(tool)) return;
    playTapFeedback();
    this.expandedTools = this.expandedTools.includes(tool.toolCallId) ?
      this.expandedTools.filter(id => id !== tool.toolCallId) : this.expandedTools.concat(tool.toolCallId);
  }
  private async readMessage(message:CloudMessage):Promise<void> {
    const p = this.task, conn = businessFormsConnection(), epoch = this.epoch;
    if (!conn || conn.owner !== p.owner || conn.origin !== p.origin) throw new Error('任务已切换');
    try {
      if (await this.detail.fullMessage(cloudRead(conn),p.environment,p.id,message,() => this.epoch === epoch && this.visible)) this.display();
    } catch (e) {
      if (e instanceof CloudReadFailure && e.status === 410 && this.visible && this.epoch === epoch) await this.load(false);
      throw new Error("消息正文加载失败");
    }
  }
  private async readTool(t:CloudTool,part:string):Promise<string> {
    const p = this.task;
    const conn = businessFormsConnection(), ref = cloudToolRef(t,part);
    if (!ref || !conn || conn.owner !== p.owner || conn.origin !== p.origin) throw new Error('任务已切换');
    return cloudRead(conn)(cloudToolPath(p.id,t,part,ref),p.environment,undefined,ref);
  }
  private currentShareRows():ShareRow[] {
    return cloudShareRows(this.detail.timeline(),this.originals,this.detail.run,this.pastRuns);
  }
  // Reopening the drawer's current task restores visibility before capabilities.
  // Keep the previous image status while that environment is being validated.
  private imagePanelReady():boolean {
    return this.hostVisible && this.activeWindow && this.access?.environment === this.task.environment;
  }
  private async imageRequest(path:string,body?:string):Promise<string | undefined> {
    const conn = businessFormsConnection(), current = this.fileScope(!body);
    if (!conn || !this.imagePanelReady() || !current()) return undefined;
    try {
      const result = await cloudRead(conn)(path,this.task.environment,body);
      return this.imagePanelReady() && current() ? result : undefined;
    } catch (error) {
      if (!this.imagePanelReady() || !current()) return undefined;
      throw error as Error;
    }
  }
  private fileScope(allowRenewal:boolean = false):()=>boolean {
    const p = this.task, conn = businessFormsConnection();
    if (!conn || conn.owner!==p.owner || conn.origin!==p.origin) return () => false;
    const auth = Object.keys(conn.headers).find(k => k.toLowerCase()==='authorization') || '';
    const token = conn.headers[auth];
    return ():boolean => {
      const current = businessFormsConnection();
      return this.visible && this.taskId===p.id && this.access?.environment===p.environment &&
        !!current && sameBusinessLogin(conn,current) && (allowRenewal || current.headers[auth]===token);
    };
  }
  private async readOriginals(m:CloudMessage,current:()=>boolean):Promise<void> {
    if (matchingOriginals(m,this.originals.get(m.messageId))) return;
    const p = this.task, conn = businessFormsConnection();
    if (!conn || !current()) throw new Error('任务已切换');
    const path = 'tasks/'+cloudId(p.id)+'/messages/'+cloudId(m.messageId)+'/attachments';
    const page = JSON.parse(await cloudRead(conn)(path,p.environment)) as AttachmentList;
    const latest = this.detail.messages.find(row => row.messageId===m.messageId);
    if (!current() || !latest || JSON.stringify(latest.assets)!==JSON.stringify(m.assets)) return;
    const files = Array.isArray(page.items) ? matchingOriginals(m,page.items) : undefined;
    if (!files) throw new Error('原始附件读取失败');
    this.originals.set(m.messageId,files);
  }
  private attachmentKey(m:CloudMessage):string { return JSON.stringify([this.taskId,m.messageId,m.assets]); }
  private async revealOriginals(m:CloudMessage):Promise<void> {
    const key = this.attachmentKey(m), current = this.fileScope(true);
    if (this.attachmentLoading.includes(key)) return;
    this.attachmentLoading = this.attachmentLoading.concat(key);
    try {
      await this.readOriginals(m,current);
      if (current() && this.attachmentFailures.has(key)) {
        const failures = new Map(this.attachmentFailures);
        failures.delete(key);
        this.attachmentFailures = failures;
      }
    } catch (error) {
      if (current()) {
        const failures = new Map(this.attachmentFailures);
        failures.set(key,cloudOperationMessage(error as Error));
        this.attachmentFailures = failures;
      }
    }
    finally { this.attachmentLoading = this.attachmentLoading.filter(k => k!==key); }
  }
  private conversationFile(f:CloudShareFile,forList:boolean = false):Artifact {
    return cloudArtifact(f,forList);
  }
  private syncFileNames():void {
    if (this.namedArtifacts===this.detail.artifacts) return;
    this.namedArtifacts = this.detail.artifacts;
    const names:string[] = [], seen = new Set<string>();
    for (const file of this.detail.artifacts) {
      const key = JSON.stringify([file.artifactId,file.version]);
      if (!seen.has(key)) names.push(...cloudLinkNames(file));
      seen.add(key);
    }
    this.taskFileNames = names;
  }
  private async openLinkedFile(row:ActivityRow,raw:string):Promise<void> {
    if (this.linkPending || this.linkedOpen) return;
    const file = cloudLinkedFile(raw,row.files || [],this.detail.artifacts);
    const prompt = this.getUIContext().getPromptAction();
    if (!file) { prompt.showToast({message:this.tr('该文件仅可在电脑端查看')}); return; }
    const scope = this.fileScope(true), generation = ++this.linkGeneration;
    const current = ():boolean => scope() && this.linkGeneration===generation;
    if (!current()) return;
    this.linkPending = true;
    const transfer = analytics.begin('file_action',{operation:'preview',page:'cloud_conversation',entry:'markdown_link',resource_source:'artifact'});
    try {
      const selected = this.conversationFile(file);
      const path = await this.loadCloudFile(selected,'','',current,() => {});
      transfer.finish('ready');
      if (current()) {
        const presentation = analytics.begin('file_action',{operation:'present_preview',resource_source:'artifact'});
        this.linkedPath = path;
        this.linkedFile = selected;
        this.linkedOpen = true;
        presentation.finish('presented');
      }
    } catch (error) {
      if (current()) prompt.showToast({message:this.tr(downloadFailureMessage(error as Error,'文件下载失败，请重试'))});
    } finally {
      transfer.finish(generation===this.linkGeneration ? 'failed' : 'cancelled');
      if (generation===this.linkGeneration) this.linkPending = false;
    }
  }
  @Builder
  linkedViewer() {
    Stack() {
      ArtifactPreview({file:this.linkedFile,path:this.linkedPath,close:() => { this.linkedOpen = false; }})
    }.width('100%').height('100%')
  }
  @Builder
  fileSheet() {
    Column() {
      Row() {
        Text(this.tr('产物')).layoutWeight(1).fontSize(22).lineHeight('29fp').fontWeight(600)
        SheetIconButton({controlId:'cloud-files-close',label:this.tr('关闭'),action:() => { this.filesOpen = false; }})
      }.width('100%').constraintSize({minHeight:64}).padding({left:20,right:12})
      List({space:12}) {
        ForEach(this.sheetFiles,(f:CloudShareFile) => {
          ListItem() { ArtifactCard({cloud:true,file:this.conversationFile(f,true),listRow:true,artifactList:true,
            otherTransfer:!!this.sheetTransfer && this.sheetTransfer !== JSON.stringify([f.artifactId,f.version]),
            transferChanged:(active:boolean) => {
              const key = JSON.stringify([f.artifactId,f.version]);
              if (active) this.sheetTransfer = key; else if (this.sheetTransfer === key) this.sheetTransfer = '';
            },
            loader:(block,progress) => this.loadCloudFile(block,'','',this.fileScope(true),progress)}) }
        },(f:CloudShareFile) => JSON.stringify(f))
        if (!this.sheetFiles.length && this.busy) {
          ListItem() { Column({space:8}) {
            ActivityIndicator()
            Text(this.tr('正在加载…')).fontSize(14).fontColor($r('app.color.secondary'))
          }.width('100%').padding({top:40}) }
        } else if (!this.sheetFiles.length && !this.moreFiles && !this.filePageError) {
          ListItem() { Text(this.tr('暂无产物')).width('100%').height('100%').textAlign(TextAlign.Center).fontColor($r('app.color.secondary')) }
        }
        if (this.moreFiles || this.filePageError) {
          ListItem() { Row() {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              if (this.filePageLoading) { ActivityIndicator() }
              else { Text(this.tr('加载更多')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.history_active')) }
            }.id('cloud-artifact-more').backgroundColor(Color.Transparent).constraintSize({minHeight:44})
              .accessibilityText(this.tr(this.filePageLoading ? '正在加载…' : '加载更多')).enabled(!this.busy)
              .onClick(() => this.fileRetryRefresh ? this.load(false) : this.load(true,true))
          }.width('100%').justifyContent(FlexAlign.Center).padding({top:10,bottom:10}) }
        }
        if (this.filePageError) {
          ListItem() { Text(this.tr(this.filePageError)).fontColor($r('app.color.login_error')).padding({top:8,bottom:8}) }
        }
      }.width('100%').layoutWeight(1).padding({left:16,right:16})
    }.height('100%').width('100%')
  }
  @Builder
  generatedFiles(row:ActivityRow) {
    if (row.files?.length) {
      ArtifactGroup({cloud:true,files:row.files.map((file:CloudShareFile) => this.conversationFile(file)),reply:row.message ? visibleText(row.message) : '',
        beginPresentation:() => this.beginFilePresentation(),
        loader:(block,progress) => this.loadCloudFile(block,'','',this.fileScope(true),progress)})
    }
  }
  @Builder
  inlineRetry(message:string,controlId:string,enabled:boolean,action:()=>void) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Row({space:8}) {
        Image($r('app.media.device_refresh')).width(15).height(15)
          .colorFilter(iconTint($r('app.color.history_neutral'))).accessibilityLevel('no')
        Text(message).fontSize(12.5).lineHeight('17fp').flexShrink(1).fontColor($r('app.color.history_neutral'))
      }.padding({left:12,right:12,top:9,bottom:9}).borderRadius(100)
        .backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.session_modal_border'),radius:100})
    }.id(controlId).height('auto').constraintSize({maxWidth:'100%',minHeight:44}).padding(0)
      .backgroundColor(Color.Transparent).enabled(enabled).accessibilityText(this.tr('重试')+' '+message)
      .onClick(() => action())
  }
  @Builder
  originalFile(m:CloudMessage,f:CloudShareFile) {
    ArtifactCard({cloud:true,inputAttachment:true,file:this.conversationFile(f),showShare:false,
      thumbnailsEnabled:this.hostVisible && this.activeWindow,beginPresentation:() => this.beginFilePresentation(),
      loader:(block,progress) => this.loadCloudFile(block,m.messageId,f.assetId || '',this.fileScope(true),progress)})
  }
  @Builder
  originalAttachments(m:CloudMessage) {
    if (this.access?.inputAttachmentHistory && m.assets?.length) {
      if (matchingOriginals(m,this.originals.get(m.messageId))) {
        ForEach(userAttachmentGroups(matchingOriginals(m,this.originals.get(m.messageId)) || [],
          (f:CloudShareFile) => m.role === 'user' && inlineImage(this.conversationFile(f))), (group:CloudShareFile[]) => {
          if (group.length > 1) {
            GridRow({columns:inputImageColumns(group.length),gutter:6}) {
              ForEach(group, (f:CloudShareFile) => {
                GridCol() { this.originalFile(m,f) }
              })
            }.width('100%').constraintSize({maxWidth:260})
          } else {
            this.originalFile(m,group[0])
          }
        })
      } else if (this.attachmentFailures.has(this.attachmentKey(m))) {
        this.inlineRetry(this.tr(this.attachmentFailures.get(this.attachmentKey(m)) || '原始附件读取失败'),
          'cloud-attachments-retry-'+m.messageId,!this.attachmentLoading.includes(this.attachmentKey(m)),() => this.revealOriginals(m))
      } else if (this.hostVisible && this.activeWindow) {
        ActivityIndicator().accessibilityText(this.tr('正在加载…')).onAppear(() => this.revealOriginals(m))
      }
    }
  }
  private beginFilePresentation():()=>boolean {
    const generation = ++this.linkGeneration;
    this.linkPending = false;
    return () => this.linkGeneration === generation;
  }
  private async showShare(message:string):Promise<void> {
    if (this.openingShare || this.sharing) return;
    const p = this.task, conn = businessFormsConnection(), epoch = this.epoch;
    if (!conn || conn.owner!==p.owner || conn.origin!==p.origin) return;
    const current = this.beginFilePresentation();
    this.shareScope = this.fileScope(true);
    this.openingShare = true;
    try {
      for (const m of this.detail.messages) {
        if (this.access?.inputAttachmentHistory && m.assets?.length) await this.readOriginals(m,this.shareScope);
      }
      if (!current() || !this.shareScope() || this.epoch!==epoch ||
          this.filesOpen || this.modelOpen || this.menuOpen || this.deleteConfirmOpen) return;
      const rows = this.currentShareRows(), selected = selectedFor(rows,message);
      if (!selected.length) throw new Error('当前消息暂不可分享');
      this.shareCandidates = rows; this.shareSelection = selected; this.sharing = true;
    } catch (e) {
      if (current() && this.shareScope() && this.epoch===epoch) this.getUIContext().getPromptAction().showToast({message:(e as Error).message});
    } finally { this.openingShare = false; }
  }
  private validateShare(rows:ShareRow[]):boolean {
    if (!this.shareScope()) return false;
    const current = this.currentShareRows();
    return rows.every(row => current.some(r => r.id===row.id && r.eligible && JSON.stringify(r)===JSON.stringify(row)));
  }
  private async loadCloudFile(block:Artifact,mid:string,inputId:string,current:()=>boolean,progress:(n:number)=>void):Promise<string> {
    const p = this.task, conn = businessFormsConnection();
    if (!conn || !current()) throw new Error('任务已切换');
    let candidates = this.detail.artifacts;
    if (mid) {
      const message = this.detail.messages.find(m => m.messageId===mid);
      candidates = message ? matchingOriginals(message,this.originals.get(mid)) || [] : [];
    }
    const file = candidates.find(f => (mid ? f.assetId===inputId : f.artifactId===block.artifactId) &&
      f.version===block.artifactVersion && f.sha256===block.sha256);
    if (!file) throw new Error('文件版本已更新');
    const id = cloudId((mid ? file.assetId : file.artifactId) || ''), version = cloudId(file.version);
    const path = '/api/cloud/v1/tasks/'+cloudId(p.id)+(mid ? '/messages/'+cloudId(mid)+'/attachments/' : '/artifacts/')+id+'/versions/'+version+'/content';
    const meta:OriginalVersion = {environment:JSON.stringify([p.origin,p.environment]),owner:p.owner,session:p.id,id,version,
      inputMessage:mid || undefined,name:block.name || file.fileName || 'image',cloudContent:true,size:cloudFileSize(file.sizeBytes),sha256:file.sha256,mime:'application/octet-stream'};
    this.fileTransfers++;
    try {
      const result = await downloadOriginal(this.host(),{
        file:meta,read:(start,end,received) => withCloudReadAuthorization(conn,sent => {
          const headers:Record<string,string> = {'X-Cloud-Environment-Id':p.environment};
          Object.keys(sent.headers).forEach(k => { headers[k] = sent.headers[k]; });
          const source = httpFileSource(meta,p.origin+path,headers);
          return readCloudChunk(() => source.read(start,end,received),current);
        })
      },progress);
      if (!current()) throw new Error('任务已切换');
      return result;
    } finally { this.fileTransfers--; }
  }
  @Builder
  shareScreen() {
    Stack() {
      ConversationShare({backRequest:this.shareBackRequest,rows:this.shareCandidates,initial:this.shareSelection,session:this.taskId,title:this.title,
        validateRows:rows => this.validateShare(rows),loader:(file,progress) => this.loadCloudFile(file,'','',this.shareScope,progress),
        loadInput:(mid,block) => this.loadCloudFile(block,mid,block.assetId || '',this.shareScope,() => {}),close:() => { this.sharing = false; }})
    }.width('100%').height('100%')
  }
  private async copyMessage(message:CloudMessage):Promise<void> {
    const live = this.detail.messages.find(m => m.messageId===message.messageId);
    if (!live || live.role!==message.role || live.revision!==message.revision) return;
    const owner = !live.runId || live.runId===this.detail.run?.id ? this.detail.run : this.pastRuns.get(live.runId);
    const value = cloudCopyText(live,!!live.contentRef,owner?.status);
    if (!value || value!==cloudCopyText(message,!!message.contentRef,owner?.status)) return;
    const gen = ++this.copyGeneration;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,value));
      if (this.copyGeneration!==gen) return;
      analytics.record('conversation_action',{operation:live.role==='user' ? 'copy_user_message' : 'copy_reply',page:'cloud_conversation'});
      playCopyFeedback();
      clearTimeout(this.copyTimer); this.copiedId = live.messageId;
      this.copyTimer = setTimeout(() => { this.copiedId = ''; },1500);
    } catch (_) {
      if (this.copyGeneration===gen) this.getUIContext().getPromptAction().showToast({message:this.tr('复制失败')});
    }
  }
  @Builder
  userBubble(message:CloudMessage) {
    Column({space:6}) {
      if (visibleText(message).trim()) {
        Text(visibleText(message).trim()).fontSize(16).lineHeight('24fp').fontColor($r('app.color.conversation_text'))
      }
      ForEach(message.attachments || [],(file:HomeAttachment) => {
        MessageAttachmentLabel({file:{type:'attachment',name:file.label,mimeType:file.image ? 'image/*' : undefined}})
      },(file:HomeAttachment) => file.id)
      this.originalAttachments(message)
    }.alignItems(HorizontalAlign.Start).padding({left:15,right:15,top:10,bottom:10})
      .borderRadius(20).backgroundColor($r('app.color.chat_bubble'))
  }
  @Builder
  userMessage(message:CloudMessage) {
    if (cloudCopyText(message,!!message.contentRef)) {
      Column() { this.userBubble(message) }.id('user-bubble-' + message.messageId)
        .bindContextMenu(messageCopyMenu(this.language,() => this.copyMessage(message)),ResponseType.LongPress,{placement:Placement.BottomLeft})
    } else {
      this.userBubble(message)
    }
  }
  @Builder
  replyActions(row:ActivityRow) {
    Row() {
      if (replyTime(row.message?.createdAt)) {
        Text(replyTime(row.message?.createdAt)).fontSize(12.5).lineHeight('17fp').fontFeature('"tnum" 1')
          .fontColor($r('app.color.secondary')).maxLines(1).flexShrink(1)
          .textOverflow({overflow:TextOverflow.Ellipsis}).margin({right:9})
      }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Image(this.copiedId===row.message?.messageId ? $r('app.media.device_check') : $r('app.media.preview_copy'))
          .width(14).height(14).colorFilter(iconTint(this.copiedId===row.message?.messageId ? $r('app.color.cloud_accent') : $r('app.color.secondary')))
      }.width(32).height(48).padding(0).backgroundColor(Color.Transparent)
        .accessibilityText(this.tr(this.copiedId===row.message?.messageId ? '已复制' : '复制回复')).onClick(() => this.copyMessage(row.message!))
      if (row.shareable) {
        Button({type:ButtonType.Normal,stateEffect:false}) { Image($r('app.media.message_share_forward')).width(14).height(14).matchTextDirection(true).colorFilter(iconTint($r('app.color.secondary'))) }
          .width(32).height(48).padding(0).backgroundColor(Color.Transparent).accessibilityText(this.tr('分享'))
          .onClick(() => { playTapFeedback(); this.showShare(row.message!.messageId); })
      }
      if (row.credits || row.modelLabel) { CloudReplyDetails({model:row.modelLabel || '',credits:row.credits || '',details:row.details}) }
    }.width('100%').padding({top:2})
  }
  @Builder
  creditsLabel(value:string) {
    Row({space:4}) {
      Image($r('app.media.cloud_credits_consumed')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
      Text(this.tr(value)).fontSize(12).maxLines(1).fontColor($r('app.color.secondary'))
    }.accessibilityGroup(true).accessibilityText(this.tr('积分')+' '+this.tr(value))
  }
  @Builder
  answeredQuestion(q:CloudQuestion,key:string,summary:string) {
    Column({space:8}) {
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:6}) {
          Image($r('app.media.device_check')).width('14fp').height('14fp').colorFilter(iconTint($r('app.color.process_text')))
          Text(this.tr('已回答')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.process_text')).maxLines(1)
          Circle().width(2.5).height(2.5).fill($r('app.color.process_text')).opacity(0.5)
          Text(summary).minFontSize(12).maxFontSize(14).lineHeight('20fp')
            .fontColor($r('app.color.process_text')).opacity(0.75)
            .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
          Image($r('app.media.reply_chevron_right')).width('12fp').height('12fp')
            .colorFilter(iconTint($r('app.color.process_text'))).rotate({angle:this.expandedAnswers.includes(key) ? 90 : 0})
        }.width('100%').constraintSize({minHeight:44})
      }.width('100%').constraintSize({minHeight:44}).padding(0).backgroundColor(Color.Transparent)
        .accessibilityText([this.tr('已回答'),summary,this.tr(this.expandedAnswers.includes(key) ? '已展开' : '已收起')].join(', '))
        .onClick(() => {
          playTapFeedback();
          this.expandedAnswers = this.expandedAnswers.includes(key) ?
            this.expandedAnswers.filter(value => value!==key) : this.expandedAnswers.concat(key);
        })
      if (this.expandedAnswers.includes(key)) {
        Column() {
          Scroll() {
            QuestionMarkdown({source:q.prompt || this.tr('任务提问'),textSize:15.5,lineHeight:'22fp',weight:400})
          }.width('100%').constraintSize({maxHeight:300}).align(Alignment.TopStart).scrollBar(BarState.Off)
            .nestedScroll({scrollForward:NestedScrollMode.SELF_FIRST,scrollBackward:NestedScrollMode.SELF_FIRST})
        }.width('100%').padding(14).backgroundColor($r('app.color.surface')).borderRadius(16)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  toolRow(tool:CloudTool) {
    Column() {
      // The tool's execution status follows its name, including on rows without details.
      ActivityRowLabel({title:cloudToolTitle(tool,this.toolRunStatus(tool),s => this.tr(s)),
        toolName:tool.name || 'tool',wrapTitle:true,minRowHeight:this.stepHeight,
        failed:['failed','cancelled'].includes(tool.outcome || tool.status || ''),
        expandable:this.hasDetails(tool),expanded:this.expandedTools.includes(tool.toolCallId)})
        .accessibilityGroup(true)
        .accessibilityDescription(this.hasDetails(tool) ? this.tr(this.expandedTools.includes(tool.toolCallId) ? '已展开' : '已收起') : '')
        .onClick(() => this.toggleTool(tool))
      if (this.expandedTools.includes(tool.toolCallId) && this.hasDetails(tool)) {
        Scroll() {
          if (cloudToolRef(tool,'input') || cloudToolRef(tool,'output')) {
            Column({space:8}) {
              ForEach(['input','output'],(part:string) => {
                if (cloudToolRef(tool,part) || cloudToolPreview(tool,part)) {
                  CloudToolContent({label:this.tr(part === 'input' ? '工具参数' : '执行结果'),preview:cloudToolPreview(tool,part),
                    full:!!cloudToolRef(tool,part),read:() => this.readTool(tool,part)})
                }
              })
            }.width('100%')
          } else { Text(this.toolDetails(tool)).fontSize(14).lineHeight(21).fontColor($r('app.color.secondary')).copyOption(CopyOptions.LocalDevice).width('100%') }
        }.width('100%').constraintSize({maxHeight:Math.min(240,this.pageHeight/2)}).padding(12).border({width:1,color:$r('app.color.border'),radius:8})
          .margin({bottom:8})
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  build() {
    Stack({alignContent:Alignment.Bottom}) {
    Column() {
      Stack({alignContent:Alignment.Top}) {
      Stack({alignContent:Alignment.Bottom}) {
      Refresh({refreshing:$$this.pullingHistory,builder:refreshIndicator}) {
      List({scroller:this.scroller}) {
        ForEach(this.rows,(row:ActivityRow) => {
          ListItem() {
            Column({space:ConversationMessageSpacing.responseSectionGap}) {
            if (row.imageRun) {
              CloudImagePanel({runId:row.imageRun,foreground:this.imagePanelReady(),online:!this.offline,active:this.headerRun===row.imageRun && !!this.stopRunStatus,
                read:(path:string,body?:string) => this.imageRequest(path,body),refreshTask:() => this.load(false)})
            } else if (row.noticeRun || row.credits && !row.message) {
              Column({space:6}) {
                if (row.noticeRun) { CloudRunNotice({notice:row.noticeRun!,historical:!!row.historical}) }
                if (row.credits) { this.creditsLabel(row.credits!) }
              }.alignItems(HorizontalAlign.Start).width('100%')
            }
            else if (row.continuationHint) {
              Text(this.tr(row.continuationHint)).fontSize(14).lineHeight(20).fontColor($r('app.color.secondary'))
                .padding({top:8,bottom:8}).width('100%')
            } else if (row.question?.status==='answered') {
              this.answeredQuestion(row.question!,questionDraftKey(this.taskId,row.question),
                answeredQuestionSummary(row.question!,s => this.tr(s)))
            } else if (row.question) {
              Column() {
                Text(row.question!.prompt || this.tr('待回答')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
                if (this.questionKey === questionDraftKey(this.taskId,row.question) && !this.submitted) {
                  Button(this.tr('待回答'),{type:ButtonType.Normal,stateEffect:false}).backgroundColor(Color.Transparent)
                    .fontSize(14).fontColor($r('app.color.history_active')).constraintSize({minHeight:48})
                    .id('cloud-question-reopen').padding({left:12,right:12}).onClick(() => this.reopenQuestion(row.question!))
                } else if (questionStatus(row.question!,this.clock)) {
                  Text(this.tr(questionStatus(row.question!,this.clock))).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
                }
              }.width('100%').alignItems(HorizontalAlign.Start)
            } else if (row.header) {
              Column() {
                Button({type:ButtonType.Normal,stateEffect:false}) {
                  ActivityRowLabel({title:this.tr(row.header!),toolName:row.activityTool ?? '',expanded:!!row.open,minRowHeight:this.groupHeight})
                }.width('100%').constraintSize({minHeight:this.groupHeight}).backgroundColor(Color.Transparent).padding(0)
                  .accessibilityText(this.tr(row.header!)+'，'+this.tr(row.open ? '已展开' : '已收起')).onClick(() => this.toggleGroup(row.key))
                if (row.earlier) {
                  Scroll() { Column() {
                    ForEach(row.earlier,(step:ActivityRow) => { this.activityStep(step) },(step:ActivityRow) => JSON.stringify([step.key,step.revision,step.tool?.revision]))
                  }.width('100%') }.constraintSize({maxHeight:Math.min(400,this.pageHeight/2)}).width('100%')
                }
              }.width('100%')
            } else if (row.tool || row.thought) { this.activityStep(row) }
            else if (row.artifact || row.key==='unassignedFiles') { this.generatedFiles(row) }
            else if (row.message?.contentRef) {
              Column({space:10}) {
                CloudMessageReference({read:() => this.readMessage(row.message!)})
                this.originalAttachments(row.message!)
                this.generatedFiles(row)
              }
            }
            else if (row.message?.role === 'user') {
              Row() {
                this.userMessage(row.message!)
              }.justifyContent(FlexAlign.End).width('100%').padding({left:44})
            } else if (row.message) {
              Column({space:ConversationMessageSpacing.responseSectionGap}) {
                Column({space:10}) {
                  if (visibleText(row.message!)) { ReplyMarkdown({reveal:this.tail.reveal,onScrollTouch:this.onScrollTouch,fileNames:this.taskFileNames,source:visibleText(row.message!),openFile:path => this.openLinkedFile(row,path)}) }
                  this.originalAttachments(row.message!)
                  this.generatedFiles(row)
                }.alignItems(HorizontalAlign.Start).width('100%')
                if (row.replyFooter) { this.replyActions(row) }
              }.alignItems(HorizontalAlign.Start).width('100%').padding({
                top:ConversationMessageSpacing.assistantContentVertical,bottom:ConversationMessageSpacing.assistantContentVertical})
            }
            if (row.inlineNotice) { CloudRunNotice({notice:row.inlineNotice!}) }
            }.alignItems(HorizontalAlign.Start).width('100%').padding({
              top:row.rowTop ?? ConversationMessageSpacing.defaultTop,bottom:row.rowBottom ?? ConversationMessageSpacing.defaultBottom})
            .onAreaChange((before,after) => {
              if (before.height !== after.height) this.followLayout(!this.tail.canAnimate(Number(after.height) - Number(before.height)));
            })
          }
        },(row:ActivityRow) => JSON.stringify([row.key,row.rowTop,row.rowBottom,row.activityTool,row.inlineNotice,row.message?.attachments?.map(f=>f.id),row.continuationHint,row.files,row.shareable,row.replyFooter,row.modelLabel,row.credits,row.details,row.noticeRun,row.question,row.header,row.open,row.revision,row.active,row.message?.revision,row.message?.assets,row.message?.contentRef?.url,row.message?.contentRef?.sha256,row.tool?.revision,(row.tool || row.earlier) ? this.detail.run?.status : '',row.earlier?.map(r => [r.key,r.tool?.revision,r.revision])]))
        if (this.snapshotReady && this.failed) {
          ListItem() { this.inlineRetry(this.readFailureMessage(),'cloud-history-page-retry',!this.busy,() => this.load(this.retryOlder)) }
            .padding({top:ConversationMessageSpacing.defaultTop,bottom:ConversationMessageSpacing.defaultBottom})
        }
      }.width('100%').height('100%').padding({left:20,right:20}).contentStartOffset(navigationHeight + 12).contentEndOffset(9)
        .scrollBar(this.settling ? BarState.Off : BarState.Auto)
        .onScrollIndex((first:number,last:number) => { this.firstVisible = first; this.lastVisible = last; this.updateBottom(); })
        .onAreaChange((_,area) => this.viewportChanged(Number(area.height)))
        .onDidScroll(() => { this.tail.reveal.layoutChanged(); this.updateBottom(); })
        .onWillScroll((dy:number,state:ScrollState,source:ScrollSource) => this.trackScroll(dy,source))
        .onScrollStop(() => this.scrollSettled())
        .onReachEnd(() => { if (!this.userScrolling) { this.pinned = true; this.showBottom = false; } })
      }.width('100%').height('100%')
        .accessibilityLevel(this.settling ? 'no-hide-descendants' : 'auto')
        .pullToRefresh(this.more && (!this.busy || this.pullingHistory))
        .onRefreshing(() => this.pullHistory())
      if (!this.snapshotReady && (this.failed || !this.rows.length)) {
        Scroll() {
          Column() {
            if (this.failed) {
              ReadStateContent({title:this.tr('暂时无法加载消息'),message:this.readFailureMessage(),controlId:'cloud-detail-retry',
                retryLabel:this.tr('重新加载'),retryEnabled:!this.busy,retry:() => this.load(false)})
            } else { ActivityIndicator() }
          }.width('100%').constraintSize({minHeight:'100%'}).justifyContent(FlexAlign.Center)
        }.width('100%').height('100%').scrollBar(BarState.Off)
      }
      if (this.settling) {
        ConversationLoadingCurtain()
      } else if (this.showBottom) {
        ConversationBottomButton({onReturn:() => {
          this.pinned = true; this.showBottom = false; this.scroller.scrollEdge(Edge.Bottom,{velocity:1600});
        }})
      }
      }.width('100%').height('100%')
      navigationBackdrop()
      Row({space:16}) {
        Button({type:ButtonType.Circle,stateEffect:false}) {
          if (this.onMenu) { drawerMenuFace() }
          else { glassBackFace() }
        }.padding(0).id(this.onMenu ? 'session-drawer' : 'cloud-detail-back').width(48).height(48).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr(this.onMenu ? '打开菜单' : '返回')).onClick(() => {
            if (this.onMenu) this.onMenu();
            else this.onExit();
          })
        Row() {
          Row({space:9}) {
            Stack({alignContent:Alignment.BottomEnd}) {
              Row() { Image($r('app.media.cloud_filled')).width(15).height(15) }
                .width(28).height(28).borderRadius(14).backgroundColor($r('app.color.cloud_icon_bg')).justifyContent(FlexAlign.Center)
              if (this.completed || this.header.kind==='waiting' || this.header.kind==='error') {
                Text(this.completed ? '✓' : '!').width(14).height(14).fontSize(9).lineHeight(10).textAlign(TextAlign.Center)
                  .fontColor($r('app.color.conversation_badge_ink')).backgroundColor(this.titleTint())
                  .border({width:1,radius:7,color:$r('app.color.home_canvas')}).offset({x:2,y:2})
              }
            }
            ConversationTitleText({title:this.title.trim() || this.tr('未命名会话'),slotWidth:this.titleSlotWidth,
              subtitle:this.tr(this.completed ? '已完成' : this.header.label),moving:this.header.kind === 'moving',
              emphasized:this.header.kind === 'error' || this.header.kind === 'waiting',tint:this.titleTint()})
          }.id('conversation-title-pill').constraintSize({minHeight:40,maxWidth:Math.min(248,this.titleSlotWidth)}).padding({left:7,right:14,top:3,bottom:3})
            .borderRadius(24).attributeModifier(glassControl).accessibilityGroup(true)
        }.layoutWeight(1).justifyContent(FlexAlign.Center)
          .onAreaChange((_,area) => { this.titleSlotWidth = Math.min(248,Number(area.width)); })
        ConversationMoreButton({target:this.taskId,available:this.snapshotReady && this.fileTransfers===0 && !this.sending && !this.stopping && !this.deleting,
          onOpenChange:(open:boolean) => { this.menuOpen = open; },deleteAllowed:!!this.deleteVersion,openFiles:(id:string) => { if (id===this.taskId) this.filesOpen = true; },
          remove:(id:string) => { if (id===this.taskId) this.confirmDelete(); }})
      }.height(navigationHeight).width('100%').padding({left:12,right:12,top:2,bottom:4})
        .bindSheet($$this.filesOpen,this.fileSheet(),{
          borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
          height:Math.min(680,Math.max(120,(this.pageHeight-54)*0.68)),
          width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,showClose:false,dragBar:false,
          backgroundColor:$r('app.color.drawer_canvas'),maskColor:$r('app.color.modal_scrim'),
          onWillAppear:() => this.filesBars.sheet(this.host(),$r('app.color.drawer_canvas')),onWillDisappear:() => this.filesBars.hide()})
      }.width('100%').constraintSize({maxWidth:760}).layoutWeight(1)
      if (this.followVersion || this.stopRunStatus || (!this.snapshotReady && !this.failed && this.task.composerWhileLoading)) {
        Column({space:4}) {
          if (this.modelExplicit && !this.selectedModel() && !this.modelLoading && !this.modelError) {
            Text(this.tr('模型列表已更新，草稿已保留，请重新选择模型后发送。')).fontSize(12).fontColor($r('app.color.secondary'))
          }
          if (this.rejection) { CloudRunNotice({notice:this.rejection!}) }
          if (this.followError) { Text(this.tr(this.followError)).fontSize(13).fontColor($r('app.color.login_error')) }
          HomeComposer({cloudDetail:true,placeholder:this.snapshotReady ? '分配一个任务或提问任何问题' : '输入任务或按住说话',
            inputLocked:!this.snapshotReady || this.sending,voiceEnabled:this.snapshotReady && !this.sending,onAttachmentRemoved:() => this.discardUploads(),checkAttachments:(items:HomeAttachment[]) => this.checkPickedCloudFiles(items),attachmentEnabled:!!this.filePolicy?.maxInputFiles && !!this.followVersion,attachmentLimit:this.filePolicy?.maxInputFiles || 0,draft:$followDraft,editing:$followEditing,
            attachments:$followAttachments,generation:this.composerGeneration,visibleHeight:this.pageHeight,
            cloudModelLabel:this.followModelLabel(),cloudModelRef:this.modelExplicit ? this.selectedModel()?.modelRef || '' : this.detail.run?.selection?.model?.modelRef || '',
            cloudModelEnabled:!!this.followVersion && !!(this.modelRows.length || this.modelExplicit || this.modelError) && !this.busy && !this.deleting && !this.sending && !this.stopping,
            onCloudModel:() => { this.modelOpen = true; },onSend:(dictated:boolean) => this.sendFollowup(dictated),
            allowSend:!!this.followVersion && !this.busy && !this.sending && !this.deleting &&
              (!this.modelExplicit || !!this.selectedModel() && !this.modelLoading),
            generating:!!this.stopRunStatus,stopEnabled:!!this.detail.run?.version && !this.stopping && !this.sending &&
              this.stopRunStatus!=='cancelling',onStop:() => this.stopCurrentRun()})
          if (this.keyboardVisible) { Blank().height(8).width('100%') }
          else {
            conversationDisclaimer(this.language,8)
          }
        }.width('100%').constraintSize({maxWidth:760}).padding({left:16,right:16,top:4})
          .onAreaChange((_,area) => { this.questionComposerHeight = Number(area.height); })
          .enabled(this.snapshotReady).accessibilityLevel(this.snapshotReady ? 'auto' : 'no-hide-descendants')
          .bindSheet($$this.modelOpen,this.modelSheet(),{
            borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
            width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:SheetSize.LARGE,dragBar:false,showClose:false,
            backgroundColor:$r('app.color.surface'),maskColor:$r('app.color.modal_scrim'),
            onWillAppear:() => this.modelBars.sheet(this.host(),$r('app.color.surface')),onWillDisappear:() => this.modelBars.hide()})
      }
    }.id('cloud-reading-column').width('100%').constraintSize({maxWidth:conversationPageMaxWidth}).height('100%')
      .accessibilityLevel(this.showQuestion() ? 'no-hide-descendants' : 'auto')
      .backgroundColor($r('app.color.home_canvas')).onAreaChange((_,area) => { this.pageHeight = Number(area.height); })
      .bindContentCover($$this.linkedOpen,this.linkedViewer())
    if (this.showQuestion()) {
      // A transparent modal keeps the conversation and its system bars unchanged.
      Column().width('100%').height('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.Block)
        .onAppear(() => this.getUIContext().getFocusController().clearFocus())
        .onClick(() => this.getUIContext().getFocusController().clearFocus())
      Row() {
        Scroll() {
          this.questionSheet()
        }.width('100%').constraintSize({maxHeight:this.promptLayout().available}).scrollBar(BarState.Off)
      }.id('cloud-question-overlay').width('100%').padding({left:16,right:16,top:8,bottom:this.promptLayout().reserve+8})
        .justifyContent(FlexAlign.Center)
    }
    }.width('100%').height('100%').backgroundColor($r('app.color.home_canvas'))
      .bindContentCover($$this.sharing,this.shareScreen(),{onWillDismiss:() => { this.shareBackRequest++; }})
      .parallelGesture(TapGesture().onAction(event => {
        if (tapOutsideEditors(this.getUIContext(),event,this.showQuestion() ? ['cloud-question-answer'] : ['home-editor','home-full-editor'])) {
          this.getUIContext().getFocusController().clearFocus();
        }
      }))
  }
}
