import { refreshIndicator } from './ActivityIndicator';
import { ActiveProcessIndicator } from './ActiveProcessIndicator';
import { analytics } from '../model/AppAnalytics';
import { messageCopyMenu } from './MessageCopyMenu';
import { DetailPlaceholder } from '../model/DesktopDetailState';
import { DesktopDetailPlaceholder } from './DesktopDetailState';
import { desktopPartInsets, DesktopPartInsets } from '../model/DesktopTimelineSpacing';
import { DesktopRun, RunPresentation, historicalError, presentDesktopRun, runProgress, syncWarningDelay } from '../model/DesktopRunPresentation';
import { DesktopRunNotice } from './DesktopRunNotice';
import { SessionReadFrame } from '../model/SessionReadFrame';
import { LoadedBlock } from '../model/SessionUnread';
import { ConversationMessageSpacing } from '../model/ConversationMessageSpacing';
import { TurnTokens } from '../model/TurnTokens';
import { CloudReplyDetails } from './CloudReplyDetails';
import { desktopReplyCredits, stoppedMessage, stoppedTurnFooter, StoppedTurnFooter } from '../model/DesktopTurnCredits';
import { insertModelChanges, ModelChange } from '../model/SessionModelSelection';
import { interfaceText } from '../model/InterfaceText';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { downloadFailureMessage } from '../model/ArtifactDownload';
import { ConversationLoadingCurtain } from './ConversationLoadingCurtain';
import { ConversationTail, showReturnButton } from '../model/ConversationScroll';
import { ConversationBottomButton } from './ConversationBottomButton';
import { ReadStateContent } from './ReadStateContent';
import { ConversationShare } from './ConversationShare';
import { shareRows, selectedFor, ShareRow } from '../model/ConversationShare';
import { ArtifactHistory, replyFile, resolveReplyArtifacts } from '../model/ArtifactHistory';
import { openWebsite, SiteResource } from '../model/WebsiteArchive';
import { ReplyErrorCard } from './ReplyErrorCard';
import { image } from '@kit.ImageKit';
import { ArtifactPreview } from './ArtifactPreview';
import { inputFileEnabled, inputImageEnabled, inputImageColumns, userAttachmentGroups } from '../model/InputAttachment';
import { pasteboard } from '@kit.BasicServicesKit';
import { ChatPhotoPreview } from './ChatPhotoPreview';
import { ArtifactGroup } from './ArtifactGroup';
import { Artifact, ArtifactLoader, ArtifactResolver, artifactKind, artifactFeedback, representation, exportUnavailable } from '../model/Artifacts';
import { RemoteChatImage } from './RemoteChatImage';
import { MessageAttachmentLabel } from './MessageAttachmentLabel';
import { ThinkingCard } from './ThinkingCard';
import { thinkingBody } from '../model/Thinking';
import { ActivityRowLabel, ToolCallCard } from './ToolCallCard';
import { InputConnection } from '../model/RemoteInputFile';
import { cacheGeneration } from '../model/ConversationCache';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { readReplyBlock } from '../model/ReadReplyBlock';
import { ReplyBlockRequest, blockContentKey, desktopActivityLabel, displayMessageBlocks, replyTime, replyCopyText, timelineParts, TimelinePart, ToolBlock, ToolCall, ToolState, waitingForDesktopReply } from '../model/ToolCalls';
import { CloudMessageReference } from './CloudMessageReference';
import { ReplyMarkdown } from './ReplyMarkdown';
import { ConversationMessage, visibleText } from '../model/Conversation';
import { HomeAttachment } from '../model/HomeAttachment';

@Component
struct ModelChangeInfoButton {
  @Prop hint: string;
  @State open: boolean = false;

  build() {
    Button({ type: ButtonType.Circle, stateEffect: false }) {
      Image($r('app.media.notice_info_circle')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
    }
    .width(14).height(14).padding(0).backgroundColor(Color.Transparent)
    .responseRegion({ x: -15, y: -15, width: 44, height: 44 })
    .accessibilityText(this.hint)
    .onClick(() => { this.open = true; })
    .bindPopup(this.open, {
      message: this.hint, placement: Placement.Top, autoCancel: true,
      onStateChange: event => { this.open = event.isVisible; }
    })
  }
}

@Component
export struct ConversationTimeline {
  @Prop optimisticCreate:boolean = false;
  private cached:boolean = false;
  @Prop navigationInset:number = 0;
  onScrollTouch?: (active:boolean) => void;
  @StorageProp('appLanguage') @Watch('project') appLanguage:string = 'zh-Hans';
  @Prop title:string = '';
  @Prop @Watch('refreshActivity') readError:string = '';
  @Prop @Watch('refreshActivity') readOffline:boolean = false;
  @Prop @Watch('project') desktopRun?:DesktopRun = undefined;
  @State runState:RunPresentation = {paused:false,banner:'',informational:false};
  private progressKey:string = '';
  private delayElapsed:boolean = false;
  private syncTimer:number = -1;
  private refreshActivity():void {
    const key = runProgress(this.desktopRun,this.messages,this.tools);
    if (key !== this.progressKey) {
      this.progressKey = key;
      clearTimeout(this.syncTimer);
      this.delayElapsed = false;
      if (key) {
        this.syncTimer = setTimeout(() => {
          if (key !== this.progressKey) return;
          this.delayElapsed = true;
          this.refreshActivity();
        },syncWarningDelay);
      }
    }
    const next = presentDesktopRun(this.desktopRun,this.messages,this.readOffline,this.delayElapsed,!!this.readError);
    if (next.paused !== this.runState.paused || next.banner !== this.runState.banner ||
        next.informational !== this.runState.informational || next.notice?.title !== this.runState.notice?.title ||
        next.notice?.detail !== this.runState.notice?.detail) this.runState = next;
  }
  private displayedCall(call:ToolCall):ToolCall {
    if (!this.runState.paused || !call.active) return call;
    return {pending:call.pending,input:call.input,output:call.output,state:call.state,active:false};
  }
  @Prop readBusy:boolean = false;
  @Prop @Watch('scheduleRead') readSerial:number = 0;
  onDisplayed:(serial:number,messages:ConversationMessage[],loaded:LoadedBlock)=>void = () => {};
  private readFrame:SessionReadFrame = new SessionReadFrame();
  private scheduleRead():void {
    const serial = this.readSerial;
    if (!serial || this.settling) { this.readFrame.cancel(); return; }
    this.readFrame.schedule(this.getUIContext(),() => {
      if (serial !== this.readSerial) return;
      this.onDisplayed(serial,this.messages,(message:string,block:ToolBlock) =>
        this.values.has(blockContentKey(message,block)));
    });
  }
  @Prop stopPhase:string = '';
  @Prop allowStopRetry:boolean = false;
  @Prop readPlaceholder?:DetailPlaceholder = undefined;
  recheck:()=>void = () => {};
  @Prop controlNotice:string = '';
  @Prop refreshingDevice:boolean = false;
  refreshDevice:()=>void = () => {};
  retryStop:()=>void = () => {};
  @Prop historyEnabled:boolean = false;
  loadEarlier:()=>Promise<void> = async () => {};
  retryRead:()=>void = () => {};
  @Prop @Watch('sharePolicyChanged') earlier:boolean = false;
  @Prop @Watch('sharePolicyChanged') partial:boolean = false;
  @Prop @Watch('sharePolicyChanged') activeRun:string = '';
  @Prop @Watch('project') stoppedRun:string = '';
  @Prop @Watch('project') finishedAt:string = '';
  @Prop @Watch('project') creditsEnabled:boolean = false;
  @State @Watch('overlayChanged') sharing:boolean = false;
  @State shareBackRequest:number = 0;
  @State shareCandidates:ShareRow[] = [];
  @State initialShare:string[] = [];
  readReference:(message:ConversationMessage)=>Promise<void> = async () => {};
  onOverlay:(open:boolean)=>void = () => {};
  private overlayChanged():void { this.onOverlay(this.sharing || this.inputOpen || this.photoOpen); }
  @State private shareableIds:Set<string> = new Set();
  private sharePolicyChanged():void {
    const ids = new Set<string>();
    for (const row of this.candidates()) {
      if (row.eligible) row.ids.forEach(id => ids.add(id));
    }
    this.shareableIds = ids;
  }
  private candidates():ShareRow[] { return shareRows(this.fileMessages,this.earlier,this.partial,this.activeRun,(s:string) => interfaceText(s,this.appLanguage)); }
  private beginFilePresentation():()=>boolean {
    const epoch = ++this.inputEpoch;
    this.inputBusy = '';
    return () => this.inputEpoch === epoch;
  }
  private chooseShare(id:string):void {
    this.shareCandidates = this.candidates();
    this.initialShare = selectedFor(this.shareCandidates,id);
    if (!this.initialShare.length) { this.getUIContext().getPromptAction().showToast({message:interfaceText('当前消息暂不可分享',this.appLanguage)}); return; }
    this.beginFilePresentation();
    this.sharing = true;
  }
  @Builder
  shareScreen() {
    Stack() {
      ConversationShare({desktopPreviews:true,session:this.sessionId,rows:this.shareCandidates,backRequest:this.shareBackRequest,initial:this.initialShare,title:this.title,
        validateRows:(rows:ShareRow[]):boolean => {
          const latest = this.candidates();
          return rows.every(row => latest.some(current => current.id === row.id && current.eligible &&
            JSON.stringify(current) === JSON.stringify(row)));
        },
        loader:async (file:Artifact,progress:(n:number)=>void):Promise<string> => {
          const source = this.resolveFile ? await this.resolveFile(file) : file;
          if (artifactKind(source) !== '图片') throw new Error('图片读取失败，请重试');
          return this.loader(source,progress);
        },loadInput:this.loadInput,
        close:() => { this.sharing = false; }})
    }.width('100%').height('100%')
  }
  private imageCache: Map<string,image.PixelMap> = new Map();
  loadInput?: (message:string, block:ToolBlock) => Promise<string>;
  @State inputBusy: string = '';
  @State inputErrors: string[] = [];
  @State @Watch('overlayChanged') inputOpen: boolean = false;
  @State inputFile: Artifact = {};
  private linkedSite?: Map<string,SiteResource>;
  private invalidSite: boolean = false;
  private async openLinkedFile(message:string, raw:string): Promise<void> {
    if (this.inputBusy) { return; }
    const file = replyFile(raw,this.fileMessages,message,this.manifests);
    const prompt = this.getUIContext().getPromptAction();
    if (!file) { prompt.showToast({message:'该文件仅可在电脑端查看'}); return; }
    if (!file.artifactId || file.availability !== 'ready' || (file.referenceMode === 'pinned' && !file.artifactVersion)) {
      prompt.showToast({message:artifactFeedback(file)}); return;
    }
    const epoch = ++this.inputEpoch;
    this.inputBusy = 'link:' + message;
    const transfer = analytics.begin('file_action',{operation:'preview',page:'conversation',resource_source:'artifact',
      entry:'markdown_link',version_mode:file.referenceMode==='pinned' ? 'pinned' : 'latest'});
    try {
      const resolved = this.resolveFile ? await this.resolveFile(file) : file;
      if (epoch !== this.inputEpoch) return;
      const selected = representation(resolved,'preview');
      if (exportUnavailable(resolved) && !selected.representation) { prompt.showToast({message:'原文件不可用'}); return; }
      const path = await this.loader(selected,() => {});
      let site: Map<string,SiteResource> | undefined;
      let invalid = false;
      if (selected.representation === 'preview-bundle') {
        try { site = await openWebsite(path,resolved); } catch (_) { invalid = true; }
      }
      if (epoch !== this.inputEpoch) { return; }
      transfer.finish('ready');
      const presentation = analytics.begin('file_action',{operation:'present_preview',resource_source:'message_artifact'});
      this.linkedSite = site; this.invalidSite = invalid;
      this.inputFile = resolved; this.inputPath = path; this.inputOpen = true;
      presentation.finish('presented');
    } catch (error) { if (epoch === this.inputEpoch) { prompt.showToast({message:downloadFailureMessage(error as Error,'文件下载失败，请重试')}); } }
    finally {
      transfer.finish(epoch===this.inputEpoch ? 'failed' : 'cancelled');
      if (epoch === this.inputEpoch) { this.inputBusy = ''; }
    }
  }
  private inputPath: string = '';
  private inputEpoch: number = 0;

  private inputKey(message:string, b:ToolBlock): string {
    return JSON.stringify([this.sessionId,message,b.assetId,b.version]);
  }

  private async openInput(message:string, file:ToolBlock): Promise<void> {
    if (!this.loadInput || this.inputBusy || !inputFileEnabled(file)) { return; }
    analytics.record('file_action',{operation:'preview',page:'conversation',resource_source:'input_attachment'});
    const key = this.inputKey(message,file);
    const epoch = ++this.inputEpoch;
    this.inputBusy = key;
    this.inputErrors = this.inputErrors.filter(k => k !== key);
    try {
      const path = await this.loadInput(message,file);
      if (epoch !== this.inputEpoch) { return; }
      const current = this.messages.find(m => m.messageId === message)?.blocks?.some(b =>
        inputFileEnabled(b) && this.inputKey(message,b) === key && b.name === file.name && b.mimeType === file.mimeType);
      if (!current) { return; }
      const presentation = analytics.begin('file_action',{operation:'present_preview',resource_source:'input_attachment'});
      this.linkedSite = undefined; this.invalidSite = false;
      this.inputFile = file;
      this.inputPath = path;
      this.inputOpen = true;
      presentation.finish('presented');
    } catch (_) {
      if (epoch === this.inputEpoch) { this.inputErrors = this.inputErrors.concat([key]); }
    } finally {
      if (epoch === this.inputEpoch) { this.inputBusy = ''; }
    }
  }
  @Builder
  inputViewer() {
    Stack() {
      ArtifactPreview({file:this.inputFile,path:this.inputPath,loader:this.loader,website:this.linkedSite,invalidWebsite:this.invalidSite,close:() => { this.inputOpen = false; }})
    }.width('100%').height('100%')
  }

  @Builder
  attachmentLabel(message:string, block:ToolBlock) {
    if (inputImageEnabled(block)) {
      RemoteChatImage({cache:this.imageCache,file:block,messageId:message,session:this.sessionId})
    } else {
      MessageAttachmentLabel({file:block,interactive:inputFileEnabled(block),
        busy:this.inputBusy === this.inputKey(message,block),failed:this.inputErrors.includes(this.inputKey(message,block)),
        openFile:() => this.openInput(message,block)})
    }
  }

  resolveFile?:ArtifactResolver;
  @Prop thumbnailsEnabled:boolean = false;
  loader: ArtifactLoader = async () => { throw new Error('offline'); };
  @Prop @Watch('project') manifests:ArtifactHistory[] = [];
  private fileMessages:ConversationMessage[] = [];
  @Prop @Watch('dataChanged') messages: ConversationMessage[] = [];
  @Prop @Watch('dataChanged') waitingRun:string = '';
  private waitingForReply():boolean {
    return !this.desktopRun?.awaitingInput && waitingForDesktopReply(this.waitingRun,this.messages,this.rows,this.tools);
  }
  @Prop @Watch('resetFollow') sessionId: string = '';
  private resetFollow(): void {
    this.tail.reset();
    this.tail.reveal.cancel();
    this.tail = new ConversationTail();
    this.cached = this.messages.length > 0;
    this.userScrolling = false;
    this.historyAnchor = '';
    this.preservingExpansion = false;
    this.expandedProcesses = [];
    this.clearReplyBlocks();
    this.project();
    this.imageCache.clear();
    this.inputEpoch++; this.inputBusy = ''; this.inputErrors = []; this.inputOpen = false;
    this.photoOpen = false;
    this.photoUri = '';
    this.copiedId = '';
    this.copyEpoch++;
    this.followTail = true; this.hasScrolled = false; this.showBottom = false;
    this.followLayout();
  }
  @Prop @Watch('dataChanged') tools: ToolState[] = [];
  @State expandedProcesses: string[] = [];
  @State rows: TimelinePart[] = [];
  @Prop @Watch('changesUpdated') modelChanges:ModelChange[] = [];
  @State tipId:string = '';
  private lastChange:string = '';
  private tipTimer:number = -1;
  private changesUpdated():void {
    const last = this.modelChanges[this.modelChanges.length-1]?.id || '';
    if (last !== this.lastChange) {
      clearTimeout(this.tipTimer);
      const added = !!last && !this.rows.some(row => row.modelChange?.id === last);
      this.tipId = added ? last : ''; this.lastChange = last;
      if (added) {
        this.historyAnchor = '';
        this.preservingExpansion = false;
        this.followTail = true;
        this.tipTimer = setTimeout(() => { this.tipId = ''; },3000);
        this.followLayout();
      }
    }
    this.project();
  }
  @StorageProp('remoteInputConnection') @Watch('contentScopeChanged') contentConnection?:InputConnection = undefined;
  private values:Map<string,string> = new Map();
  private contentEpoch:number = 0;
  private clearReplyBlocks():void { this.contentEpoch++; this.values.clear(); }
  private contentScopeChanged():void { this.clearReplyBlocks(); this.project(); }
  private async readBlock(request:ReplyBlockRequest):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const session = this.sessionId, epoch = this.contentEpoch, generation = cacheGeneration();
    if (!conn) throw new Error('完整正文尚未加载，请重试');
    const check = ():void => {
      if (session !== this.sessionId || epoch !== this.contentEpoch || generation !== cacheGeneration() ||
        conn !== AppStorage.get<InputConnection>('remoteInputConnection') ||
        !this.messages.find(m => m.messageId === request.message)?.blocks?.some(b => b.contentRef && blockContentKey(request.message,b) === request.key))
        throw new Error('消息内容已更新');
    };
    const get = historyRequest(conn);
    const value = await readReplyBlock(conn,request,session,(path:string) => { check(); return get(path); });
    check();
    this.values.set(request.key,value);
    this.project();
  }
  aboutToAppear(): void {
    this.cached = this.messages.length > 0;
    this.project();
  }
  @State private replyDetails:Map<string,TurnTokens> = new Map();
  @State private replyCredits:Map<string,string> = new Map();
  @State private stoppedFooter?:StoppedTurnFooter = undefined;
  private project():void {
    this.refreshActivity();
    this.fileMessages = resolveReplyArtifacts(this.messages,this.manifests);
    this.sharePolicyChanged();
    const details = new Map<string,TurnTokens>();
    this.replyCredits = this.creditsEnabled ? desktopReplyCredits(this.messages, details) : new Map<string,string>();
    this.replyDetails = details;
    const displayed = this.fileMessages.map(m => stoppedMessage(displayMessageBlocks(m,this.values),this.stoppedRun));
    this.rows = insertModelChanges(timelineParts(displayed,this.tools,this.expandedProcesses,
      (source:string) => interfaceText(source,this.appLanguage),this.desktopRun,this.appLanguage,!!this.runState.notice),this.messages,this.modelChanges);
    this.stoppedFooter = stoppedTurnFooter(displayed,this.rows,this.stoppedRun,this.finishedAt,this.replyCredits);
    if (this.rows.length) {
      this.tail.reveal.start(!this.optimisticCreate,() => this.viewportHeight > 0 && this.contentHeight > 0 &&
        (this.contentHeight <= this.viewportHeight || this.scroller.isAtEnd()),() => {
        this.settling = false;
        this.scheduleRead();
      });
    }
    this.settling = this.tail.reveal.waiting;
    this.scheduleRead();
  }
  @State private settling:boolean = false;
  private tail:ConversationTail = new ConversationTail();
  private userScrolling:boolean = false;
  private preservingExpansion:boolean = false;
  private followTail: boolean = true;
  private dataChanged():void {
    const resume = this.preservingExpansion;
    this.preservingExpansion = false;
    this.project();
    if (resume) this.followLayout();
  }
  private canFollow():boolean {
    return this.followTail && !this.userScrolling && !this.pullingHistory && !this.historyAnchor &&
      !this.preservingExpansion && !(this.readPlaceholder && !this.rows.length);
  }
  private followLayout(immediate:boolean = false):void {
    if (!this.canFollow()) return;
    this.tail.schedule((animate:boolean):boolean => {
      if (!this.canFollow() || this.scroller.isAtEnd()) return false;
      // Scroll.scrollEdge animates by default. Jump past history and late
      // Markdown layout changes, reserving animation for short streaming updates.
      if (this.viewportHeight <= 0) return false;
      const bottom = this.contentHeight - this.viewportHeight;
      const remaining = bottom - this.scroller.currentOffset().yOffset;
      if (remaining <= 0) return false;
      if (animate && this.tail.canAnimate(remaining)) this.scroller.scrollEdge(Edge.Bottom,{velocity:1600});
      else this.scroller.scrollTo({xOffset:0,yOffset:bottom,animation:false});
      return true;
    },immediate);
  }
  private viewportChanged(height:number):void {
    this.viewportHeight = height;
    this.updateBottom();
    if (height > 0 && this.contentHeight > height) this.followLayout();
    else this.tail.reveal.layoutChanged();
  }
  private trackScroll(dy:number,source:ScrollSource):void {
    if (!dy || source === ScrollSource.SCROLLER || source === ScrollSource.SCROLLER_ANIMATION) return;
    if (source === ScrollSource.DRAG || dy < 0) {
      this.historyAnchor = '';
      this.userScrolling = true;
      this.hasScrolled = true;
      this.followTail = false;
    }
  }
  private scrollSettled():void {
    if (!this.userScrolling) return;
    this.userScrolling = false;
    this.followTail = this.scroller.isAtEnd();
    if (this.followTail) this.preservingExpansion = false;
    this.updateBottom();
  }
  private hasScrolled:boolean = false;
  private contentHeight:number = 0;
  private viewportHeight:number = 0;
  @State showBottom:boolean = false;
  private updateBottom():void {
    if (!this.viewportHeight || !this.contentHeight) return;
    const remaining = this.contentHeight-this.viewportHeight-this.scroller.currentOffset().yOffset;
    this.showBottom = showReturnButton(this.hasScrolled,this.followTail,remaining,this.showBottom);
  }
  private scroller: Scroller = new Scroller();
  @State private pullingHistory:boolean = false;
  private historyAnchor:string = '';
  private historyMessageId:string = '';
  private historyTop:number = 0;
  private historyOffset:number = 0;

  private async pullHistory():Promise<void> {
    if (!this.earlier || this.readOffline || !this.historyEnabled || this.readBusy) {
      this.pullingHistory = false;
      return;
    }
    this.pullingHistory = true;
    this.followTail = false;
    this.hasScrolled = true;
    this.historyAnchor = this.rows[0]?.key || '';
    this.historyMessageId = this.rows.length ? this.messages?.[this.rows[0].source]?.messageId || '' : '';
    this.historyTop = this.historyAnchor ? this.rowTop(0) ?? 0 : 0;
    this.historyOffset = Math.max(0,this.scroller.currentOffset().yOffset);
    try { await this.loadEarlier(); }
    finally { this.pullingHistory = false; }
  }

  private retryReading():void {
    if (this.earlier && this.historyEnabled) this.pullHistory();
    else this.retryRead();
  }

  private rowTop(index:number):number | undefined {
    const ui = this.getUIContext();
    const components = ui.getComponentUtils();
    try {
      const row = components.getRectangleById('desktop-timeline-row-'+index);
      const content = components.getRectangleById('desktop-timeline-content');
      if (!row.size.width || !content.size.width) return undefined;
      return ui.px2vp(row.windowOffset.y-content.windowOffset.y);
    } catch (_) {
      // The old route can disappear while its request is completing.
      return undefined;
    }
  }

  private contentChanged(height:number):void {
    const previous = this.contentHeight;
    this.contentHeight = height;
    // Markdown rows resize asynchronously. Track the old first row through every
    // layout pass, independent of any changes below it, until the next gesture.
    if (this.historyAnchor && height !== previous) {
      let index = this.rows.findIndex(row => row.key === this.historyAnchor);
      if (index < 0 && this.historyMessageId) {
        // An older page can extend a folded process and replace its first key.
        const source = this.messages.findIndex(m => m.messageId === this.historyMessageId);
        if (source >= 0) {
          index = this.rows.findIndex(row => row.source === source && !row.modelChange);
          if (index < 0) {
            const group = this.rows.filter(row => !row.modelChange &&
              (row.responseStart ?? row.source) <= source).pop();
            if (group?.responseStart !== undefined) {
              index = this.rows.findIndex(row => row.responseStart === group.responseStart);
            }
          }
        }
      }
      this.historyAnchor = this.rows[index]?.key || '';
      if (index > 0) {
        const top = this.rowTop(index);
        if (top !== undefined) {
          const offset = Math.max(0,this.historyOffset+top-this.historyTop);
          if (Math.abs(this.scroller.currentOffset().yOffset-offset) > 0.5) {
            this.scroller.scrollTo({xOffset:0,yOffset:offset});
          }
        }
      }
    } else if (this.followTail && height !== previous) {
      // A late table can grow by a screenful after a cached snapshot was shown.
      // Don't leave its middle visible for the streaming throttle interval.
      this.followLayout(!this.tail.canAnimate(height - previous));
    }
    this.updateBottom();
  }

  @State @Watch('overlayChanged') photoOpen: boolean = false;
  @State photoUri: string = '';

  @Builder
  photoViewer() {
    Stack() {
      ChatPhotoPreview({uri:this.photoUri, close:() => { this.photoOpen = false; }})
    }.width('100%').height('100%')
  }

  @State copiedId: string = '';
  private copyEpoch: number = 0;
  private copiedTimer: number = -1;

  aboutToDisappear(): void {
    this.tail.reveal.cancel();
    this.tail.reset();
    this.readFrame.cancel();
    clearTimeout(this.syncTimer);
    this.progressKey = '';
    this.clearReplyBlocks();
    clearTimeout(this.tipTimer);
    this.onOverlay(false);
    this.inputEpoch++;
    this.copyEpoch++;
    clearTimeout(this.copiedTimer);
  }
  private async copy(message: ConversationMessage, value: string): Promise<void> {
    const epoch = ++this.copyEpoch;
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,value));
      if (epoch !== this.copyEpoch) { return; }
      analytics.record('conversation_action',{operation:message.role === 'user' ? 'copy_user_message' : 'copy_reply',page:'conversation'});
      playCopyFeedback();
      this.copiedId = message.messageId;
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => { this.copiedId = ''; },1500);
    } catch (_) { if (epoch === this.copyEpoch) { this.getUIContext().getPromptAction().showToast({message:interfaceText('复制失败',this.appLanguage)}); } }
  }
  private copyUserMessage(message:ConversationMessage):void {
    const live = this.messages.find(row => row.messageId === message.messageId);
    if (!live || live.role !== 'user' || live.revision !== message.revision) return;
    const text = this.userText(live);
    if (text && text === this.userText(message)) this.copy(live,text);
  }
  private isQuote(block:ToolBlock):boolean { return block.type === 'text' && block.blockId?.startsWith('quote_') === true; }
  private userText(message: ConversationMessage): string {
    const blocks = message.blocks ?? [];
    const text = blocks.filter(b => b.type === 'text' || b.type === 'markdown')
      .map(b => b.text ?? '').filter(s => !!s.trim()).join(blocks.some(b => this.isQuote(b)) ? '\n\n' : '\n').trim();
    if (text) { return text; }
    if (blocks.some(b => b.type === 'artifact' || b.type === 'attachment')) { return ''; }
    return (message.text ?? '').trim();
  }
  @Builder
  copyableBubble(message:ConversationMessage) {
    Column() { this.bubble(message) }.id('user-bubble-' + message.messageId)
      .bindContextMenu(messageCopyMenu(this.appLanguage,() => this.copyUserMessage(message)),ResponseType.LongPress,{placement:Placement.BottomLeft})
  }
  @Builder
  bubble(message: ConversationMessage) {
    Column({space:6}) { this.body(message) }
      .alignItems(HorizontalAlign.Start).padding({left:15,right:15,top:10,bottom:10})
      .backgroundColor($r('app.color.chat_bubble')).borderRadius(20)
  }
  private footerCopy(message:ConversationMessage):string {
    if (this.stoppedFooter && this.messages[this.stoppedFooter.source]?.messageId === message.messageId) return this.stoppedFooter.copyText;
    return replyCopyText(displayMessageBlocks(message,this.values));
  }
  @Builder
  footer(message: ConversationMessage, timestamp:string, model:string, credits:string, gap:number, bottom:number, details?:TurnTokens) {
    Row() {
      if (replyTime(timestamp)) {
        Text(replyTime(timestamp)).fontSize(12.5).lineHeight('17fp').fontFeature('"tnum" 1')
          .fontColor($r('app.color.secondary')).maxLines(1).flexShrink(1)
          .textOverflow({overflow:TextOverflow.Ellipsis}).margin({right:9})
      }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Image(this.copiedId === message.messageId ? $r('app.media.device_check') : $r('app.media.preview_copy'))
          .width(14).height(14).colorFilter(iconTint(this.copiedId === message.messageId ? $r('app.color.cloud_accent') : $r('app.color.secondary')))
      }.width(32).height(48).padding(0).backgroundColor(Color.Transparent).id('copy-reply-' + message.messageId)
        .accessibilityText(interfaceText(this.copiedId === message.messageId ? '已复制' : '复制回复',this.appLanguage))
        .enabled(!!this.footerCopy(message)).onClick(() => this.copy(message,this.footerCopy(message)))
      if (this.shareableIds.has(message.messageId)) {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Image($r('app.media.message_share_forward')).width(14).height(14).matchTextDirection(true).colorFilter(iconTint($r('app.color.secondary')))
        }.width(32).height(48).padding(0).backgroundColor(Color.Transparent).id('share-reply-'+message.messageId)
          .accessibilityText(interfaceText('分享',this.appLanguage)).onClick(() => { playTapFeedback(); this.chooseShare(message.messageId); })
      }
      if (model || credits) {
        CloudReplyDetails({model:model,credits:credits,details:credits ? details || this.replyDetails.get(message.messageId) : undefined})
      }
    }.width('100%').padding({top:2+gap,bottom:bottom})
  }
  @Builder
  body(message: ConversationMessage) {
    if (message.blocks?.some(b => this.isQuote(b))) {
      ForEach(message.blocks.filter(b => (b.type === 'text' || b.type === 'markdown') && b.text?.trim()),(block:ToolBlock) => {
        if (this.isQuote(block)) {
          Column() {
            Text(block.text!.includes('\n') ? block.text!.slice(block.text!.indexOf('\n')+1) : block.text)
              .fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
          }.padding({left:7}).borderWidth({left:2}).borderColor($r('app.color.history_neutral'))
            .accessibilityGroup(true).accessibilityText(block.text || '')
        } else { Text(block.text).fontSize(16).lineHeight('24fp').fontColor($r('app.color.conversation_text')) }
      })
    } else if (this.userText(message)) {
      Text(this.userText(message)).fontSize(16).lineHeight('24fp').fontColor($r('app.color.conversation_text'))
    }
    ForEach(userAttachmentGroups(message.attachments ?? [], (file: HomeAttachment) => file.image), (group: HomeAttachment[]) => {
      if (group.length > 1) {
        GridRow({columns:inputImageColumns(group.length),gutter:6}) {
          ForEach(group, (file: HomeAttachment) => {
            GridCol() { this.localAttachment(file) }
          }, (file: HomeAttachment) => file.id)
        }.width('100%').constraintSize({maxWidth:260})
      } else {
        this.localAttachment(group[0])
      }
    }, (group: HomeAttachment[]) => JSON.stringify(group.map((file: HomeAttachment) => file.id)))
    ForEach(userAttachmentGroups((message.blocks ?? []).filter((b: ToolBlock) => b.type === 'attachment' || b.type === 'artifact'),
      inputImageEnabled), (group: ToolBlock[]) => {
      if (group.length > 1) {
        GridRow({columns:inputImageColumns(group.length),gutter:6}) {
          ForEach(group, (block: ToolBlock) => {
            GridCol() { this.attachmentLabel(message.messageId,block) }
          })
        }.width('100%').constraintSize({maxWidth:260})
      } else {
        this.attachmentLabel(message.messageId,group[0])
      }
    })
  }

  @Builder
  localAttachment(file: HomeAttachment) {
    if (file.image) {
      Image(file.uri).width(220).constraintSize({maxWidth:'100%'}).height(180).objectFit(ImageFit.Contain)
        .borderRadius(10).id('chat-photo-' + file.id).accessibilityText(file.label)
        .onClick(() => { playTapFeedback('primary'); this.beginFilePresentation(); this.photoUri = file.uri; this.photoOpen = true; })
    } else {
      MessageAttachmentLabel({file:{type:'attachment',name:file.label}})
    }
  }

  @Builder
  modelNotice(change:ModelChange) {
    Column({space:10}) {
      if (this.tipId === change.id) {
        Column() {
          Row({space:10}) {
            Stack() { Image($r('app.media.notice_info_circle')).width(17).height(17).colorFilter(iconTint($r('app.color.history_active'))) }
              .width(28).height(28).borderRadius(14).backgroundColor($r('app.color.history_active_fill')).margin({top:8})
            Text(interfaceText('在对话中途切换模型可能影响回答效果，并增加积分消耗。',this.appLanguage))
              .fontSize(14).lineHeight('20fp').layoutWeight(1).padding({top:10,bottom:10})
            Button({type:ButtonType.Circle,stateEffect:false}) { Image($r('app.media.close')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary'))) }
              .id('detail-model-tip-close').width(48).height(48).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText(interfaceText('关闭',this.appLanguage)).onClick(() => { this.tipId = ''; })
          }.id('detail-model-tip').width('100%').alignItems(VerticalAlign.Top).padding({left:14,right:4,top:6,bottom:14})
            .backgroundColor($r('app.color.surface')).border({width:1,color:$r('app.color.border'),radius:12})
          Stack({alignContent:Alignment.Top}) {
            Column() {}.width(10).height(10).backgroundColor($r('app.color.surface'))
              .border({width:{right:1,bottom:1},color:$r('app.color.border')}).rotate({angle:45}).offset({y:-5})
          }.width(16).height(7).clip(true).margin({top:-1})
        }.width('100%')
      }
      Row({space:8}) {
        Divider().width(28).color($r('app.color.border'))
        Text(interfaceText('模型已从 %1$s 更改为 %2$s',this.appLanguage).replace(/%[12]\$s/g,(key:string) => key === '%1$s' ? change.previous.name : change.next.name))
          .fontSize(12).lineHeight('16fp').flexShrink(1).textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
        ModelChangeInfoButton({
          hint: interfaceText('切换模型可能使上下文缓存失效，增加积分消耗；上下文容量变化时，历史信息可能被压缩，影响回答效果。', this.appLanguage)
        })
        Divider().width(28).color($r('app.color.border'))
      }.width('100%').constraintSize({minHeight:28}).justifyContent(FlexAlign.Center)
    }.width('100%')
  }

  private partInsets(index:number):DesktopPartInsets {
    return desktopPartInsets(this.rows,this.messages,index,this.stoppedFooter?.extra ? this.stoppedFooter.after : '');
  }

  @Builder
  transcriptPart(part:TimelinePart,index:number) {
    if (part.modelChange) { this.modelNotice(part.modelChange) }
    else if (part.reference) {
      Column({space:10}) {
        Text(this.messages[this.rows[index].source].preview || interfaceText('正文待加载',this.appLanguage))
          .fontSize(17).lineHeight(24).fontColor($r('app.color.conversation_text'))
        CloudMessageReference({read:() => this.readReference(this.messages[this.rows[index].source])})
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (part.processTitle !== undefined || part.activityTitle !== undefined) {
      ActivityRowLabel({title:this.rows[index].processTitle ?? this.rows[index].activityTitle ?? '',
        toolName:this.rows[index].activityTool ?? '',failed:!!this.rows[index].activityError,
        expanded:this.expandedProcesses.includes(part.key)})
        .accessibilityGroup(true)
        .accessibilityDescription(interfaceText(this.expandedProcesses.includes(part.key) ? '已展开' : '已收起',this.appLanguage))
        .onClick(() => {
          playTapFeedback();
          this.preservingExpansion = true;
          this.expandedProcesses = this.expandedProcesses.includes(part.key) ?
            this.expandedProcesses.filter(k => k !== part.key) : this.expandedProcesses.concat([part.key]);
          this.project();
        })
    } else if (part.artifacts) {
      ArtifactGroup({ resolveFile:this.resolveFile,files: this.rows[index].artifacts!, reply: this.rows[index].text ?? '', loader: this.loader,
        thumbnailsEnabled:this.thumbnailsEnabled,
        beginPresentation:() => this.beginFilePresentation() })
    } else if (part.thought !== undefined) {
      ThinkingCard({ body: thinkingBody(this.rows[index].thought ?? ''), active: !this.runState.paused && !!this.rows[index].thinkingLive,
        onToggle: () => { this.preservingExpansion = true; } })
    } else if (part.errorText !== undefined) {
      ReplyErrorCard({source:this.rows[index].errorText!,
        historical:historicalError(this.messages,this.rows[index].source,this.rows[index].historical ?? false)})
    } else if (part.notice !== undefined) {
      Row({space:7}) {
        Image(this.rows[index].compaction ? $r('app.media.notice_archive') : $r('app.media.notice_info_circle'))
          .width('14fp').height('14fp').margin({top:'3fp'}).colorFilter(iconTint($r('app.color.process_text')))
        Text(this.rows[index].notice).fontSize(14).lineHeight(20).fontColor($r('app.color.process_text')).layoutWeight(1)
      }.alignItems(VerticalAlign.Top).width('100%')
    } else if (part.attachment) {
      Row() { this.attachmentLabel(this.messages[this.rows[index].source].messageId,this.rows[index].attachment!) }.width('100%')
    } else if (part.call) {
      ToolCallCard({ call: this.displayedCall(this.rows[index].call!), onToggle:() => { this.preservingExpansion = true; } })
    } else if (this.messages[part.source].role === 'user') {
      Row() {
        if (this.userText(this.messages[this.rows[index].source])) {
          this.copyableBubble(this.messages[this.rows[index].source])
        } else { this.bubble(this.messages[this.rows[index].source]) }
      }.width('100%').padding({ left: 44 }).justifyContent(FlexAlign.End)
    } else {
      Column({ space: this.rows[index].plainText !== undefined ? 10 : 6 }) {
        if (this.rows[index].literalBody) {
          Text(this.rows[index].text).fontSize(17).lineHeight(24).letterSpacing(0.5)
            .fontColor($r('app.color.conversation_text'))
        } else if (this.rows[index].unsupported) {
          Row({space:5}) {
            Image($r('app.media.reply_help_square')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
            Text(interfaceText('暂不支持的内容类型',this.appLanguage)).fontSize(14).lineHeight(20).fontColor($r('app.color.secondary'))
          }.alignItems(VerticalAlign.Top)
        } else if (this.rows[index].plainText !== undefined) {
          if (this.rows[index].plainText) {
            Text(this.rows[index].plainText).fontSize(this.rows[index].desktopOnly ? 15.5 : 16)
              .lineHeight(this.rows[index].desktopOnly ? 22 : 24)
              .fontWeight(this.rows[index].desktopOnly ? 600 : 400)
              .fontColor($r('app.color.ink'))
          }
          if (this.rows[index].desktopHint) {
            Row({space:5}) {
              Image($r('app.media.drawer_computer')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
              Text(this.rows[index].desktopHint).fontSize(14).lineHeight(20).fontColor($r('app.color.secondary'))
            }.alignItems(VerticalAlign.Top)
          }
        } else if (this.rows[index].text !== '') {
          ReplyMarkdown({reveal:this.tail.reveal,onScrollTouch:this.onScrollTouch, fileNames:this.rows[index].displayedFileNames || [], openFile:(path:string) => this.openLinkedFile(this.messages[this.rows[index].source].messageId,path),
            source: this.rows[index].text ?? visibleText(this.messages[this.rows[index].source]) })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
    ForEach(this.rows[index].pending ?? this.rows[index].call?.pending ?? [],(item:ReplyBlockRequest) => {
      CloudMessageReference({autoLoad:true,read:() => this.readBlock(item)})
    },(item:ReplyBlockRequest) => item.key)
  }

  @Builder
  stopNotice() {
    DesktopRunNotice({
      title:interfaceText(this.stopPhase === 'retry' ? '停止结果尚未确认' : '正在停止当前任务',this.appLanguage),
      detail:interfaceText(this.stopPhase === 'retry' ? '可重试停止，输入内容已保留。' : '草稿已保留，请稍候。',this.appLanguage),
      informational:this.stopPhase !== 'retry',
      retryLabel:this.stopPhase === 'retry' && this.allowStopRetry ? interfaceText('重试停止',this.appLanguage) : '',
      retryStop:() => this.retryStop()
    })
  }
  @Builder
  connectionBanner() {
    Row({space:8}) {
      Image(this.runState.informational ? $r('app.media.notice_info_circle') : $r('app.media.reply_alert_circle'))
        .width(16.8).height(16.8).margin({top:2}).accessibilityLevel('no')
        .colorFilter(iconTint(this.runState.informational ? $r('app.color.history_active') : $r('app.color.secondary')))
      Text(interfaceText(this.runState.banner,this.appLanguage)).fontSize(14).lineHeight('20fp').layoutWeight(1)
        .fontColor(this.runState.informational ? $r('app.color.history_active') : $r('app.color.secondary'))
    }.width('100%').alignItems(VerticalAlign.Top).padding({left:16,right:16,top:10,bottom:10})
      .backgroundColor(this.runState.informational ? $r('app.color.history_active_fill') : '#14FF9500')
      .id('detail-connection-banner')
  }
  @Builder
  readRetryNotice() {
    if (!this.rows.length) {
      Column() {
        if (this.readOffline) {
          ReadStateContent({icon:$r('app.media.device_wifi_off'),title:interfaceText('暂时无法加载消息',this.appLanguage),
            message:interfaceText('网络不可用，联网后将自动加载。',this.appLanguage)})
        } else {
          ReadStateContent({icon:$r('app.media.reply_alert_circle'),title:interfaceText('暂时无法加载消息',this.appLanguage),
            message:interfaceText(this.readError,this.appLanguage),controlId:'detail-initial-retry',
            retryLabel:interfaceText('重新加载',this.appLanguage),retryEnabled:!this.readBusy,retry:() => this.retryReading()})
        }
      }.width('100%').constraintSize({minHeight:Math.max(0,this.viewportHeight-20)}).justifyContent(FlexAlign.Center)
    } else {
      Row() {
        Image($r('app.media.reply_alert_circle')).width(14.7).height(14.7).colorFilter(iconTint($r('app.color.history_neutral')))
          .accessibilityLevel('no')
        Text(interfaceText(this.readError,this.appLanguage)).fontSize(14).lineHeight('20fp')
          .fontColor($r('app.color.history_neutral')).flexShrink(1).padding({left:7,right:2,top:8,bottom:8})
        Button({type:ButtonType.Circle,stateEffect:false}) {
          Image($r('app.media.device_refresh')).width(16.8).height(16.8)
            .colorFilter(iconTint(this.readBusy ? $r('app.color.history_neutral') : $r('app.color.ink')))
        }.width(48).height(48).padding(0).backgroundColor(Color.Transparent).id('detail-read-retry')
          .accessibilityText(interfaceText('重新加载',this.appLanguage)).enabled(!this.readBusy).onClick(() => this.retryReading())
      }.padding({left:10}).borderRadius(12).backgroundColor($r('app.color.detail_retry_surface')).margin({bottom:8})
    }
  }

  build() {
    Stack({alignContent:Alignment.Bottom}) {
    if (this.readPlaceholder && !this.rows.length) {
      DesktopDetailPlaceholder({state:this.readPlaceholder,busy:this.refreshingDevice || this.readBusy,retry:()=>this.recheck()}).padding({top:this.navigationInset})
    } else {
    // Extend the scroll viewport through the reading column's side insets so the scrollbar clears the messages.
    Refresh({refreshing:$$this.pullingHistory,builder:refreshIndicator}) {
    Scroll(this.scroller) {
      Column() {
        if (this.runState.banner) { this.connectionBanner() }
        ForEach(this.rows, (part: TimelinePart, index: number) => {
          Column() {
            this.transcriptPart(part,index)
            if (this.rows[index].showActivity && !this.runState.paused && !this.readOffline && !this.stopPhase) {
              ActiveProcessIndicator({label:desktopActivityLabel(this.rows[index],this.appLanguage)})
                .margin({top:ConversationMessageSpacing.responseSectionGap})
            }
            if (this.stoppedFooter && !this.stoppedFooter.extra && this.rows[index].footerSource === this.stoppedFooter.source) {
              this.footer(this.messages[this.stoppedFooter.source],this.stoppedFooter.timestamp || '',this.stoppedFooter.model,
                this.creditsEnabled ? this.stoppedFooter.credits : '',this.partInsets(index).beforeFooter,0,this.stoppedFooter.details)
            } else if (this.rows[index].footerSource !== undefined) {
              this.footer(this.messages[this.rows[index].footerSource!],this.messages[this.rows[index].footerSource!].createdAt || '',
                this.messages[this.rows[index].footerSource!].inputModel?.displayName?.trim() || '',
                this.replyCredits.get(this.messages[this.rows[index].footerSource!].messageId) || '',this.partInsets(index).beforeFooter,0)
            }
          }.id('desktop-timeline-row-'+index).width('100%').alignItems(HorizontalAlign.Start)
            .padding({top:this.partInsets(index).top,bottom:this.partInsets(index).bottom})
          if (this.stoppedFooter?.extra && this.rows[index].key === this.stoppedFooter.after) {
            this.footer(this.messages[this.stoppedFooter.source],this.stoppedFooter.timestamp || '',this.stoppedFooter.model,
              this.creditsEnabled ? this.stoppedFooter.credits : '',0,ConversationMessageSpacing.noticeVertical,this.stoppedFooter.details)
          }
        }, (part: TimelinePart,index:number) => this.sessionId + '/' + index + '/' + part.source + '/' + part.key)
        if (this.stopPhase) {
          this.stopNotice()
        } else if (this.runState.notice) {
          DesktopRunNotice({title:interfaceText(this.runState.notice.title,this.appLanguage),
            detail:interfaceText(this.runState.notice.detail,this.appLanguage)}).id('detail-run-notice')
        } else if (this.controlNotice==='syncOnly' && !this.runState.banner) {
          DesktopRunNotice({title:interfaceText('电脑未开启手机远程控制',this.appLanguage),
            detail:interfaceText('当前仅开启云端同步，草稿已保留。请在电脑端 LobsterAI 点击左下角“连接手机”并开启“允许手机连接此电脑”，或在“设置 → 设备管理”中开启。',this.appLanguage),
            actionId:'detail-control-refresh',retryLabel:this.refreshingDevice ? '' : interfaceText('刷新状态',this.appLanguage),
            retryEnabled:!this.refreshingDevice,retryStop:()=>this.refreshDevice()})
        } else if (this.controlNotice==='unavailable' && !this.runState.banner) {
          DesktopRunNotice({title:interfaceText('当前会话暂不可控制',this.appLanguage),
            detail:interfaceText('草稿已保留，请稍后重试。',this.appLanguage)})
        } else if (!this.runState.paused && !this.readOffline && this.waitingForReply()) {
          ActiveProcessIndicator({waiting:true})
            .margin({top:ConversationMessageSpacing.loadingTop,bottom:ConversationMessageSpacing.loadingBottom})
        }
        if (!this.runState.banner && (this.readOffline ? !this.rows.length : !!this.readError)) { this.readRetryNotice() }
      }.id('desktop-timeline-content').bindContentCover($$this.inputOpen,this.inputViewer())
        .width(`calc(100% - ${2 * ConversationMessageSpacing.desktopSideInset}vp)`).constraintSize({ maxWidth: 720 })
        .padding({ top: this.navigationInset + 12, bottom: 8 })
      .onAreaChange((_old: Area, area: Area) => this.contentChanged(Number(area.height)))
    }.width('100%').height('100%').align(Alignment.Top)
      .bindContentCover($$this.photoOpen,this.photoViewer())
      .scrollBar(this.settling ? BarState.Off : BarState.Auto)
      .onAreaChange((_,area) => this.viewportChanged(Number(area.height)))
      .onDidScroll(() => { this.tail.reveal.layoutChanged(); this.updateBottom(); })
      .onWillScroll((_x: number, y: number, _state: ScrollState, source: ScrollSource) => this.trackScroll(y,source))
      .onScrollStop(() => this.scrollSettled())
      .onReachEnd(() => { if (!this.userScrolling && !this.historyAnchor) { this.followTail = true; this.showBottom = false; } })
    }.width(`calc(100% + ${2 * ConversationMessageSpacing.desktopSideInset}vp)`).height('100%')
      .accessibilityLevel(this.settling ? 'no-hide-descendants' : 'auto')
      .pullToRefresh(this.pullingHistory || (this.earlier && this.historyEnabled && !this.readOffline && !this.readBusy))
      .onRefreshing(() => this.pullHistory())
    if (this.settling) {
      ConversationLoadingCurtain({cached:this.cached})
    } else if (this.showBottom) {
      ConversationBottomButton({onReturn:() => {
        this.historyAnchor = '';
        this.preservingExpansion = false;
        this.followTail = true; this.showBottom = false; this.scroller.scrollEdge(Edge.Bottom,{velocity:1600});
      }})
    }
    }
    }.width('100%').height('100%')
      .bindContentCover($$this.sharing,this.shareScreen(),{onWillDismiss:() => { this.shareBackRequest++; }})
  }
}
