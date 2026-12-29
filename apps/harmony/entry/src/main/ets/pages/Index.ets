import { glassPanel, glassBackFace, navigationBackdrop, navigationHeight } from '../components/GlassSurface';
import { scheduleConnection, ScheduleDestination } from '../model/DesktopScheduleAccess';
import { discoveryRead } from '../model/RemoteDiscovery';
import { terminalRunStatuses } from '../model/DesktopRunPresentation';
import { analytics } from '../model/AppAnalytics';
import { DetailPlaceholder, emptyDetail, detailControlNotice, recoverDetail } from '../model/DesktopDetailState';
import { DesktopOfflineStatus } from '../components/DesktopDetailState';
import { HomeLocation } from '../model/HomeLocation';
import { CameraDraftOwner } from '../model/CameraDraft';
import { feedbackDiagnostics } from '../model/FeedbackDiagnostics';
import { ConversationMessageSpacing } from '../model/ConversationMessageSpacing';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { RemoteDesktopStream } from '../model/RemoteDesktopStream';
import { DesktopSyncDisplay } from '../model/DesktopSyncDisplay';
import { RemoteHint } from '../model/RemoteRealtime';
import { NoticeDialog } from '../components/NoticeDialog';
import { iconTint } from '../components/IconTint';
import { SheetIconButton, sheetHandle } from '../components/SheetIconButton';
import { drawerMenuFace } from '../components/DrawerMenuFace';
import { SystemBarLayer } from '../model/AppTheme';
import { ConversationMoreButton } from '../components/ConversationMoreButton';
import { connection as deviceNetwork } from '@kit.NetworkKit';
import { deletionUnavailable, deleteRemoteSession, deletionStopsRun, DeletionCapabilities } from '../model/SessionDeletion';
import { desktopCreditsEnabled } from '../model/DesktopTurnCredits';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { SessionDeleteConfirmation } from '../components/SessionActions';
import { BusinessError } from '@kit.BasicServicesKit';
import { CloudPendingInput } from '../model/CloudPendingInput';
import { CloudDetailContent,CloudTaskParams } from '../components/CloudDetailContent';
import { CloudModelSheet } from '../components/CloudModelSheet';
import { CloudDraftUploads,CloudInputAsset,validateCloudFiles } from '../model/CloudUploads';
import { cloudLocalFiles,uploadCloudInputs } from '../model/CloudInputUpload';
import { CloudRunNotice } from '../components/CloudRunNotice';
import { RunNotice,cloudFailureNotice,CloudAccess,cloudAccess } from '../model/CloudTasks';
import { cloudModelRows,CloudModelChoice } from '../model/CloudModels';
import { cloudAdmissionChanged,cloudModelChanged,cloudSubmitMessage } from '../model/CloudFailure';
import { cloudPermitted,CreationOptions,creationOptions } from '../model/CloudCreation';
import { cloudRead,CloudReadFailure,turnRejected } from '../model/CloudRequest';
import { recoverCloudWrites,activeCloudWrites,cloudCommandJournal,cloudTurnJournal } from '../model/CloudCommandStore';
import { createTurn,resolveFollowTurn } from '../model/CloudFollowTurn';
import { interfaceText } from '../model/InterfaceText';
import { RemoteSessionReadSync } from '../model/RemoteSessionReadSync';
import { sessionReadPost } from '../model/RemoteSessionReads';
import { SessionFact, SessionReadProof, LoadedBlock, displayedReply, RemoteReadReceipt, readReceipt } from '../model/SessionUnread';
import { updateTaskNotification } from '../model/SessionNotification';
import { common } from '@kit.AbilityKit';
import { notificationManager } from '@kit.NotificationKit';
import { RemoteBackgroundSync } from '../model/RemoteBackgroundSync';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { workspaceTeamId } from '../model/Workspace';
import { readGift, claimGift, Gift, GiftError, showsHomeGift } from '../model/DailyCheckIn';
import { HomePromotions } from '../components/HomePromotions';
import { HomeGiftBanner } from '../components/HomeGiftBanner';
import { currentGiftLogin, giftRequest } from '../model/DailyCheckInRequest';
import { ConversationDecisions } from '../components/ConversationDecisions';
import { artifactDetailPath, resolveRemoteArtifact, remoteArtifactFile } from '../model/Artifacts';
import { uploadInputs } from '../model/RemoteInputUpload';
import { cachedModelRequiringConfirmation, effectiveSessionModel, recordModelChange, ModelChanges, ModelIdentity, SubmittedModel, modelSynced } from '../model/SessionModelSelection';
import { InputBaseline,InputVersionConflict,inputAdvanced,inputRetryDelays,inputSendTimeout,inputVersionCode,
  inputVersionReason,submittedInput } from '../model/RemoteContinue';
import { InputCaps,InputServerCaps,detailModelNotice,supportsInputAttachments,ModelSelectionUnavailable,PendingText,HomeSelection,ModelChoice,restoreHomeModel,AttachmentSubmission,confirmedDraftIds,canCreate,canContinue,commandErrorMessage,parseSend,prepareText } from '../model/RemoteContinue';
import { recoverDesktopSend, UnsentCommand } from '../model/DesktopSendRecovery';
import { DesktopOutgoingTurn } from '../model/DesktopOutgoingTurn';
import { SettingsRejected,SettingsModel,settingsModels,selectableModels } from '../model/AgentSettings';
import { systemDateTime } from '@kit.BasicServicesKit';
import { PermissionSheet } from '../components/PermissionSheet';
import { desktopPermissionDefault,permissionAvailable,permissionNames,permissionValues,changePermission,reflectsPermissionChange } from '../model/SessionPermission';
import { StopTarget,canStop,stopRun,stopReceipt } from '../model/RemoteStop';
import { ConversationTitle } from '../components/ConversationTitle';
import { preferences } from '@kit.ArkData';
import { settingsConversation } from '../model/AgentSettingsConversation';
import { desktopConnection,settingsRequest } from '../model/AgentSettingsRequest';
import { HomeAgentChooser } from '../components/HomeAgentChooser';
import { HomeAgentHeader } from '../components/HomeAgentHeader';
import { customHomeAgent, homeAgentRestriction, composerAgent,ComposerAgent,conversationAvatar } from '../model/DrawerAgents';
import { AgentDirectory, CatalogAgent, canSelectAgent, catalogLabel, loadAgentDirectory, usableAgent } from '../model/AgentCatalog';
import { ConversationCache, cacheGeneration } from '../model/ConversationCache';
import { readMessageDetail, retainMessageDetails, createdSnapshotReady, HistoryPage, SessionCatalogRead, missingFromCatalogWindow, isUnfinishedCache, isNewerHistory, detailHasStreaming, detailRefreshInterval, statusLabel, PartialHistory, HistoryBaselineRequired, provisionalMessages, mergeLiveHistory, needsActivityHistory, prependHistory } from '../model/RemoteHistory';
import { historyRequest, readDesktopHistory, SessionReadUnavailable, HistoryReadFailure, BusinessReadUnauthorized } from '../model/RemoteHistoryRequest';
import { SnapshotRateLimit, SnapshotReadRetry } from '../model/RemoteReadRetry';
import { downloadInputFile, InputConnection } from '../model/RemoteInputFile';
import { ToolBlock, ToolState } from '../model/ToolCalls';
import { ConversationDrafts } from '../model/ConversationDrafts';
import { ConversationStores } from '../model/ConversationStores';
import { util } from '@kit.ArkTS';
import { Desktop, deviceStatus,deviceName, openable, readable, syncOnly } from '../model/DesktopCatalog';
import { readDesktopCatalog, requestAccess, DesktopApproval, DesktopSnapshot } from '../model/RemoteDesktopPages';
import { CompactConfirmationDialog } from '../components/CompactConfirmationDialog';
import { SessionHistory } from '../components/SessionHistory';
import { DeviceSetup } from '../components/DeviceSetup';
import { TaskSearch } from '../components/TaskSearch';
import { SessionFiles } from '../components/SessionFiles';
import { ArtifactPage, ArtifactPages, localArtifactPages, ReadArtifactPage } from '../model/ArtifactPages';
import { remoteArtifactPages } from '../model/RemoteArtifactPages';
import { ArtifactHistory, compareRevision, sessionArtifacts } from '../model/ArtifactHistory';
import { Artifact } from '../model/Artifacts';
import { archiveSample, downloadOriginal, httpOriginal, sampleOriginal } from '../model/ArtifactDownload';
import { previewEvents } from '../model/PreviewReply';
import { ReplyStream, ReplyPayload } from '../model/ReplyStream';
import { localPreview } from '../auth/LocalPreview';
import { ConversationTimeline } from '../components/ConversationTimeline';
import { ConversationMessage, LocalConversation, conversationPageMaxWidth } from '../model/Conversation';
import { HomeAttachment } from '../model/HomeAttachment';
import { RemoteDraftFiles } from '../model/RemoteDraftFiles';
import { accountService } from '../auth/provider';
import { HomeDesktopStatusBanner } from '../components/HomeDesktopStatusBanner';
import { desktopConversationLock,chooseCasePrompt,homeDesktopState,HomeDesktopState } from '../model/HomeDesktopAvailability';
import { HomeComposer, conversationDisclaimer } from '../components/HomeComposer';
import { playTapFeedback } from '../components/CopyFeedback';
import { shouldOpenDrawer } from '../model/DrawerGesture';
import { SessionDrawer } from '../components/SessionDrawer';
import { KeyboardAvoidMode, router } from '@kit.ArkUI';
import { capabilities, HomeCapability, HomeCase } from '../model/HomeCatalog';
import { caseInset, caseLargeOnly, caseSheetWidth, caseTabsFit, largeCaseText } from '../model/HomeCaseLayout';

interface BackgroundReadTarget { id:string; deviceId:string; previousRun?:string; expectedRun?:string }

interface FileSheetSession {
  key: number;
  session: string;
  read: ReadArtifactPage;
  pages: ArtifactPages;
}

@Entry
@Component
struct Index {
  private shellBars = new SystemBarLayer();
  private filesBars = new SystemBarLayer();
  private createModelBars = new SystemBarLayer();
  private agentBars = new SystemBarLayer();
  private locationBars = new SystemBarLayer();
  private casesBars = new SystemBarLayer();
  private deletingBars = new SystemBarLayer();
  private pageCanvas():Resource {
    return this.devicesOpen ? $r('app.color.profile_canvas') : $r('app.color.home_canvas');
  }
  private syncShellBars():void {
    if (this.drawerOpen || this.devicesOpen || this.historyOpen && !this.historyDetail || this.searchOpen && !this.searchDetail) this.cancelResend();
    if (!this.pageVisible) return;
    const surface = this.drawerOpen ? $r('app.color.drawer_canvas') : this.pageCanvas();
    this.shellBars.rootPage(this.host(),surface,this.drawingDrawer);
  }
  @StorageProp('overlayLandscape') private overlayLandscape:boolean = false;
  private locationCanHalfExpand():boolean {
    return !this.overlayLandscape && (this.host()?.config?.fontSizeScale ?? 1) < 1.5;
  }
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @State visibleHeight: number = 720;
  @State composerHeight:number = 108;
  @State questionReplyFocused:boolean = false;
  @State @Watch('syncCameraDrafts') attachments: HomeAttachment[] = [];
  private cameraDrafts = new CameraDraftOwner();
  private desktopDrafts = new RemoteDraftFiles();
  private confirmedCloudInput:string = '';
  private confirmCloudInput(requestId:string):void {
    const task = this.homeCloud[0];
    if (!task?.id || task.initialInput?.requestId !== requestId) return;
    this.confirmedCloudInput = requestId;
    this.syncCameraDrafts();
  }
  private syncCameraDrafts():void {
    if (this.resendPending && this.resendFiles !== this.attachmentKey()) this.cancelResend();
    const items = this.attachments.concat(this.cloudAttachments);
    // Saved copies of the active editor become stale until the next switch.
    if (this.currentId) items.push(...this.homeAttachments);
    this.sessionAttachments.forEach((files,id) => {
      if (id !== this.currentId) items.push(...files);
    });
    this.desktopDrafts.update(items);
    items.push(...(this.outgoingTurn?.user.attachments || []));
    this.homeCloud.forEach(task => {
      if (task.initialInput && task.initialInput.requestId !== this.confirmedCloudInput) items.push(...task.initialInput.attachments);
    });
    if (localPreview) this.sessions.forEach(session => {
      session.messages.forEach(message => items.push(...(message.attachments || [])));
    });
    this.cameraDrafts.update(items);
  }

  @State sessions: LocalConversation[] = [];
  @State currentId: string = '';
  private nextId: number = 0;

  private timers: Map<string, number> = new Map();

  private streaming(): boolean {
    return this.current()?.messages.some((message: ConversationMessage) => message.status === 'streaming') ?? false;
  }

  private updateReply(task: string, value: ConversationMessage): void {
    this.sessions = this.sessions.map((session: LocalConversation): LocalConversation => {
      if (session.id !== task) { return session; }
      const found = session.messages.some((row: ConversationMessage) => row.messageId === value.messageId);
      const messages = found ? session.messages.map((row: ConversationMessage) =>
        row.messageId === value.messageId ? value : row) : session.messages.concat([value]);
      const next: LocalConversation = {
        id: session.id, title: session.title, isForked:session.isForked, messages: messages, tools: session.tools,
        deviceId: session.deviceId, deviceName: session.deviceName,
        agentIcon:session.agentIcon,runId:value.runId,agentId: session.agentId, agentName: session.agentName
      };
      next.updatedAt = new Date().toISOString();
      next.runStatus = value.status === 'streaming' ? 'running' : value.status;
      return next;
    });
  }

  private finishTimer(task: string): void {
    const timer = this.timers.get(task);
    if (timer !== undefined) { clearInterval(timer); this.timers.delete(task); }
  }

  private async loadInput(session:string, message:string, block:ToolBlock): Promise<string> {
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!connection) { throw new Error('远程登录已失效，请刷新电脑列表'); }
    return downloadInputFile(this.getUIContext().getHostContext()!,connection,session,message,block);
  }

  private artifactSessionReady(session:string):boolean {
    return this.liveControl?.session === session && !this.liveStale && !this.messageReadFailed &&
      this.currentId === session && this.pageVisible;
  }

  private async resolveArtifact(file:Artifact,session:string):Promise<Artifact> {
    if (!this.remoteIds.has(session) && localPreview) return file;
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const generation = cacheGeneration();
    const current = ():boolean => this.artifactSessionReady(session) && generation === cacheGeneration() &&
      this.remoteIds.has(session) && conn === AppStorage.get<InputConnection>('remoteInputConnection') &&
      !!conn && this.historyScope === JSON.stringify([conn.origin,conn.owner]);
    if (!conn || !current()) throw new Error('会话已切换，请重试');
    const raw = await settingsRequest(conn,current)(artifactDetailPath(session,file));
    if (!current()) throw new Error('会话已切换，请重试');
    return resolveRemoteArtifact(raw,session,file);
  }
  private async loadArtifact(f: Artifact, progress: (n: number) => void, session: string): Promise<string> {
    if (this.remoteIds.has(session)) {
      const conn = AppStorage.get<InputConnection>('remoteInputConnection');
      if (!conn || !f.artifactId || !f.artifactVersion) { throw new Error('缺少文件版本'); }
      const generation = cacheGeneration();
      const current = ():boolean => this.pageVisible && this.currentId === session && generation === cacheGeneration() &&
        conn === AppStorage.get<InputConnection>('remoteInputConnection') && this.historyScope === JSON.stringify([conn.origin,conn.owner]) && this.remoteIds.has(session);
      const raw = await settingsRequest(conn,current)('/api/remote/v1/sessions/'+encodeURIComponent(session)+'/artifacts/'+
        encodeURIComponent(f.artifactId)+'?version='+encodeURIComponent(f.artifactVersion));
      const selected = remoteArtifactFile(raw,session,f);
      const source = httpOriginal({environment:conn.origin,owner:conn.owner,session,id:f.artifactId,version:f.artifactVersion,
        representation:selected.representation,name:selected.name!,mime:selected.mimeType!,size:Number(selected.sizeBytes),sha256:selected.sha256!},
        conn.origin,conn.headers);
      const path = await downloadOriginal(this.getUIContext().getHostContext()!,source,n => { if (current()) { progress(n); } });
      if (!current()) { throw new Error('会话已切换，请重试'); }
      return path;
    }
    if (localPreview && AppStorage.get<boolean>('originalDownloadSample') && session === 'sample-download' &&
      f.artifactId === 'sample-archive' && f.artifactVersion === '1') {
      const source = httpOriginal(archiveSample(), 'http://127.0.0.1:18741', {});
      return downloadOriginal(this.getUIContext().getHostContext()!, source, progress);
    }
    const website = f.artifactId === 'sample-site' && f.representation === 'preview-bundle';
    const document = f.artifactId === 'sample-tasks' && (f.artifactVersion === '1' || f.artifactVersion === '2');
    if (!localPreview || !(document || website && f.artifactVersion === '1')) { throw new Error('No artifact source'); }
    const ctx = this.getUIContext().getHostContext()!;
    return downloadOriginal(ctx, sampleOriginal(ctx, session, website, f.artifactVersion), progress);
  }

  private playReply(task: string): void {
    const events = previewEvents(task, String(++this.nextId), localPreview && this.draft.trim() === '仅预览副本');
    const stream = new ReplyStream(task);
    const advance = (): void => {
      if (!stream.apply(events[stream.seq]) || !stream.message) { this.finishTimer(task); return; }
      const row: ReplyPayload = stream.message;
      this.updateReply(task, { messageId: row.messageId, createdAt:row.createdAt, runId: row.runId, role: 'assistant', status: row.status, ordinal:row.ordinal,displayOrdinal:row.displayOrdinal,preview:row.preview,contentState:row.contentState,contentUnavailableReason:row.contentUnavailableReason,blocks: row.blocks, text: row.text });
      if (stream.seq === events.length) { this.finishTimer(task); }
    };
    advance();
    this.timers.set(task, setInterval(advance, 550));
  }

  @State detailModels:SettingsModel[] = [];
  @State detailSupportsModels:boolean = false;
  @State detailChoice:ModelChoice = {ref:'',version:'',thinking:''};
  @State detailChanges:ModelChanges = {notices:[],pending:''};
  private submittedModel?:SubmittedModel;
  private modelRequest:number = 0;
  @State private detailMetadataLoading:boolean = false;
  @State private detailMetadataNotice:string = '';
  private allowsDetailAttachments?:(device:Desktop)=>boolean;
  private modelErrorDialog?:CustomDialogController;
  private showSubmissionError(message:string,home:boolean = false):void {
    this.modelErrorDialog?.close();
    this.getUIContext().getFocusController().clearFocus();
    const dialogBars = new SystemBarLayer();
    this.modelErrorDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:NoticeDialog({bars:dialogBars,controlId:'model-error',title:this.tr(home ? '任务未提交' : '消息未发送'),message:this.tr(message),confirmLabel:this.tr('知道了')}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,maskColor:$r('app.color.modal_scrim')
    });
    this.modelErrorDialog.open();
  }
  private async loadDetailModels(conn:InputConnection,target:StopTarget):Promise<void> {
    const seq = ++this.modelRequest;
    this.detailMetadataLoading = true;
    this.allowsDetailAttachments = undefined;
    const current = ():boolean => seq === this.modelRequest && this.pageVisible && this.currentId === target.session &&
      this.current()?.deviceId === target.device && conn === AppStorage.get<InputConnection>('remoteInputConnection');
    const request = settingsRequest(conn,current);
    let caps:InputServerCaps|undefined;
    let input:InputCaps|undefined;
    try {
      caps = JSON.parse(await request('/api/remote/v1/capabilities')) as InputServerCaps;
      if (!caps.projectionVersions?.some(v => v >= 2) || !this.findDesktop(target.device)?.capabilities.includes('input_schema_v2')) { throw new Error('UNSUPPORTED'); }
      input = JSON.parse(await request('/api/remote/v1/devices/'+encodeURIComponent(target.device)+'/input-capabilities')) as InputCaps;
      if (!input.inputSchemaVersions?.includes(2) || !input.features?.modelSelection || !input.features.textInput || !input.purposes?.send_message?.supported) {
        throw new Error('UNSUPPORTED');
      }
      if (!current()) return;
      // Attachment support is independent of whether the model catalog can be read.
      const serverCaps = caps;
      const inputCaps = input;
      this.allowsDetailAttachments = (device:Desktop):boolean => current() && device.deviceId === target.device &&
        supportsInputAttachments(serverCaps,inputCaps,device);
      let rows:SettingsModel[];
      try {
        rows = await settingsModels(request,target.device);
      } catch (error) {
        if (!current()) return;
        if (error instanceof SettingsRejected && (error.httpStatus === 401 || error.httpStatus === 403 || error.code === 47002)) {
          this.allowsDetailAttachments = undefined;
          throw error as Error;
        }
        rows = selectableModels(input.models as SettingsModel[]);
      }
      if (current()) { this.detailModels = rows; this.detailSupportsModels = true; this.detailMetadataNotice = ''; }
    } catch (_) {
      if (current()) {
        this.detailModels = [];
        this.detailSupportsModels = false;
        this.detailMetadataNotice = detailModelNotice(caps,this.findDesktop(target.device),input);
      }
    } finally { if (seq === this.modelRequest) this.detailMetadataLoading = false; }
  }
  private detailInputNotice():string {
    const target = this.liveControl;
    if (!target || target.session !== this.currentId || !this.remoteIds.has(target.session) ||
        this.awaitingCreatedSnapshot === target.session || this.hideDesktopComposer() || this.sendingText || this.pendingText) return '';
    const device = this.findDesktop(target.device);
    if (device && syncOnly(device)) {
      if (this.detailControlState() === 'syncOnly') return '';
      return this.catalogBusy ? '检查中…' : '电脑未开启手机远程控制（仅云端同步）· 点击刷新';
    }
    if (this.detailSupportsModels) return '';
    return this.detailMetadataLoading ? '正在同步模型能力…' : this.detailMetadataNotice;
  }
  private refreshDetailInput():void {
    const target = this.liveControl;
    if (!target || target.session !== this.currentId) return;
    const device = this.findDesktop(target.device);
    if (device && syncOnly(device)) {
      if (!this.catalogBusy) this.refreshCatalog();
      return;
    }
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (conn && !this.detailMetadataLoading) this.loadDetailModels(conn,target);
  }
  private checkDetailAttachments():string {
    const device = this.findDesktop(this.current()?.deviceId || '');
    if (device && syncOnly(device)) return '若要发送任务，请在电脑端开启“允许手机连接此电脑”。';
    if (device && this.allowsDetailAttachments?.(device)) return '';
    if (this.detailMetadataLoading || this.readingMessages && !this.liveControl) return '正在读取附件能力，请稍后再试';
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const target = this.liveControl;
    if (conn && target && target.session === this.currentId && target.device === device?.deviceId) {
      this.loadDetailModels(conn,target);
    }
    return '当前电脑暂不支持在会话中发送附件';
  }
  private sessionDefault():SettingsModel | undefined { return effectiveSessionModel(this.liveControl,this.detailModels); }
  private detailIdentity(choice:ModelChoice):ModelIdentity | undefined {
    const control = this.liveControl;
    if (!choice.ref) {
      if (!control?.modelRef) { return undefined; }
      return {ref:control.modelRef,source:control.modelSource || '',name:control.modelName || this.tr('未命名模型')};
    }
    const row = this.detailModels.find(m => m.available && m.modelRef === choice.ref && m.version === choice.version);
    return row ? {ref:row.modelRef,source:row.source,name:row.displayName || this.tr('未命名模型')} : undefined;
  }
  private detailPickerAvailable():boolean {
    const device = this.findDesktop(this.liveControl?.device || '');
    return !!device && !!this.liveControl && this.detailSupportsModels && !syncOnly(device) &&
      (openable(device) || !!this.draft || this.attachments.length > 0);
  }
  private detailChipLabel():string {
    const explicit = this.detailChoice.ref ? this.detailIdentity(this.detailChoice) : undefined;
    const model = explicit || this.detailIdentity({ref:'',version:'',thinking:''});
    return model ? [model.name,explicit ? this.detailChoice.thinking : this.liveControl?.modelThinking].filter(s => !!s).join(' · ') : this.tr('选择模型');
  }
  private cachedModelForSwitch(value:ModelChoice):string {
    if (!this.detailChoice.ref && !this.sessionDefault()) return '';
    const previous = this.detailIdentity(this.detailChoice);
    const next = this.detailIdentity(value);
    if (!previous || !next) return '';
    return cachedModelRequiringConfirmation(this.detailChanges,previous,next,
      this.current()?.messages || [],!!this.beforeMessage)?.name || '';
  }
  private chooseDetail(value:ModelChoice):void {
    if (!this.liveControl || this.liveControl.session !== this.currentId || this.sendingText && !this.pendingText) { return; }
    const previous = this.detailIdentity(this.detailChoice), next = this.detailIdentity(value);
    if (!next) { return; }
    if (previous) {
      this.detailChanges = recordModelChange(this.detailChanges,previous,next,this.current()?.messages || [],util.generateRandomUUID());
    }
    this.detailChoice = value;
    this.submittedModel = undefined;
  }
  private reconcileModel():void {
    if (this.submittedModel && this.liveControl && modelSynced(this.submittedModel,this.liveControl,this.current()?.messages || [])) {
      this.submittedModel = undefined; this.detailChoice = {ref:'',version:'',thinking:''};
    }
  }
  @State liveControl?:StopTarget = undefined;
  @State stopRecords:Map<string,string> = new Map();
  private stopPoll:number = -1;
  @State pageVisible:boolean = false;
  @State private storesReady:boolean = false;
  private readonly stores = new ConversationStores();
  private stopIds:Map<string,string> = new Map();
  private stopKey(t:StopTarget):string { return JSON.stringify([this.historyScope,t.device,t.session,t.run]); }
  private recordStop(key:string,status:string):void {
    const records = new Map(this.stopRecords);
    if (status) { records.set(key,status); } else { records.delete(key); this.stopIds.delete(key); }
    this.stopRecords = records;
  }
  private showRemoteStop():boolean {
    if (!this.remoteIds.has(this.currentId)) { return false; }
    const status = this.liveControl?.status ?? this.current()?.runStatus ?? '';
    return ['queued','running','reconciling','cancelling'].includes(status);
  }
  private stopPhase():string {
    const target = this.liveControl;
    if (!target || target.session !== this.currentId || !this.showRemoteStop()) return '';
    if (target.status === 'cancelling' || this.stopRecords.has(this.stopKey(target))) return 'stopping';
    return target.status === 'reconciling' ? 'retry' : '';
  }
  private stoppedFooterRun():string {
    const row = this.current();
    if (row?.runStatus !== 'cancelled' || !row.runId || this.sendingText || this.pendingText) return '';
    const control = this.liveControl;
    if (control?.run === row.runId && (control.status === 'cancelling' ||
        ['queued','running','reconciling'].includes(control.status) && this.stopRecords.has(this.stopKey(control)))) return '';
    return row.runId;
  }
  private stopAllowed():boolean {
    return this.canStopTarget();
  }
  private canStopTarget(expiredQuestionRun?:string):boolean {
    const target = this.liveControl;
    return this.pickerOnline && !!target && target.session === this.currentId && !this.liveStale && !this.readingMessages && !this.messageReadFailed &&
      !this.catalogError && !this.catalogBusy && !this.stopRecords.has(this.stopKey(target)) &&
      canStop(target,this.findDesktop(target.device),expiredQuestionRun);
  }
  private pollStoppedRun(target:StopTarget):void {
    clearTimeout(this.stopPoll);
    this.stopPoll = setTimeout(():void => {
      if (this.pageVisible && this.currentId === target.session && this.liveControl?.run === target.run) {
        if (this.readingMessages) { this.pollStoppedRun(target); } else { this.refreshStoppedRun(target); }
      }
    },2000);
  }
  private async refreshStoppedRun(target:StopTarget):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!conn) { return; }
    const epoch = this.historyEpoch;
    const key = this.stopKey(target);
    const id = this.stopIds.get(key);
    const current = ():boolean => epoch === this.historyEpoch && this.currentId === target.session &&
      conn === AppStorage.get<InputConnection>('remoteInputConnection');
    try {
      // Share the detail read's deadline. The command receipt can still be checked during a cooldown.
      await this.readLive(target,epoch,2000);
      const live = this.liveControl;
      if (!current() || !live) { return; }
      if (live.run !== target.run || !['queued','running','cancelling','reconciling'].includes(live.status)) {
        this.recordStop(key,''); return;
      }
      if (!id) { return; }
      if (this.stopRecords.get(key) !== 'applied') {
        const raw = await settingsRequest(conn,current)('/api/remote/v1/commands/'+encodeURIComponent(id));
        if (!current() || this.stopIds.get(key) !== id) { return; }
        const receipt = stopReceipt(raw,target,id);
        if (receipt.status === 'rejected' || receipt.status === 'expired') {
          this.recordStop(key,'');
          this.getUIContext().getPromptAction().showToast({message:receipt.error?.message || '当前任务未能停止，请稍后重试'});
          return;
        }
        this.recordStop(key,receipt.status);
      }
      if (live.status === 'reconciling' && this.stopRecords.get(key) === 'applied') {
        this.recordStop(key,''); return;
      }
    } catch (_) { /* Keep the original command while its outcome is unknown. */ }
    if (current() && id && this.stopIds.get(key) === id) { this.pollStoppedRun(target); }
  }
  private async stopRemote(expiredQuestionRun?:string):Promise<void> {
    const target = this.liveControl;
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!conn || !target || !this.canStopTarget(expiredQuestionRun)) { return; }
    if (expiredQuestionRun && target.run !== expiredQuestionRun) { return; }
    const key = this.stopKey(target);
    const id = util.generateRandomUUID();
    const stop = analytics.begin('remote_command',{'operation':'stop','command_id':id,'command_type':'cancel_run'});
    this.stopIds.set(key,id);
    this.recordStop(key,'submitting');
    const same = ():boolean => conn === AppStorage.get<InputConnection>('remoteInputConnection') && this.stopIds.get(key) === id;
    const visible = ():boolean => this.pageVisible && same() && this.currentId === target.session && this.liveControl?.run === target.run;
    try {
      const result = await stopRun(settingsRequest(conn,same),target,id,same,
        () => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),ms => new Promise<void>(resolve => setTimeout(resolve,ms)));
      stop.command(result.status,id);
      if (!same()) { return; }
      if (result.status === 'rejected' || result.status === 'expired') {
        throw new Error(result.error?.message || '当前任务未能停止，请稍后重试');
      }
      this.recordStop(key,result.status);
      if (visible()) { this.pollStoppedRun(target); }
    } catch (e) {
      stop.failure(e as Error);
      if (visible()) {
        this.getUIContext().getPromptAction().showToast({message:(e as Error).message});
        this.pollStoppedRun(target);
      }
      if (same()) { this.recordStop(key,''); }
    }
  }
  private stopReply(): void {
    if (this.remoteIds.has(this.currentId)) { this.stopRemote(); return; }
    this.finishTimer(this.currentId);
    const row = this.current()?.messages.find((msg: ConversationMessage) => msg.status === 'streaming');
    if (row) {
      this.updateReply(this.currentId, { messageId: row.messageId, createdAt:row.createdAt, runId: row.runId, role: row.role,
        ordinal:row.ordinal,displayOrdinal:row.displayOrdinal,preview:row.preview,contentState:row.contentState,contentUnavailableReason:row.contentUnavailableReason,blocks: row.blocks, text: row.text, status: 'cancelled' });
    }
  }

  aboutToDisappear(): void {
    this.cameraDrafts.close();
    this.desktopDrafts.close();
    settingsConversation.clear();
    this.stopRealtime();
    this.stopPickerMonitor(); clearTimeout(this.statusHighlightTimer); clearTimeout(this.pickerThrottleTimer); this.pickerThrottled = false;
    this.resetDesktopAccess();
    this.discardHomeUploads();
    this.stopBackground(); clearTimeout(this.catalogTimer); this.catalogEpoch++;
    this.host().getApplicationContext().eventHub.off('lobsterForeground',this.appForeground);
    this.host().getApplicationContext().eventHub.off('cloudTaskRetired',this.onCloudRetired);
    this.host().getApplicationContext().eventHub.off('lobsterBackground',this.appBackground);
    clearTimeout(this.awardTimer); this.awardCredits = ''; this.awardFailed = false; clearInterval(this.giftTimer); this.giftEpoch++;
    this.leaveTextSend(); clearTimeout(this.stopPoll); this.stopRecords = new Map(); this.stopIds.clear();
    this.historyEpoch++; this.catalogEpoch++; this.agentEpoch++; this.desktopEpoch++;
    this.flushDraft();
    this.configureReadSync(undefined);
    this.draftAccountRequest++;
    this.stores.close();
    this.snapshotStore = undefined;
    this.draftStore = undefined;
    this.timers.forEach((timer: number) => { clearInterval(timer); });
    this.timers.clear();
    this.closeFiles();
  }

  private current(): LocalConversation | undefined {
    return this.sessions.find((session: LocalConversation) => session.id === this.currentId);
  }

  private removeLocalSession(id: string): void {
    if (!localPreview || this.historyScope || this.remoteIds.has(id) || !this.sessions.some(s => s.id === id)) { return; }
    this.finishTimer(id);
    this.versionsBySession.delete(id);
    if (this.currentId === id) this.leaveUnavailableDetail(false);
    this.getUIContext().getPromptAction().showToast({message:this.tr('任务已删除')});
    if (this.searchOrigin === id) { this.searchOrigin = ''; }
    this.writeDraft(id,'');
    this.sessions = this.sessions.filter((item: LocalConversation) => item.id !== id);
  }

  private snapshotStore?: ConversationCache;
  private displayedGeneration:number = cacheGeneration();
  private async expandReference(id:string,reference:ConversationMessage):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const device = this.current()?.deviceId;
    const epoch = this.historyEpoch, generation = cacheGeneration();
    const current = ():boolean => this.pageVisible && this.inForeground && id === this.currentId &&
      epoch === this.historyEpoch && generation === cacheGeneration() && device === this.current()?.deviceId &&
      conn === AppStorage.get<InputConnection>('remoteInputConnection');
    if (!conn || !device || !current()) throw new Error('会话已切换');
    const detail = await readMessageDetail(async (path:string):Promise<string> => {
      if (!current()) throw new Error('会话已切换');
      return historyRequest(conn)(path);
    },id,reference);
    if (!current()) return;
    const session = this.current()!;
    const existing = session.messages.find(row => row.messageId === reference.messageId);
    if (existing?.type !== 'reference' || existing.revision !== reference.revision) return;
    if (!detail.message) {
      this.getUIContext().getPromptAction().showToast({message:this.tr('消息已从电脑删除，请刷新会话')});
      return;
    }
    const messages = session.messages.map(row => row.messageId === reference.messageId ? detail.message! : row);
    const tools = new Map<string,ToolState>();
    for (const t of session.tools ?? []) tools.set(t.toolCallId,t);
    for (const t of detail.tools) tools.set(t.toolCallId,t);
    this.showHistory(id,{messages,tools:Array.from(tools.values()),before:this.beforeMessage},false);
  }
  private showHistory(id:string,page:HistoryPage,before:boolean):void {
    if (!before && page.sequence && page.fact) {
      this.readProof = {fact:page.fact,sequence:page.sequence};
      this.readScope = this.historyScope;
      this.readGeneration = cacheGeneration();
      this.readSerial++;
    }
    this.sessions = this.sessions.map((s:LocalConversation):LocalConversation => {
      if (s.id !== id) { return s; }
      const expanded = before ? undefined : retainMessageDetails(page,s);
      const knownTools = s.tools ?? [];
      const messages = before ? prependHistory(page.messages,s.messages) : expanded!.items;
      const tools = before ? page.tools.filter(t => !knownTools.some(k => k.toolCallId === t.toolCallId)).concat(knownTools) : expanded!.tools!;
      const fact = !before ? page.fact : undefined;
      return {id:s.id,controlVersion:fact?.controlVersion ?? s.controlVersion,deletionGuard:s.deletionGuard,title:s.title,isForked:s.isForked,deviceId:s.deviceId,deviceName:s.deviceName,preview:s.preview,deviceHostName:s.deviceHostName,statusLabel:fact ? statusLabel(fact) : s.statusLabel,agentIcon:s.agentIcon,runFinishedAt:fact?.run?.finishedAt ?? s.runFinishedAt,runStatusVersion:fact?.run?.statusVersion ?? s.runStatusVersion,agentVersion:s.agentVersion,agentState:s.agentState,agentKind:s.agentKind,runId:!before && page.control ? page.control.run : s.runId,agentId:s.agentId,agentName:s.agentName,
        updatedAt:s.updatedAt,runStatus:!before && page.control ? page.control.status : s.runStatus,messages,tools};
    });
    const pending = this.pendingText;
    if (pending && pending.session === id && this.currentId === id && this.current()?.deviceId === pending.device &&
        page.messages.some(row => row.role === 'user' && row.type !== 'reference' && row.commandId === pending.id)) {
      this.releaseSubmittedFiles(confirmedDraftIds(pending,pending.id,'',true));
    }
    const turn = this.outgoingTurn;
    if (turn?.session === id && turn.scope === this.historyScope && !this.sendingText && !this.pendingText &&
        turn.canRetire(this.current()?.messages || [])) this.outgoingTurn = undefined;
  }
  private historyEpoch: number = 0;
  @State syncingHistory:boolean = false;
  @State historySyncFailed:boolean = false;
  private catalogEpoch: number = 0;
  private historyScope: string = '';
  private unreadConfigured:boolean = false;
  private createdSession:string = '';
  private awaitingCreatedSnapshot:string = '';
  private remoteIds: Set<string> = new Set();
  private olderCursors: Set<string> = new Set();
  @State beforeMessage: string = '';
  @State readingMessages: boolean = false;
  @State messageReadFailed: boolean = false;

  @State unreadDone:string[] = [];
  @State unreadFailed:string[] = [];
  @State private inForeground:boolean = true;
  private backgroundSync?:RemoteBackgroundSync;
  @State private overlaySession:string = '';
  @State private detailMenuVisible:boolean = false;
  @State private composerReadBlocked:boolean = false;
  @State private readSerial:number = 0;
  private readProof?:SessionReadProof;
  private readScope:string = '';
  private readGeneration:number = -1;
  private readSequences:Map<string,string> = new Map();
  private visibleRead(session:string):number {
    const serial = this.readSerial;
    const fact = this.readProof?.fact;
    if (!fact || fact.sessionId !== session || this.currentId !== session || !this.remoteIds.has(session) ||
        !this.inForeground || !this.pageVisible || this.readingMessages || this.drawerOpen || this.progress !== 0 ||
        this.devicesOpen || this.historyOpen || this.searchOpen || this.homeCloud.length && !this.searchDetail || this.filesOpen ||
        this.locationOpen || this.agentSheet || this.detailMenuVisible || this.composerReadBlocked || this.deleting || this.overlaySession === session ||
        this.sendingText || this.pendingText || (!this.unreadDone.includes(session) && !this.unreadFailed.includes(session))) return 0;
    return serial;
  }
  private acknowledgeRead(session:string,serial:number,messages:ConversationMessage[],loaded:LoadedBlock):void {
    const proof = this.readProof;
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!proof || !serial || !conn || this.visibleRead(session) !== serial || this.readScope !== this.historyScope ||
        this.historyScope !== JSON.stringify([conn.origin,conn.owner]) || this.readGeneration !== cacheGeneration()) return;
    const current = this.current(), fact = proof.fact;
    if (!current || current.deviceId !== fact.deviceId || (current.runId || '') !== (fact.run?.runId || '') ||
        (current.runStatus || '') !== (fact.run?.status || '') ||
        (current.controlVersion && current.controlVersion !== fact.controlVersion) ||
        (fact.run && current.runStatusVersion && current.runStatusVersion !== fact.run.statusVersion) ||
        !!this.partialHistory !== !!proof.partialReply ||
        compareRevision(proof.sequence,this.readSequences.get(session) || '0') < 0 ||
        !displayedReply(fact,proof.sequence,messages,loaded,proof.partialReply)) return;
    try {
      if (this.restrictedReads.has(fact.deviceId)) return;
      if (this.snapshotStore?.observe(this.historyScope,[fact],undefined,'',true,conn.supportsSessionReads === true)) {
        this.refreshUnread();
        const entry = this.snapshotStore.readEntry(this.historyScope,session);
        const receipt = entry?.pendingRead ? readReceipt(entry) : undefined;
        if (receipt) this.readSync?.upload(receipt);
      }
    } catch (_) { /* Keep unread until a subsequent visible frame. */ }
  }
  private catalogTimer:number = -1;
  private permissionAsked:boolean = false;
  private host():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private refreshUnread(permissionResult:boolean = false):void {
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!connection || this.historyScope !== JSON.stringify([connection.origin,connection.owner])) {
      this.unreadDone = []; this.unreadFailed = [];
      updateTaskNotification(this.host(),0);
      return;
    }
    try {
      this.unreadDone = this.snapshotStore?.unread(this.historyScope,'done') ?? [];
      this.unreadFailed = this.snapshotStore?.unread(this.historyScope,'failed') ?? [];
    } catch (_) { this.unreadDone = []; this.unreadFailed = []; }
    updateTaskNotification(this.host(),this.unreadDone.length,connection,
      permissionResult ? 'permission_result' : this.inForeground ? 'foreground_unread' : 'background_unread');
    if (this.unreadDone.length) this.requestNotificationAccess();
  }
  private async requestNotificationAccess():Promise<void> {
    if (this.permissionAsked || !this.inForeground || !this.pageVisible || !this.historyScope || localPreview) return;
    const scope = this.historyScope;
    this.permissionAsked = true;
    try {
      const store = preferences.getPreferencesSync(this.host(),{name:'task_notifications'});
      if (store.getSync('permission_requested',false) === true) return;
      if (await notificationManager.isNotificationEnabled()) return;
      if (!this.inForeground || !this.pageVisible || scope !== this.historyScope) { this.permissionAsked = false; return; }
      store.putSync('permission_requested',true);
      try { await store.flush(); }
      catch (_) {
        store.putSync('permission_requested',false);
        this.permissionAsked = false;
        return;
      }
      if (!this.inForeground || !this.pageVisible || scope !== this.historyScope) {
        store.putSync('permission_requested',false);
        this.permissionAsked = false;
        await store.flush();
        return;
      }
      // Once shown, a denial must not trigger another prompt.
      try { await notificationManager.requestEnableNotification(this.host()); } catch (_) { return; }
      if (scope === this.historyScope) this.refreshUnread(true);
    } catch (_) { this.permissionAsked = false; }
  }
  private readSync?:RemoteSessionReadSync;
  private readConnection?:InputConnection;
  private reconciliationVersion:number = 0;
  private restrictedReads:Set<string> = new Set();
  private revokeReadAccess(ids:string[]):void {
    if (!ids.length) return;
    ids.forEach(id => this.restrictedReads.add(id));
    try {
      if (this.snapshotStore?.forgetDeviceReads(this.historyScope,ids)) this.refreshUnread();
    } catch (_) { /* Block stale reads in memory even if storage cannot be cleared. */ }
  }
  private configureReadSync(conn?:InputConnection):void {
    if (conn === this.readConnection) return;
    const previous = this.readConnection;
    const refreshing = !!this.readSync && previous?.origin === conn?.origin && previous?.owner === conn?.owner;
    this.readSync?.cancel(); this.readSync = undefined;
    this.readConnection = conn;
    if (!conn || previous?.origin !== conn.origin || previous?.owner !== conn.owner) this.restrictedReads.clear();
    const cache = this.snapshotStore;
    if (!conn?.supportsSessionReads || !conn.accountOwner || !cache) return;
    const scope = JSON.stringify([conn.origin,conn.owner]);
    const active = ():boolean => this.readConnection === conn && this.snapshotStore === cache &&
      conn === AppStorage.get<InputConnection>('remoteInputConnection');
    this.readSync = new RemoteSessionReadSync(sessionReadPost(conn,active),
      () => cache.readEntries(scope),(id:string) => {
        if (!active()) return undefined;
        const entry = cache.readEntry(scope,id);
        return entry && !this.restrictedReads.has(entry.device) ? entry : undefined;
      },
      (receipts:RemoteReadReceipt[]) => {
        if (active() && cache.applyReadReceipts(scope,receipts.filter(r => !this.restrictedReads.has(r.deviceId))) &&
            scope === this.historyScope) this.refreshUnread();
      });
    if (refreshing) this.handleReadHint({type:'session.read.reconcile'});
  }
  private handleReadHint(hint:RemoteHint):void {
    const conn = this.readConnection, sync = this.readSync;
    if (!sync || !conn || conn !== AppStorage.get<InputConnection>('remoteInputConnection')) return;
    const scope = JSON.stringify([conn.origin,conn.owner]);
    try {
      if (hint.type === 'session.read.changed') {
        if (hint.receipt && !this.restrictedReads.has(hint.receipt.deviceId) &&
            this.snapshotStore?.applyReadReceipts(scope,[hint.receipt],true) && scope === this.historyScope) this.refreshUnread();
      } else {
        sync.flush();
        if (hint.type === 'session.read.reconcile') {
          this.reconciliationVersion++;
          sync.reconcile();
        }
      }
    } catch (_) { /* Retry persisted reads on the next subscription. */ }
  }
  private recordFacts(facts:SessionFact[],time?:string,catalogVersion?:number):void {
    facts.forEach(f => settingsConversation.observeRun(f.deviceId,f.sessionId,f.run?.runId,f.run?.status,f.agent?.agentId));
    try {
      for (const f of facts) {
        if (f.latestSeq && /^\d+$/.test(f.latestSeq) && compareRevision(f.latestSeq,this.readSequences.get(f.sessionId) || '0') > 0) {
          this.readSequences.set(f.sessionId,f.latestSeq);
        }
      }
      // Detail snapshots have no read marker. A request started before a subscription
      // can also introduce completions the reconciliation query did not see.
      const checks:RemoteReadReceipt[]|undefined = this.readSync && catalogVersion !== this.reconciliationVersion ? [] : undefined;
      const changed = this.snapshotStore?.observe(this.historyScope,facts.filter(f => !this.restrictedReads.has(f.deviceId)),
        time,this.createdSession,false,false,checks);
      if (checks?.length) this.readSync?.reconcile(checks);
      if (changed) this.refreshUnread();
      if (this.unreadDone.length || facts.some(f => this.runningStatus(f.run?.status))) this.requestNotificationAccess();
    } catch (_) { /* Reading history remains available when notification storage is unavailable. */ }
  }
  private runningStatus(status?:string):boolean {
    return ['queued','starting','running','reconciling','cancelling','waiting_approval','waiting_local'].includes(status || '');
  }
  private stopBackground():void {
    this.backgroundSync?.stop();
    this.backgroundSync = undefined;
  }
  private realtime = new RemoteDesktopStream((hint:RemoteHint) => this.remoteHint(hint));
  private realtimeConn?:InputConnection;
  private hintTimer:number = -1;
  private hintPrompt:boolean = false;
  private nextHistoryHint:number = 0;
  private hintReads = new Set<string>();
  private hintedAgents = new Set<string>();
  private hintedModels = new Set<string>();
  @State fileRevision:number = 0;
  @State manifestRows:ArtifactHistory[] = [];
  private manifestRequest:number = 0;
  private manifestLoading:boolean = false;
  private manifestEnabled:boolean = false;
  private manifestRevision:string = '';
  private lastManifestRead:number = 0;
  private observeManifestPage(page:ArtifactPage):void {
    if (!/^\d+$/.test(page.snapshotRevision)) return;
    const order = this.manifestRevision ? compareRevision(page.snapshotRevision,this.manifestRevision) : 1;
    if (order < 0) return;
    const rows = new Map<string,ArtifactHistory>();
    if (!order) for (const row of this.manifestRows) rows.set(row.id,row);
    for (const row of page.rows) rows.set(row.id,row);
    this.manifestRevision = page.snapshotRevision;
    this.manifestRows = Array.from(rows.values());
  }
  private clearManifests():void {
    this.manifestRequest++; this.manifestLoading = false; this.manifestRows = []; this.manifestRevision = ''; this.lastManifestRead = 0;
  }
  private async refreshManifests():Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection'), session = this.currentId;
    const desktop = this.findDesktop(this.current()?.deviceId || '');
    if (!conn || !this.manifestEnabled || !desktop || !readable(desktop) || !desktop.capabilities.includes('file_sync_v1')) {
      if (this.manifestRows.length || this.manifestLoading) this.clearManifests();
      return;
    }
    if (this.manifestLoading || !this.pageVisible || !this.inForeground || this.liveStale || this.liveControl?.session !== session ||
        !this.remoteIds.has(session)) return;
    const generation = cacheGeneration(), epoch = ++this.manifestRequest;
    this.lastManifestRead = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    this.manifestLoading = true;
    try {
      const page = await remoteArtifactPages(conn.origin,session,conn.headers,() => [])(null);
      if (generation !== cacheGeneration() || epoch !== this.manifestRequest || this.currentId !== session ||
          !this.pageVisible || !this.inForeground || conn !== AppStorage.get<InputConnection>('remoteInputConnection')) return;
      this.observeManifestPage(page);
    } catch (_) {
      if (epoch === this.manifestRequest) this.manifestRows = [];
    } finally { if (epoch === this.manifestRequest) this.manifestLoading = false; }
  }

  private startRealtime():void {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    this.configureReadSync(conn);
    if (!this.inForeground || !this.pageVisible || !conn?.origin.startsWith('https://')) { this.stopRealtime(); return; }
    if (conn !== this.realtimeConn) {
      this.stopRealtime();
      this.realtimeConn = conn;
      this.realtime.start(conn);
    }
    if (this.historyScope === JSON.stringify([conn.origin,conn.owner]) && this.liveControl?.session === this.currentId && this.liveSequence)
      this.realtime.watchSession(this.currentId,this.liveSequence);
  }
  private stopRealtime():void {
    clearTimeout(this.hintTimer); this.hintTimer = -1; this.hintReads.clear(); this.nextHistoryHint = 0;
    this.hintedAgents.clear(); this.hintedModels.clear();
    this.realtimeConn = undefined; this.realtime.stop();
  }
  private dropRemoteRows(reason:'deleted'|'missing'|'revoked', sessionId?:string, deviceId?:string):void {
    if (reason !== 'revoked' && !sessionId && !deviceId) return;
    if (reason === 'revoked' && !sessionId && deviceId) this.revokeReadAccess([deviceId]);
    const removed = this.sessions.filter(s => this.remoteIds.has(s.id) &&
      (!sessionId || sessionId === s.id) && (!deviceId || deviceId === s.deviceId));
    if (removed.some(s => s.id === this.searchOrigin)) this.searchOrigin = '';
    if (removed.some(s => s.id === this.currentId)) this.leaveUnavailableDetail(reason === 'revoked');
    for (const s of removed) {
      if (reason === 'deleted') this.deletedRemote.add(s.id);
      this.remoteIds.delete(s.id);
      this.sessionAttachments.delete(s.id);
      this.versionsBySession.delete(s.id);
      try { this.snapshotStore?.forgetSession(this.historyScope,s.id,s.deviceId || ''); } catch (_) {}
    }
    const removedIds = new Set<string>(removed.map(s => s.id));
    this.sessions = this.sessions.filter(s => !removedIds.has(s.id));
    this.catalogEpoch++; this.syncingHistory = false; this.catalogRead = undefined; this.catalogMore = false; this.catalogCount = 0;
    this.refreshUnread();
  }
  private remoteHint(hint:RemoteHint):void {
    if (!this.inForeground || !this.pageVisible) return;
    const type = hint.type;
    if (type.startsWith('session.read.')) { this.handleReadHint(hint); return; }
    const device = !hint.deviceId || hint.deviceId === this.current()?.deviceId;
    const detail = !!this.currentId && device && (!hint.sessionId || hint.sessionId === this.currentId);
    const full = ['reconcile','connection.lost','access.revoked','auth.required'].includes(type);
    if (type === 'session.deleted' && hint.sessionId && hint.sessionId !== this.deleting)
      this.dropRemoteRows('deleted',hint.sessionId,hint.deviceId);
    if (type === 'access.revoked') this.dropRemoteRows('revoked',hint.sessionId,hint.deviceId);
    if (type === 'auth.required' || type === 'access.revoked' && !hint.deviceId && !hint.sessionId)
      accountService.syncConnections?.(true).catch(() => {});
    const catalog = type === 'catalog.changed';
    const metadata = catalog && !!hint.deviceId && ['agents','models'].includes(hint.resource || '');
    const all = catalog && (!hint.deviceId || !!hint.resource && !metadata && hint.resource !== 'sessions');
    if (metadata && hint.deviceId) {
      this.queueMetadata(hint.deviceId,hint.resource === 'agents',hint.resource === 'models');
      this.scheduleHints();
      return;
    }
    if (full || ['device.changed','device.connection.changed','access.changed'].includes(type) ||
        all) this.hintReads.add('devices');
    if (full || catalog && (all || this.affectsCatalog(hint)) || ['session.deleted','access.changed','deletion.changed'].includes(type) ||
        !detail && ['session.event','artifact.changed','resync.required'].includes(type) &&
          this.affectsCatalog(hint)) this.hintReads.add('history');
    if (all || type === 'reconcile' || ['device.changed','device.connection.changed','access.changed'].includes(type)) {
      this.queueMetadata('',true,true);
    }
    if (detail && (full || ['session.event','catalog.changed','artifact.changed','resync.required','command.changed'].includes(type)))
      this.hintReads.add('detail');
    if (detail && ['reconcile','artifact.changed','resync.required'].includes(type)) {
      this.refreshManifests();
      if (this.filesOpen) this.fileRevision++;
    }
    this.scheduleHints();
  }
  private queueMetadata(device:string,agents:boolean,models:boolean):void {
    const followed = [this.selectedDesktop,this.current()?.deviceId,this.drawerCatalogDevice,this.historyDevice];
    for (const id of followed) {
      if (!id || device && id !== device) continue;
      if (agents) this.hintedAgents.add(id);
      if (models) this.hintedModels.add(id);
      this.hintReads.add('agents');
    }
  }
  private refreshHintedMetadata():void {
    const conn = desktopConnection();
    const agents = this.hintedAgents;
    const models = this.hintedModels;
    this.hintedAgents = new Set<string>();
    this.hintedModels = new Set<string>();
    if (!conn) return;
    for (const id of agents) {
      const d = this.findDesktop(id);
      if (!d || !readable(d) || !canSelectAgent(d.capabilities)) continue;
      loadAgentDirectory(discoveryRead(conn,historyRequest(conn)),id).then(next => {
        const active = this.findDesktop(id);
        if (next && this.pageVisible && this.inForeground && conn === desktopConnection() && active && readable(active)) {
          // An in-flight home send owns its captured Agent and model until
          // its preflight completes. Do not invalidate it for a passive hint.
          if (this.sendingText && this.selectedDesktop === id) {
            this.queueMetadata(id,true,false);
            this.scheduleHints();
          } else this.acceptAgentDirectory(id,next);
        }
      }).catch(() => {});
    }
    const selected = this.findDesktop(this.selectedDesktop);
    if (selected && models.has(selected.deviceId) && openable(selected) && !syncOnly(selected) &&
        selected.capabilities.includes('input_schema_v2')) this.refreshHomeModels(conn,selected.deviceId);
    const detail = this.liveControl;
    if (detail && models.has(detail.device) && detail.session === this.currentId) this.loadDetailModels(conn,detail);
  }
  private affectsCatalog(hint:RemoteHint):boolean {
    if (!hint.sessionId || !hint.deviceId) return true;
    const device = this.drawerOpen ? this.drawerCatalogDevice : this.historyOpen ? this.historyDevice : '';
    const agent = this.drawerOpen ? this.drawerCatalogAgent : this.historyOpen ? this.historyAgent : '';
    if (!device) return true;
    if (device !== hint.deviceId) return false;
    if (!agent) return true;
    const known = this.sessions.find(s => s.id === hint.sessionId && s.deviceId === device);
    return !known || (known.agentId || 'main') === agent;
  }
  private scheduleHints():void {
    if (!this.hintReads.size) return;
    const prompt = this.hintReads.has('devices') || this.hintReads.has('detail') ||
      this.hintReads.has('agents') && !this.sendingText;
    if (this.hintTimer >= 0) {
      if (!prompt || this.hintPrompt) return;
      clearTimeout(this.hintTimer);
    }
    this.hintPrompt = prompt;
    this.hintTimer = setTimeout(() => {
      this.hintTimer = -1;
      if (!this.pageVisible || !this.inForeground || !desktopConnection()) return;
      if (!this.catalogBusy && this.hintReads.delete('devices')) this.refreshCatalog();
      const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
      if (!this.syncingHistory && !this.catalogBusy && now >= this.nextHistoryHint && this.hintReads.delete('history')) {
        this.nextHistoryHint = now + 5000;
        this.syncHistory();
      }
      if (!this.catalogBusy && !this.sendingText && this.hintReads.delete('agents')) this.refreshHintedMetadata();
      if (!this.readingMessages && this.liveRequestEpoch !== this.historyEpoch && this.hintReads.delete('detail') &&
          this.remoteIds.has(this.currentId) && !this.snapshotRetry.manual && !this.snapshotDelay()) {
        this.cancelLive();
        if (this.liveControl) this.readLive(this.liveControl,this.historyEpoch,6000);
        else this.restoreHistory(this.currentId);
      }
      this.scheduleHints();
    },prompt ? 250 : 5000);
  }

  private appForeground = ():void => {
    settingsConversation.setForeground(true);
    this.inForeground = true;
    this.stopBackground();
    this.startRealtime(); this.syncPickerMonitor();
    this.refreshUnread();
    if (this.pageVisible) {
      this.refreshVisibleGift();
      this.syncHistory(); this.scheduleLive();
      if (this.pendingText && !this.sendingText) this.queueTextCheck();
    }
  };
  private appBackground = ():void => {
    this.pauseInputSync();
    this.flushDraft();
    if (this.inForeground === false) return;
    settingsConversation.setForeground(false);
    this.deleteDialog?.close();
    this.inForeground = false;
    clearTimeout(this.sendPoll);
    this.stopRealtime();
    this.cancelLive();
    this.stopPickerMonitor();
    clearTimeout(this.catalogTimer);
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const targets = this.sessions.filter(s => this.remoteIds.has(s.id) && s.deviceId && this.runningStatus(s.runStatus))
      .map((s:LocalConversation):BackgroundReadTarget => ({id:s.id,deviceId:s.deviceId!}));
    let pending = this.pendingText;
    let preparing = !pending && this.sendingText;
    if (!conn || !targets.length && !pending && !preparing) return;
    const scope = JSON.stringify([conn.origin,conn.owner]);
    if (scope !== this.historyScope) return;
    const window = new RemoteBackgroundSync();
    this.backgroundSync = window;
    const current = ():boolean => window.active() && conn === AppStorage.get<InputConnection>('remoteInputConnection') &&
      this.historyScope === scope && scope === JSON.stringify([conn.origin,conn.owner]);
    window.start(this.host(),this.language,conn,current,async ():Promise<boolean> => {
      // Background work only looks up the existing command. Foreground recovery
      // remains the sole owner of draft changes and any delivery retry.
      if (current() && preparing) {
        pending = this.pendingText;
        preparing = !pending && this.sendingText;
      }
      if (current() && pending) {
        const command = pending;
        try {
          const raw = await historyRequest(conn,true)('/api/remote/v1/commands/'+encodeURIComponent(command.id));
          if (!current()) return false;
          const receipt = parseSend(raw,command);
          if (receipt.status === 'expired' || receipt.status === 'rejected') pending = undefined;
          else if (receipt.sessionId) {
            const target = targets.find(s => s.id === receipt.sessionId && s.deviceId === command.device);
            if (!target) targets.push({id:receipt.sessionId,deviceId:command.device,
              previousRun:command.previousRun,expectedRun:receipt.runId});
            else {
              target.expectedRun = receipt.runId || target.expectedRun;
              target.previousRun = command.previousRun;
            }
            if (receipt.status === 'applied') pending = undefined;
          }
        } catch (error) {
          if (error instanceof BusinessReadUnauthorized) return false;
          if (error instanceof SnapshotRateLimit || error instanceof SessionReadUnavailable) pending = undefined;
        }
      }
      for (const s of targets.slice()) {
        if (!current()) break;
        if (s.id === this.currentId && (this.snapshotRetry.manual || this.snapshotDelay())) continue;
        try {
          const page = await readDesktopHistory(conn,s.id,s.deviceId,'');
          if (!current()) break;
          if (page.fact) {
            const run = page.fact.run;
            if (s.expectedRun && s.expectedRun !== run?.runId || !s.expectedRun && s.previousRun && s.previousRun === run?.runId) continue;
            this.recordFacts([page.fact],page.serverTime);
            if (run?.status && !this.runningStatus(run.status)) targets.splice(targets.indexOf(s),1);
          }
        } catch (error) {
          if (error instanceof BusinessReadUnauthorized) return false;
          if (error instanceof SnapshotRateLimit || error instanceof SessionReadUnavailable) targets.splice(targets.indexOf(s),1);
        }
      }
      return targets.length > 0 || !!pending || preparing;
    },(hint:RemoteHint) => { if (current()) this.handleReadHint(hint); });
  };

  private drawerCatalogDevice:string = '';
  private drawerCatalogAgent:string = '';
  private drawerCatalogLimit:number = 0;
  private drawerCatalogChanged(device:string,agent:string,limit:number):void {
    const changed = this.drawerCatalogDevice !== device || this.drawerCatalogAgent !== agent;
    this.drawerCatalogDevice = device; this.drawerCatalogAgent = agent; this.drawerCatalogLimit = limit;
    if (changed && this.drawerOpen) this.syncHistory();
  }
  private catalogRead?:SessionCatalogRead;
  @State catalogMore:boolean = false;
  @State catalogCount:number = 0;
  private loadMoreHistory():void {
    if (!this.syncingHistory && this.catalogMore && this.catalogRead) this.syncHistory(true);
  }
  // History can change windows while the capabilities request is in flight.
  // Scope this request to the connection, independently of catalog pagination.
  private waitingRetryCaps = false;
  private capsConnection?:InputConnection;
  private capsLoadedFor?:InputConnection;
  private capsLoadedAt:number = 0;
  private capsRequest?:Promise<void>;
  @State private capsLoading:boolean = false;
  private refreshCapabilities(connection:InputConnection,force:boolean = false):Promise<void> {
    if (this.capsConnection === connection && this.capsRequest) return this.capsRequest;
    this.capsConnection = connection;
    this.capsLoading = true;
    const current = ():boolean => this.capsConnection === connection &&
      connection === AppStorage.get<InputConnection>('remoteInputConnection');
    // AppStorage notifies watchers synchronously, before the publisher can
    // associate preflight data with the observed proxy. Let publication finish.
    const request = Promise.resolve().then(() => {
      if (!current()) return '';
      return discoveryRead(connection,historyRequest(connection),force)('/api/remote/v1/capabilities');
    }).then(raw => {
      if (!current()) return;
      const caps = JSON.parse(raw) as DeletionCapabilities;
      this.deletionCaps = caps;
      this.capsLoadedFor = connection;
      this.capsLoadedAt = Date.now();
      this.manifestEnabled = caps.features?.artifactDownload === true && ['file_sync_v1','artifact_versions_v1'].every(c => caps.capabilities?.includes(c));
      if (!this.manifestRows.length || !this.manifestEnabled) this.refreshManifests();
      if (this.realtimeConn === connection) this.realtime.configure(caps.capabilities || [],caps.limits?.reconcileIntervalSeconds);
    }).catch(() => {
      if (current()) this.deletionCaps = undefined;
    }).finally(() => {
      if (this.capsConnection !== connection) return;
      this.capsLoading = false;
      this.capsRequest = undefined;
      this.capsConnection = undefined;
    });
    this.capsRequest = request;
    return request;
  }
  private async syncHistory(retry:boolean = false,openingDrawer:boolean = false): Promise<void> {
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    const scope = connection ? JSON.stringify([connection.origin,connection.owner]) : '';
    if (!this.unreadConfigured || this.historyScope !== scope) {
      settingsConversation.clear();
      this.drawerCatalogDevice = ''; this.drawerCatalogAgent = ''; this.drawerCatalogLimit = 0;
      this.waitingRetryCaps = false; this.capsConnection = undefined; this.capsLoadedFor = undefined; this.capsRequest = undefined; this.capsLoading = false;
      this.resetDesktopAccess(); this.manifestEnabled = false; this.clearManifests();
      this.unreadConfigured = true; this.outgoingTurn = undefined;
      this.readProof = undefined; this.readSequences.clear();
      this.searchEntry++; this.searchOpen = false; this.searchDetail = false; this.searchOrigin = '';
      this.sessions = this.sessions.filter(s => !this.remoteIds.has(s.id));
      if (this.remoteIds.has(this.currentId)) { this.selectSession(''); }
      this.leaveTextSend(); this.stopRecords = new Map(); this.stopIds.clear(); this.liveControl = undefined; clearTimeout(this.stopPoll);
      this.deleteDialog?.close(); this.deletionAttempt++; this.deletedRemote.clear(); this.deletionIds.clear(); this.deletionCaps = undefined; this.deleting = '';
      this.remoteIds.clear(); this.catalogRead = undefined; this.catalogMore = false; this.catalogCount = 0;
      this.agentDirectories = new Map(); this.readyAgentIds.clear();
      this.initialPermission = ''; this.permissionOpen = false; this.permissionTarget = undefined;
      this.resetHomeMetadata(); this.desktopEpoch++; this.statusRetryDevice = undefined;
      this.catalogLoaded = false; this.catalogBusy = false; this.catalogError = ''; this.catalog = {items:[]}; this.selectedDesktop = '';
      if (connection && !localPreview) {
        this.homeLocation.bind(this.host(),connection);
        this.selectedDesktop = this.homeLocation.deviceId;
      }
      this.historyScope = scope; this.refreshUnread(); this.createdSession = ''; this.awaitingCreatedSnapshot = ''; this.sessionAttachments.clear(); this.versionsBySession.clear(); this.closeFiles();
      this.homeAttachments = []; this.attachments = [];
      if (connection) {
        try {
          const stored = this.snapshotStore?.catalog(scope) ?? [];
          if (stored.length) {
            this.remoteIds = new Set(stored.map(s => s.id));
            this.sessions = stored;
          }
        } catch (_) { /* Fall through to the catalog refresh. */ }
      }
    }
    clearTimeout(this.catalogTimer);
    const epoch = ++this.catalogEpoch;
    if (!retry || !connection) this.historySyncFailed = false;
    this.syncingHistory = !!connection;
    if (!connection) { return; }
    const drawer = openingDrawer || this.drawerOpen;
    const device = drawer ? this.drawerCatalogDevice : this.historyOpen ? this.historyDevice : '';
    const agent = drawer ? this.drawerCatalogAgent : this.historyOpen ? this.historyAgent : '';
    const limit = drawer ? this.drawerCatalogLimit : 0;
    const previousRead = this.catalogRead;
    const compatible = previousRead && previousRead.device === device && previousRead.agent === agent;
    const read = retry && compatible ? previousRead! : new SessionCatalogRead(device,agent);
    this.catalogRead = read;
    if (!compatible) { this.catalogCount = 0; this.catalogMore = false; }
    try {
      const current = ():boolean => epoch === this.catalogEpoch && this.pageVisible && this.inForeground &&
        connection === AppStorage.get<InputConnection>('remoteInputConnection');
      const get = historyRequest(connection,false,current);
      // A successful binding preflight remains useful across filter changes.
      // Recheck at the next registration interval, even if AppStorage kept the same object.
      const capsAge = Date.now()-this.capsLoadedAt;
      if (read.firstPage && (this.capsLoadedFor !== connection || !this.deletionCaps || capsAge < 0 || capsAge >= 300000)) {
        this.refreshCapabilities(connection);
      }
      const catalogVersion = connection.supportsSessionReads ? this.reconciliationVersion : undefined;
      const summaries = (await read.visibleWindow(get,limit,current))
        .filter(row => !this.deletedRemote.has(row.id));
      const completeCatalog = read.complete && !read.device;
      if (epoch !== this.catalogEpoch || connection !== AppStorage.get<InputConnection>('remoteInputConnection')) { return; }
      if (read.lastPage.length || read.complete) {
        const previous = this.sessions.filter(s => this.remoteIds.has(s.id) && read.matches(s) && s.id !== this.createdSession && s.id !== this.deleting);
        const absent = missingFromCatalogWindow(previous,summaries,read.complete);
        if (absent.length) {
          try { this.snapshotStore?.forgetSessions(scope,absent); } catch (_) {}
          this.removeCachedRows(absent);
        }
      }
      const active = this.liveControl;
      if (active && read.facts.some(f => inputAdvanced(active,{session:f.sessionId,device:f.deviceId,
        version:f.controlVersion,inputVersion:f.inputVersion}))) {
        this.readLive(active,this.historyEpoch,1000);
      }
      this.recordFacts(read.facts.filter(f => !this.deletedRemote.has(f.sessionId)),read.serverTime,catalogVersion);
      try {
        if (completeCatalog) this.snapshotStore?.saveCatalog(scope,summaries);
        else this.snapshotStore?.saveCatalogPage(scope,summaries);
      } catch (_) { /* The current catalog page remains available in memory. */ }
      const previous = new Map<string,LocalConversation>();
      this.sessions.forEach(s => previous.set(s.id,s));
      const rows = summaries.map((s:LocalConversation):LocalConversation => {
        const cached = previous.get(s.id);
        if (!cached || !this.remoteIds.has(s.id) || cached.deviceId !== s.deviceId) { return s; }
        return {id:s.id,controlVersion:s.controlVersion,deletionGuard:s.deletionGuard,title:s.title,isForked:s.isForked,deviceId:s.deviceId,deviceName:s.deviceName,deviceHostName:s.deviceHostName,
          preview:s.preview,statusLabel:s.statusLabel,agentIcon:s.agentIcon,runFinishedAt:s.runFinishedAt,runStatusVersion:s.runStatusVersion,agentVersion:s.agentVersion,agentState:s.agentState,agentKind:s.agentKind,runId:s.runId,agentId:s.agentId,agentName:s.agentName,updatedAt:s.updatedAt,
          runStatus:s.runStatus,messages:cached.messages,tools:cached.tools};
      });
      const ids = new Set(rows.map(s => s.id));
      if (this.createdSession && ids.has(this.createdSession)) { this.createdSession = ''; }
      if (this.createdSession && completeCatalog) {
        const created = previous.get(this.createdSession);
        if (created && this.currentId === created.id) { rows.unshift(created); ids.add(created.id); }
        else { this.createdSession = ''; }
      }
      if (!completeCatalog) {
        this.sessions.forEach(s => {
          if (this.remoteIds.has(s.id) && !ids.has(s.id)) { rows.push(s); ids.add(s.id); }
        });
      }
      if (completeCatalog && this.deleting && !ids.has(this.deleting)) {
        const pending = previous.get(this.deleting);
        if (pending) { rows.push(pending); ids.add(pending.id); }
      }
      this.remoteIds = ids; this.sessions = rows;
      if (completeCatalog && this.historyAgent && this.agentDirectories.get(this.historyDevice)?.syncStatus === 'ready' &&
          !this.agentDirectories.get(this.historyDevice)?.items.some(a => a.agentId === this.historyAgent) &&
          !rows.some(s => s.deviceId === this.historyDevice && s.agentId === this.historyAgent)) this.historyAgent = '';
      if (completeCatalog) {
        if (this.searchOrigin && !ids.has(this.searchOrigin)) this.searchOrigin = '';
        if (this.currentId && !ids.has(this.currentId)) this.leaveUnavailableDetail(false);
      }
      this.historySyncFailed = false;
      this.catalogCount = summaries.length;
      this.catalogMore = !read.complete;
      if (read.complete) this.catalogRead = undefined;
    } catch (error) {
      if (epoch === this.catalogEpoch && this.inForeground && this.pageVisible && connection === AppStorage.get<InputConnection>('remoteInputConnection')) {
        if (error instanceof SessionReadUnavailable && error.revoked) this.dropRemoteRows('revoked',undefined,read.device || undefined);
        if (error instanceof HistoryBaselineRequired) {
          this.catalogRead = undefined;
          this.catalogMore = false;
          this.catalogCount = 0;
        }
        this.historySyncFailed = true;
      }
    } finally {
      if (epoch === this.catalogEpoch) {
        this.syncingHistory = false;
        if (this.inForeground && this.pageVisible && this.sessions.some(s => this.remoteIds.has(s.id) && this.runningStatus(s.runStatus))) {
          this.catalogTimer = setTimeout(() => this.syncHistory(),10000);
        }
      }
    }
  }

  private liveTimer:number = -1;
  private liveRequestEpoch:number = -1;
  private liveSequence:string = '';
  private liveViewVersion?:string;
  private historyRoute?:string;
  @State partialHistory?:PartialHistory = undefined;
  @State liveStale:boolean = false;
  private snapshotRetry:SnapshotReadRetry = new SnapshotReadRetry();
  @State snapshotUnverified:boolean = false;
  @State snapshotError:string = '';
  @State snapshotCode:number = 0;

  private snapshotDelay():number {
    return this.snapshotRetry.remaining(systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
  }
  private clearSnapshotRetry():void {
    this.snapshotRetry.reset();
    this.snapshotUnverified = false;
    this.snapshotError = ''; this.snapshotCode = 0;
  }
  private throttleRead(error:SnapshotRateLimit,live:boolean):void {
    this.snapshotUnverified = true; this.snapshotCode = 47011;
    this.cancelLive();
    const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    if (!this.snapshotRetry.throttle(error,live,now)) {
      this.messageReadFailed = true;
      this.liveStale = true;
      this.snapshotError = error.message;
    }
    this.scheduleLive(error.delay);
  }
  private retrySnapshot(id:string):void {
    if (this.currentId !== id || this.readingMessages || this.liveRequestEpoch === this.historyEpoch) return;
    this.snapshotRetry.reset();
    this.cancelLive();
    this.hintReads.delete('detail');
    if (this.liveControl && this.snapshotUnverified) {
      this.readLive(this.liveControl,this.historyEpoch,6000,true);
    } else {
      this.restoreHistory(id);
    }
  }

  private showPartial(id:string,page:HistoryPage,state:PartialHistory):void {
    const previous = this.current();
    if (previous?.id !== id) return;
    const wait = this.partialHistory?.version === state.version ? Math.min(60000,this.partialHistory.retryMs*2) : state.retryMs;
    this.partialHistory = {version:state.version,retryMs:wait};
    this.readProof = page.verifiedDisplay;
    this.readScope = this.historyScope;
    this.readGeneration = cacheGeneration();
    this.readSerial++;
    this.clearManifests();
    this.liveControl = undefined; this.liveStale = true; this.beforeMessage = '';
    this.realtime.watchSession('','');
    const tools = new Map<string,ToolState>();
    for (const tool of previous.tools ?? []) tools.set(tool.toolCallId,tool);
    for (const tool of page.tools) tools.set(tool.toolCallId,tool);
    this.showHistory(id,{messages:provisionalMessages(previous.messages,page.messages),tools:Array.from(tools.values()),before:''},false);
  }

  private cancelLive():void {
    clearTimeout(this.liveTimer);
    this.liveTimer = -1;
  }

  private scheduleLive(backoff:number = 0):void {
    // Receipt checks may run more frequently than snapshot reads. Keep the first read's deadline.
    if (this.liveTimer >= 0 || this.snapshotRetry.manual) return;
    const id = this.currentId;
    if (!this.inForeground || !this.pageVisible || !this.remoteIds.has(id)) return;
    const target = this.liveControl;
    const epoch = this.historyEpoch;
    try { if (!deviceNetwork.hasDefaultNetSync()) return; } catch (_) {}
    const session = this.current();
    const awaitingSync = !this.realtime.watching(id) || this.liveStale || !!this.pendingText || this.sendingText;
    const cadence = this.partialHistory?.retryMs ?? detailRefreshInterval(target?.status || session?.runStatus || '',
      id === this.awaitingCreatedSnapshot,awaitingSync,!!session && detailHasStreaming(session));
    const retryDelay = this.snapshotDelay();
    if (!cadence && !retryDelay && !this.snapshotUnverified) return;
    const delay = retryDelay || Math.max(backoff,cadence,this.snapshotUnverified ? 6000 : 0);
    this.liveTimer = setTimeout(() => {
      this.liveTimer = -1;
      if (epoch !== this.historyEpoch || this.currentId !== id || !this.pageVisible || !this.inForeground) return;
      if (!target) this.restoreHistory(id);
      else this.readLive(target,epoch,delay);
    },delay);
  }

  private async readLive(target:StopTarget,epoch:number,delay:number,manual:boolean = false):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!conn || epoch !== this.historyEpoch || target.session !== this.currentId) return;
    if (this.snapshotRetry.manual || this.snapshotDelay()) { this.scheduleLive(); return; }
    if (this.readingMessages || this.liveRequestEpoch === epoch) { this.scheduleLive(); return; }
    if (manual) this.readingMessages = true;
    this.liveRequestEpoch = epoch;
    const baseline = this.realtime.baselineVersion;
    const generation = cacheGeneration();
    const current = ():boolean => this.pageVisible && epoch === this.historyEpoch && generation === cacheGeneration() &&
      this.currentId === target.session && conn === AppStorage.get<InputConnection>('remoteInputConnection');
    try {
      const page = await readDesktopHistory(conn,target.session,target.device,'');
      if (!current()) return;
      if (page.partial) {
        this.clearSnapshotRetry();
        this.messageReadFailed = false;
        this.showPartial(target.session,page,page.partial); this.scheduleLive(); return;
      }
      if (!page.control || !page.sequence) {
        this.liveStale = true; this.liveControl = undefined;
        this.realtime.watchSession('',''); this.scheduleLive();
        return;
      }
      this.historyRoute = page.route;
      this.partialHistory = undefined;
      if (page.sequence.length > this.liveSequence.length || page.sequence.length === this.liveSequence.length && page.sequence >= this.liveSequence) {
        if (this.snapshotUnverified) {
          this.clearSnapshotRetry();
          this.messageReadFailed = false;
        }
        if (page.sequence !== this.liveSequence || page.viewVersion !== this.liveViewVersion || page.control.status !== this.liveControl?.status ||
            page.control.run !== this.liveControl?.run || page.control.version !== this.liveControl?.version ||
            page.control.inputVersion !== this.liveControl?.inputVersion || this.current()?.runStatus !== page.control.status) {
          const merged = mergeLiveHistory(page,this.current()!,this.beforeMessage);
          if (merged === page && this.beforeMessage !== page.before) { this.olderCursors.clear(); }
          this.showHistory(target.session,merged,false); this.beforeMessage = merged.before;
          this.refreshManifests();
          if (merged.before) { this.olderCursors.add(merged.before); }
          if (merged === page) this.continueActivityHistory(target.session,this.activityPageLimit);
          try { this.snapshotStore?.save(this.historyScope,target.device,target.session,page,generation); } catch (_) {}
        }
        if (page.fact) this.recordFacts([page.fact],page.serverTime);
        this.liveSequence = page.sequence; this.liveViewVersion = page.viewVersion; this.realtime.watchSession(target.session,page.sequence,baseline); this.liveControl = page.control; this.liveStale = false; this.reconcileModel();
        this.resolveInputSync(page.control);
      }
      if (systemDateTime.getUptime(systemDateTime.TimeType.STARTUP)-this.lastManifestRead >= 30000) this.refreshManifests();
      this.scheduleLive();
    } catch (e) {
      if (current() && !this.handleMissingHistory(e as Error,target.session,target.device)) {
        if (e instanceof SnapshotRateLimit) {
          this.throttleRead(e,!!this.current()?.messages.length && !this.liveStale && !this.messageReadFailed);
          return;
        }
        if (manual) this.snapshotError = '暂时无法完成操作，请稍后重试';
        this.liveStale = true; this.scheduleLive(Math.min(30000,delay*2));
      }
    } finally {
      if (this.liveRequestEpoch === epoch) this.liveRequestEpoch = -1;
      if (manual && epoch === this.historyEpoch) this.readingMessages = false;
    }
  }

  private handleMissingHistory(error:Error,id:string,device:string):boolean {
    if (!(error instanceof SessionReadUnavailable)) return false;
    if (!error.revoked && id === this.awaitingCreatedSnapshot) return false;
    if (!error.revoked && id === this.deleting) return true;
    this.dropRemoteRows(error.revoked ? 'revoked' : 'missing',id,device);
    return true;
  }

  // Limit background reads for unusually long responses. Manual paging is still available.
  private readonly activityPageLimit:number = 8;

  private continueActivityHistory(id:string,remaining:number):void {
    const cursor = this.beforeMessage;
    if (!cursor || remaining <= 0 || !needsActivityHistory(this.current()?.messages ?? [])) return;
    const epoch = this.historyEpoch;
    const generation = cacheGeneration();
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    // Yield the shared read slot to realtime updates and manual pulls between pages.
    setTimeout(() => {
      if (epoch !== this.historyEpoch || cursor !== this.beforeMessage || generation !== cacheGeneration() ||
          connection !== AppStorage.get<InputConnection>('remoteInputConnection')) return;
      this.loadEarlier(id,remaining-1);
    },100);
  }

  private async loadEarlier(id:string,remaining:number = 0):Promise<void> {
    if (!this.pageVisible || !this.inForeground || !this.pickerOnline || this.currentId !== id ||
        this.liveRequestEpoch === this.historyEpoch || !this.beforeMessage || !this.liveControl ||
        this.snapshotUnverified || this.partialHistory || this.snapshotError) return;
    await this.restoreHistory(id,this.beforeMessage,remaining);
  }

  private resumeTarget?:StopTarget;
  private async restoreHistory(id:string, before:string = '', remaining:number = this.activityPageLimit, resume?:StopTarget): Promise<void> {
    const session = this.current();
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    if (!connection || !session?.deviceId || !this.remoteIds.has(id) || this.readingMessages) { return; }
    if (!before && (this.snapshotRetry.manual || this.snapshotDelay())) { this.scheduleLive(); return; }
    this.cancelLive();
    const baseline = this.realtime.baselineVersion;
    if (!before) { this.liveControl = undefined; }
    const epoch = ++this.historyEpoch;
    const generation = cacheGeneration();
    const scope = JSON.stringify([connection.origin,connection.owner]);
    let fallback:HistoryPage | undefined;
    if (!before && !session.messages.length) {
      try {
        const cached = this.snapshotStore?.read(scope,session.deviceId,id);
        if (cached && isUnfinishedCache(session,cached)) {
          fallback = {messages:cached.messages,tools:cached.tools,before:cached.before};
        } else if (cached) { this.showHistory(id,cached,false); }
      } catch (_) { /* A cache miss must still allow a network refresh. */ }
    }
    this.readingMessages = true; this.messageReadFailed = false;
    try {
      // New tasks use the same detail timer as live updates. Do not race it with a separate polling loop.
      let page = await readDesktopHistory(connection,id,session.deviceId,before,this.historyRoute);
      if (epoch !== this.historyEpoch || generation !== cacheGeneration() || this.currentId !== id || this.current()?.deviceId !== session.deviceId ||
        connection !== AppStorage.get<InputConnection>('remoteInputConnection')) { return; }
      if (!before) this.clearSnapshotRetry();
      if (page.partial) { this.showPartial(id,page,page.partial); return; }
      // Revalidate controls on every return. Keep paged messages only for the same completed snapshot.
      const unchanged = !!resume && resume.session === id && resume.device === session.deviceId &&
        this.historyScope === scope && !!this.historyRoute && this.historyRoute === page.route &&
        !!this.liveSequence && this.liveSequence === page.sequence && this.liveViewVersion === page.viewVersion &&
        !!page.control && resume.run === page.control.run && resume.status === page.control.status &&
        resume.version === page.control.version && resume.inputVersion === page.control.inputVersion &&
        session.runStatus === resume.status && session.messages.length > 0;
      if (!before && !unchanged) this.olderCursors.clear();
      this.historyRoute = page.route;
      this.partialHistory = undefined;
      if (id === this.awaitingCreatedSnapshot && !before) {
        if (!createdSnapshotReady(page)) return;
        this.awaitingCreatedSnapshot = '';
      }
      if (!unchanged && page.before && this.olderCursors.has(page.before)) { throw new HistoryBaselineRequired('会话消息游标重复'); }
      if (page.before) { this.olderCursors.add(page.before); }
      if (!before && !unchanged) {
        try {
          this.snapshotStore?.save(scope,session.deviceId,id,page,generation);
          const newest = this.snapshotStore?.read(scope,session.deviceId,id);
          if (newest && isNewerHistory(newest,page)) {
            this.olderCursors.clear();
            if (newest.before) { this.olderCursors.add(newest.before); }
            page = newest;
          }
        } catch (_) { /* Remote history remains usable if local storage is full. */ }
      }
      if (!before && page.control) {
        const control = page.control;
        this.liveControl = control; this.liveSequence = page.sequence || ''; this.liveViewVersion = page.viewVersion; this.realtime.watchSession(id,this.liveSequence,baseline); this.liveStale = false;
        this.resolveInputSync(control);
        const key = this.stopKey(control);
        const recorded = this.stopRecords.get(key);
        if (recorded && (!['queued','running','reconciling','cancelling'].includes(control.status) ||
          recorded === 'applied' && control.status === 'reconciling')) { this.recordStop(key,''); }
        else if (recorded && recorded !== 'submitting') { this.pollStoppedRun(control); }
      }
      if (!unchanged) this.showHistory(id,page,!!before);
      if (!before && page.control) { this.refreshManifests(); this.reconcileModel(); this.loadDetailModels(connection,page.control); }
      if (!before && page.fact) this.recordFacts([page.fact],page.serverTime);
      if (!unchanged) this.beforeMessage = page.before;
      if (!before) { this.recoverText(); }
      if (!unchanged && (!before || (this.current()?.messages.length ?? 0) > session.messages.length)) {
        this.continueActivityHistory(id,remaining);
      }
    } catch (e) {
      if (epoch === this.historyEpoch && generation === cacheGeneration() && this.currentId === id &&
        this.current()?.deviceId === session.deviceId && connection === AppStorage.get<InputConnection>('remoteInputConnection')) {
        if (this.handleMissingHistory(e as Error,id,session.deviceId)) return;
        if (fallback && !this.current()?.messages.length) this.showHistory(id,fallback,false);
        if (!before && e instanceof SnapshotRateLimit) {
          // The command is already accepted. A transient admission limit on reading its
          // first projection should not offer to retry the submission.
          const creating = id === this.awaitingCreatedSnapshot && this.outgoingTurn?.session === id &&
            e.admissionBusy;
          this.throttleRead(e,creating || !!this.partialHistory && !!this.current()?.messages.length);
          return;
        }
        if (before && e instanceof HistoryBaselineRequired) {
          // A cursor belongs to a single read route. Refresh once without reusing the rejected cursor.
          this.historyRoute = undefined; this.beforeMessage = ''; this.liveControl = undefined;
          this.olderCursors.clear();
          this.readingMessages = false;
          await this.restoreHistory(id,'',0);
        } else {
          this.messageReadFailed = true;
          if (!before) {
            this.snapshotCode = (e as HistoryReadFailure)?.code || 0;
            this.snapshotError = '暂时无法完成操作，请稍后重试';
          }
        }
      }
    }
    finally { if (epoch === this.historyEpoch) { this.readingMessages = false; this.scheduleLive(); } }
  }

  private selectSession(id: string, fresh: boolean = false, keepCloud:boolean = false): void {
    if (fresh || id !== this.currentId) { this.initialPermission = ''; this.permissionOpen = false; }
    if (id) analytics.page('conversation',this.searchOpen ? 'search' : this.historyOpen ? 'history' : 'drawer');
    else if (fresh) analytics.page('new_task','drawer');
    // Only recover Home below if it is the destination of this selection.
    if (!keepCloud) this.clearHomeCloud();
    this.readProof = undefined; this.detailMenuVisible = false;
    if (fresh || this.outgoingTurn?.session !== id) this.outgoingTurn = undefined;
    this.clearManifests();
    if (id !== this.currentId) { this.realtime.watchSession('',''); this.liveSequence = ''; this.liveViewVersion = undefined; }
    this.leaveTextSend(); clearTimeout(this.stopPoll); this.liveControl = undefined;
    this.historyOpen = false;
    this.historyDetail = false;
    this.devicesOpen = false;
    this.searchDetail = false;
    this.closeFiles();
    this.historyEpoch++;
    this.olderCursors.clear();
    this.beforeMessage = ''; this.historyRoute = undefined; this.partialHistory = undefined; this.messageReadFailed = false; this.readingMessages = false;
    if (fresh || this.currentId !== id) {
      this.flushDraft();
      this.modelErrorDialog?.close(); this.modelRequest++; this.detailMetadataNotice = ''; this.detailMetadataLoading = false; this.allowsDetailAttachments = undefined; this.detailModels = []; this.detailSupportsModels = false; this.submittedModel = undefined;
      this.detailChoice = {ref:'',version:'',thinking:''}; this.detailChanges = {notices:[],pending:''};
      if (!this.currentId) { this.homeAttachments = this.attachments.slice(); }
      else if (this.attachments.length) { this.sessionAttachments.set(this.currentId,this.attachments.slice()); }
      else { this.sessionAttachments.delete(this.currentId); }
      this.currentId = id;
      if (fresh) { this.homeAttachments = []; this.writeDraft('',''); }
      this.replaceDraft(fresh ? '' : this.readDraft(id));
      this.attachments = !id ? this.homeAttachments.slice() : (this.sessionAttachments.get(id) ?? []).slice();
      this.editorGeneration++;
    }
    this.editing = false;
    this.settle(false);
    const session = this.current();
    if (id && session?.deviceId && this.remoteIds.has(id)) {
      settingsConversation.navigate(session.deviceId,session.agentId || 'main',id);
      settingsConversation.observeRun(session.deviceId,id,session.runId,session.runStatus,session.agentId);
    } else if (!id && this.selectedDesktop && !this.cloudLocation) {
      settingsConversation.navigate(this.selectedDesktop,this.chosenAgent || this.agentCatalog?.defaultAgentId || 'main');
    } else settingsConversation.clear();
    if (this.remoteIds.has(id)) { this.refreshCatalog(); this.restoreHistory(id); }
    else if (!id) { this.recoverHome(); }
  }

  @State pendingText?:PendingText = undefined;
  @State @Watch('syncCameraDrafts') outgoingTurn?:DesktopOutgoingTurn = undefined;
  @State sendingText:boolean = false;
  @State textStatus:string = '';
  private sendEpoch:number = 0;
  private sendPoll:number = -1;
  private checkBackoff:number = 0;
  private uploadKey:string = '';
  private uploadDraft:string = '';

  private desktopDisplayMessages():ConversationMessage[] {
    const rows = this.current()?.messages || [];
    const turn = this.outgoingTurn;
    return turn && turn.scope === this.historyScope && turn.session === this.currentId &&
      turn.device === (this.current()?.deviceId || this.selectedDesktop) ? turn.forDisplay(rows) : rows;
  }

  private submittedAttachmentIds():string[] {
    const turn = this.outgoingTurn;
    if (!this.currentId || !turn || turn.session !== this.currentId || turn.scope !== this.historyScope ||
        turn.device !== this.current()?.deviceId) return [];
    return (turn.user.attachments || []).map(item => item.id);
  }

  private restoreOutgoing(pending:PendingText):void {
    if (this.outgoingTurn?.commandId === pending.id) return;
    // A recovered message may still have its saved pre-send text in the editor.
    if (pending.session && this.currentId === pending.session && this.draft === pending.draft) {
      this.replaceDraft('');
    }
    const files:HomeAttachment[] = (pending.attachmentIds || []).map((id,index) =>
      this.attachments.find(file => file.id === id) || {id,uri:'',label:pending.attachmentLabels?.[index] || this.tr('文件'),image:false});
    const turn = new DesktopOutgoingTurn(this.historyScope,pending.device,pending.session,pending.id,pending.draft,files,
      pending.session && pending.baselineOrdinal === undefined ? this.current()?.messages || [] : [],pending.previousRun,pending.baselineOrdinal);
    turn.commandId = pending.id;
    this.outgoingTurn = turn;
  }

  private leaveTextSend():void {
    this.checkBackoff = 0;
    this.clearInputSync();
    this.sendEpoch++; clearTimeout(this.sendPoll); this.cancelLive(); this.liveStale = false;
    this.clearSnapshotRetry();
    if (!this.outgoingTurn?.commandId) {
      if (this.sendingText && this.currentId && this.outgoingTurn?.session === this.currentId &&
          this.outgoingTurn.scope === this.historyScope && !this.draft) {
        this.replaceDraft(this.readDraft(this.currentId));
      }
      this.outgoingTurn = undefined;
    }
    this.pendingText = undefined; this.sendingText = false; this.textStatus = '';
  }

  private inputConflict?:InputBaseline;
  @State private inputSyncing:boolean = false;
  @State private inputSyncPaused:boolean = false;
  @State private resendPending:boolean = false;
  private syncTimer:number = -1;
  private resendTimer:number = -1;
  private resendFiles:string = '';
  private resendAction?:()=>void;

  private attachmentKey():string {
    return JSON.stringify(this.attachments.map(item => item.id));
  }

  private cancelResend():void {
    clearTimeout(this.resendTimer);
    this.resendPending = false;
    this.resendAction = undefined;
  }

  private pauseInputSync():void {
    this.cancelResend();
    clearTimeout(this.syncTimer);
    this.inputSyncPaused = this.inputSyncing;
  }

  private clearInputSync():void {
    this.pauseInputSync();
    this.inputSyncing = false;
    this.inputSyncPaused = false;
    this.inputConflict = undefined;
  }

  private resolveInputSync(control:StopTarget):void {
    if (!this.inputConflict || !inputAdvanced(this.inputConflict,control)) return;
    const send = this.resendAction;
    this.clearInputSync();
    // Finish applying the new control and release the read lock before submission.
    if (send) Promise.resolve().then(send);
  }

  private syncRejectedInput(base:InputBaseline):void {
    if (base.session !== this.currentId || base.device !== this.current()?.deviceId) return;
    this.clearInputSync();
    if (inputAdvanced(base,this.liveControl)) return;
    this.inputConflict = base;
    this.inputSyncing = true;
    this.retryInputSync(0);
  }

  private retryInputSync(attempt:number):void {
    clearTimeout(this.syncTimer);
    const base = this.inputConflict;
    if (!base) return;
    if (!this.pageVisible || !this.inForeground) { this.pauseInputSync(); return; }
    this.inputSyncPaused = false;
    const target = this.liveControl;
    if (target && target.session === base.session && target.device === base.device && this.pickerOnline) {
      this.readLive(target,this.historyEpoch,1000);
    }
    if (attempt < inputRetryDelays.length) {
      this.syncTimer = setTimeout(() => this.retryInputSync(attempt+1),inputRetryDelays[attempt]);
    } else this.inputSyncPaused = true;
  }

  private refreshBeforeResend(base:InputBaseline,dictated:boolean):void {
    const epoch = this.sendEpoch, scope = this.historyScope, draft = this.draft;
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const files = this.attachmentKey();
    this.resendFiles = files;
    this.resendPending = true;
    this.resendAction = ():void => {
      if (epoch !== this.sendEpoch || scope !== this.historyScope || !this.pageVisible || !this.inForeground ||
          conn !== AppStorage.get<InputConnection>('remoteInputConnection') || this.currentId !== base.session ||
          this.draft !== draft || files !== this.attachmentKey() || !inputAdvanced(base,this.liveControl)) return;
      this.submitText(false,false,dictated);
    };
    this.resendTimer = setTimeout(() => {
      this.cancelResend();
      this.getUIContext().getPromptAction().showToast({message:this.tr('消息未发送，草稿已保留，请稍后重试。')});
    },inputSendTimeout);
    this.retryInputSync(0);
  }

  private remoteTextEnabled():boolean {
    const target = this.liveControl;
    return this.pickerOnline && !this.desktopLock() && !this.resendPending && !!target && target.session === this.currentId && !this.pendingText && !this.sendingText &&
      !this.liveStale && !this.messageReadFailed && !this.readingMessages && !this.catalogError && !this.catalogBusy &&
      canContinue(target,this.findDesktop(target.device));
  }

  private recoverText():void {
    if (this.sendingText || !this.liveControl) { return; }
    try {
      this.pendingText = this.draftDatabase().pending(this.historyScope,this.currentId,this.liveControl.device);
      if (this.pendingText) { this.restoreOutgoing(this.pendingText); this.queueTextCheck(); }
    } catch (_) { this.messageReadFailed = true; }
  }

  private queueTextCheck(delay?:number):void {
    clearTimeout(this.sendPoll);
    const pending = this.pendingText;
    if (!pending || !this.pageVisible || !this.inForeground) return;
    const epoch = this.sendEpoch;
    this.sendPoll = setTimeout(() => {
      if (this.sendEpoch===epoch && this.pendingText?.id===pending.id && this.pageVisible && this.inForeground &&
        this.historyScope && this.currentId===pending.session &&
        (pending.session ? this.liveControl?.device===pending.device :
          !this.cloudLocation && !this.homeCloud.length && this.selectedDesktop===pending.device)) this.submitText(true,true);
    },delay ?? (!pending.session && pending.delivery==='unconfirmed' ? 250 : 1500));
  }

  private recoverHome():void {
    if (this.currentId || !this.historyScope) return;
    const device = this.cloudLocation || this.homeCloud.length ? '' : this.selectedDesktop;
    if (this.pendingText && this.pendingText.device !== device) {
      this.leaveTextSend();
      this.outgoingTurn = undefined;
    }
    if (!device || this.sendingText) return;
    try {
      this.pendingText = this.draftDatabase().pending(this.historyScope,'',device);
      if (this.pendingText) { this.restoreOutgoing(this.pendingText); this.queueTextCheck(); }
    } catch (_) { this.getUIContext().getPromptAction().showToast({message:'任务状态读取失败，请稍后重试'}); }
  }

  private agentBlocked():string {
    if (this.currentId || this.cloudLocation || !this.agentCatalog) return '';
    return homeAgentRestriction(this.selectedDesktop,this.chosenAgent,this.agentCatalog,this.sessions);
  }
  private homeRemoteEnabled():boolean {
    return this.pickerOnline && this.desktopState()?.kind === 'ready' && !!this.historyScope && !this.agentBlocked() &&
      !this.pendingText && !this.sendingText && !this.catalogBusy && !this.catalogError &&
      canCreate(this.findDesktop(this.selectedDesktop));
  }

  private releaseSubmittedFiles(ids:string[]):void {
    if (ids.length && this.attachments.some(item => ids.includes(item.id))) {
      this.attachments = this.attachments.filter(item => !ids.includes(item.id));
    }
  }

  private openCreated(pending:PendingText,id:string,run?:string):void {
    const agent = this.activeAgent();
    const existing = this.sessions.find(s => s.id === id);
    if (existing && existing.deviceId !== pending.device) { throw new Error('新会话的电脑信息不匹配'); }
    const session:LocalConversation = existing ?? {id,title:pending.draft.trim().slice(0,32) || pending.attachmentLabels?.[0] || '新任务',deviceId:pending.device,
      deviceName:this.findDesktop(pending.device)?.name,agentId:pending.agentId,agentName:pending.agentName,
      agentIcon:agent?.agentId === pending.agentId ? agent?.icon : undefined,runId:run,runStatus:'queued',
      messages:[]};
    this.restoreOutgoing(pending);
    this.outgoingTurn!.session = id;
    this.outgoingTurn!.runId = run;
    this.releaseSubmittedFiles(pending.attachmentIds || []);
    this.draftDatabase().finishPending(this.historyScope,pending);
    if (this.draft === pending.draft) { this.cancelDraftSave(); this.writeDraft('',''); this.replaceDraft(''); }
    this.catalogEpoch++; this.syncingHistory = false; this.catalogRead = undefined; this.catalogMore = false; this.catalogCount = 0;
    this.createdSession = id; this.awaitingCreatedSnapshot = id; this.remoteIds.add(id);
    if (!existing) { this.sessions = [session].concat(this.sessions); }
    this.selectSession(id);
  }

  private async submitText(checkOnly:boolean = false,automatic:boolean = false,dictated:boolean = false):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const home = !this.currentId;
    const target:StopTarget | undefined = home ? {session:'',device:checkOnly && this.pendingText ? this.pendingText.device : this.selectedDesktop,run:'',status:''} : this.liveControl;
    const device = target && this.findDesktop(target.device);
    if (checkOnly && home && (this.cloudLocation || this.homeCloud.length || this.selectedDesktop!==target?.device)) return;
    if (!conn || !target || (!checkOnly && !device) || this.sendingText ||
      (checkOnly ? !this.pendingText : !(home ? this.homeRemoteEnabled() : this.remoteTextEnabled()))) { return; }
    if (!home && !checkOnly && this.inputConflict) {
      this.refreshBeforeResend(this.inputConflict,dictated);
      return;
    }
    const selection:HomeSelection | undefined = home ? {selected:this.chosenAgent,catalog:this.agentCatalog,model:this.homeModel,initialPermissionPreset:this.initialPermission} : undefined;
    const detail = home ? undefined : this.detailChoice;
    const selectedFiles = this.attachments.slice();
    clearTimeout(this.sendPoll);
    const epoch = this.sendEpoch;
    const scope = this.historyScope;
    const draft = this.draft;
    const current = ():boolean => epoch === this.sendEpoch && this.currentId === target.session && this.pageVisible &&
      scope === this.historyScope && conn === AppStorage.get<InputConnection>('remoteInputConnection');
    const atTarget = ():boolean => current() && this.inForeground && scope===JSON.stringify([conn.origin,conn.owner]) &&
      (home ? !this.cloudLocation && !this.homeCloud.length && this.selectedDesktop===target.device :
        this.liveControl?.session===target.session && this.liveControl.device===target.device);
    const request = settingsRequest(conn,current);
    let pending = this.pendingText;
    let posting = false;
    let applied = false;
    let deferredCheck = false;
    if (!checkOnly) this.checkBackoff = 0;
    const submit = checkOnly ? undefined : analytics.begin('input_submit',{'operation':'submit','page':home ? 'new_task' : 'conversation',
      'conversation_state':home ? 'new' : 'continue','input_mode':dictated ? 'voice' : 'text','attachment_count':String(selectedFiles.length)});
    submit?.record('dispatch','started');
    this.sendingText = true;
    if (!checkOnly) {
      this.textStatus = '';
      this.outgoingTurn = new DesktopOutgoingTurn(scope,target.device,target.session,util.generateRandomUUID(),draft,selectedFiles,
        this.current()?.messages || [],target.run);
      if (!home && draft) {
        this.cancelDraftSave();
        this.writeDraft(target.session,draft);
        this.replaceDraft('');
        this.editorGeneration++;
      }
    }
    this.requestNotificationAccess();
    try {
      if (!checkOnly) {
        const ready = ():boolean => current() && this.pickerOnline !== false && (home ? this.selectedDesktop === target.device &&
          this.initialPermission === selection?.initialPermissionPreset && this.homeModel === selection?.model && this.chosenAgent === selection?.selected && this.agentCatalog === selection?.catalog && canCreate(this.findDesktop(target.device)) :
          !this.liveStale && !this.messageReadFailed && this.detailChoice === detail && !!this.liveControl && this.liveControl.version === target.version && this.liveControl.inputVersion === target.inputVersion &&
          canContinue(this.liveControl,this.findDesktop(target.device))) && (!home || selectedFiles.length === this.attachments.length) &&
          selectedFiles.every((f,i) => f.id === this.attachments[i]?.id);
        const uploadKey = JSON.stringify([scope,target.device,target.session,draft,selectedFiles.map(f=>f.id)]);
        const resume = uploadKey === this.uploadKey;
        if (!resume) { this.uploadKey = uploadKey; this.uploadDraft = util.generateRandomUUID(); }
        const uploadId = this.uploadDraft;
        const files:AttachmentSubmission | undefined = selectedFiles.length ? {ids:selectedFiles.map(f=>f.id),
          labels:selectedFiles.map(f=>f.label),images:selectedFiles.some(f=>f.image),draftId:uploadId,
          upload:() => uploadInputs(conn,target.device,uploadId,selectedFiles,ready,(done,total) => {
            if (ready()) { this.textStatus = '正在上传附件 '+Math.floor(done*100/total)+'%'; }
          },this.host().cacheDir,resume,this.desktopDrafts)} : undefined;
        pending = await prepareText(request,target,device!,draft,() => util.generateRandomUUID(),ready,
          () => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),ms => new Promise<void>(resolve => setTimeout(resolve,ms)),selection,files,detail,
          (status:string)=>{ if (ready()) this.textStatus = status; });
        if (!ready()) { return; }
        this.draftDatabase().write(this.draftOwner,target.session,home ? this.draft : this.draft || draft);
        pending.baselineOrdinal = this.outgoingTurn?.baselineOrdinal;
        pending.previousRun = target.run;
        this.draftDatabase().savePending(scope,pending);
        if (home) this.initialPermission = '';
        this.pendingText = pending;
        submit?.record('local_result','accepted',{'command_id':pending.id});
        this.textStatus = '正在提交';
        if (this.outgoingTurn) this.outgoingTurn.commandId = pending.id;
        if (!home) {
          this.detailChanges = {notices:this.detailChanges.notices,pending:''};
          if (detail?.ref && target.inputVersion) {
            this.submittedModel = {command:pending.id,session:target.session,inputVersion:target.inputVersion,ref:detail.ref,thinking:detail.thinking,applied:false};
          }
        }
      }
      if (!pending || pending.device !== target.device || pending.session !== target.session) { return; }
      posting = !checkOnly;
      const command = pending;
      if (posting) settingsConversation.submitted(command.device,
        command.agentId || (home ? this.chosenAgent || this.agentCatalog?.defaultAgentId : this.current()?.agentId) || 'main',
        command.session,command.id);
      const originalId = command.id;
      const originalBody = command.body;
      const sameTarget = ():boolean => atTarget() && target.device===command.device && target.session===command.session &&
        this.pendingText?.id===originalId && this.pendingText.body===originalBody;
      const raw = posting ? await request('/api/remote/v1/commands',command.body) :
        await recoverDesktopSend(command,{
          read:settingsRequest(conn,sameTarget),current:sameTarget,
          allowed:(control?:string,input?:string):boolean => {
            const latest = this.findDesktop(command.device);
            if (home) return canCreate(latest) && (this.chosenAgent || this.agentCatalog?.defaultAgentId || 'main')===(command.agentId || 'main');
            return !!this.liveControl && !this.liveStale && !this.messageReadFailed &&
              this.liveControl.version===control && (!input || input===(this.liveControl.inputVersion || '0')) &&
              canContinue(this.liveControl,latest);
          },
          claim:() => this.draftDatabase().sealPending(scope,command,'retried'),
          post:(guard:()=>boolean) => settingsRequest(conn,guard)('/api/remote/v1/commands',originalBody),
          now:() => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
          wait:(ms:number) => new Promise<void>(resolve => setTimeout(resolve,ms)),
          recheck:(ms:number) => { deferredCheck = true; this.queueTextCheck(ms); }
        });
      posting = false;
      if (!current() || checkOnly && !sameTarget()) { return; }
      const receipt = parseSend(raw,pending);
      submit?.command(receipt.status,receipt.commandId);
      this.checkBackoff = 0;
      settingsConversation.observe(receipt.commandId,receipt.sessionId,receipt.runId,receipt.status,receipt.executionTarget?.agentId);
      if (pending.delivery==='unconfirmed') {
        // A valid receipt permanently disables re-submission, including after restart.
        try {
          if (!this.draftDatabase().sealPending(scope,pending,'confirmed')) throw new Error('发送结果待确认，草稿已保留');
        }
        finally { pending.delivery = 'confirmed'; }
      }
      if (receipt.runId && this.outgoingTurn) this.outgoingTurn.runId = receipt.runId;
      if (receipt.status === 'rejected' || receipt.status === 'expired') {
        this.draftDatabase().finishPending(scope,pending); this.pendingText = undefined;
        if (!home && (receipt.error?.code === inputVersionCode || receipt.error?.reason === inputVersionReason)) {
          throw new InputVersionConflict();
        }
        throw new Error(commandErrorMessage(receipt.error?.code,receipt.error?.message || '消息未发送，草稿已保留。'));
      }
      this.textStatus = receipt.status === 'received' ? '电脑已接收' : receipt.status === 'accepted' ? '等待电脑接收' :
        receipt.status === 'applied' ? '命令已应用，等待任务状态更新' : '结果待核对';
      if (home) {
        if (receipt.sessionId) { this.openCreated(pending,receipt.sessionId,receipt.runId); }
        else if (receipt.status === 'applied') { throw new Error('服务端未返回会话信息，请稍后重试。'); }
        else { this.queueTextCheck(); }
        return;
      }
      this.releaseSubmittedFiles(confirmedDraftIds(pending,receipt.commandId,receipt.status));
      if (receipt.status === 'applied') {
        applied = true;
        if (this.submittedModel?.command === pending.id) { this.submittedModel.applied = true; this.reconcileModel(); }
        // The composer may already be editing or picking files for the next turn.
        if (!this.draft) this.writeDraft(target.session,'');
        const base = JSON.parse(pending.body) as Record<string,Object>;
        if (receipt.runId && (target.run === receipt.runId || this.current()?.messages.some(m => m.runId === receipt.runId)) ||
          !receipt.runId && target.version !== base.expectedControlVersion) {
          this.draftDatabase().finishPending(scope,pending); this.pendingText = undefined;
        }
        this.scheduleLive();
        if (this.pendingText) { this.queueTextCheck(); }
      } else { this.queueTextCheck(); }
    } catch (e) {
      submit?.failure(e as Error);
      if (!current() || (checkOnly || home && !pending) && !atTarget()) { return; }
      if (detail?.ref && !this.pendingText && e instanceof ModelSelectionUnavailable) {
        this.loadDetailModels(conn,target);
        this.showSubmissionError(e.message);
        return;
      }
      if (pending && this.pendingText?.id===pending.id && (posting && e instanceof SettingsRejected && e.code!==47011 ||
          checkOnly && e instanceof UnsentCommand)) {
        this.draftDatabase().finishPending(scope,pending); this.pendingText = undefined;
      }
      if (!home && !this.pendingText && (e instanceof InputVersionConflict ||
          e instanceof SettingsRejected && (e.code === inputVersionCode || e.message === inputVersionReason))) {
        this.textStatus = '';
        this.syncRejectedInput(pending ? submittedInput(pending) : target);
        return;
      }
      if (this.pendingText) {
        if (!checkOnly) this.queueTextCheck();
        else if (!deferredCheck && this.pendingText.id===pending?.id &&
          (!(e instanceof SettingsRejected) || e.httpStatus===429 || e.code===47011)) {
          // Status reads can fail while normal session snapshots keep arriving.
          // Keep the original command and let its existing recovery policy decide
          // whether a replay is ever safe. Respect explicit expiry rechecks.
          this.checkBackoff = Math.min(30000,(this.checkBackoff || 1500)*2);
          this.queueTextCheck(this.checkBackoff);
        }
        if (automatic) return;
      }
      const reason = this.pendingText ? '发送结果待确认，草稿已保留' :
        commandErrorMessage(e instanceof SettingsRejected ? e.code : undefined,(e as Error).message,e as Error);
      if (!pending && !checkOnly && this.pageVisible && this.inForeground) this.showSubmissionError(reason,home);
      else this.getUIContext().getPromptAction().showToast({message:this.tr(reason)});
    } finally {
      if (epoch===this.sendEpoch && this.currentId===target.session && scope===this.historyScope) {
        // Preparation may also return early when the selected inputs change.
        if (!this.pendingText && !applied) {
          this.outgoingTurn = undefined;
          if (!home && !this.draft) this.draft = pending?.draft || draft;
        }
        this.sendingText = false;
        // Authorization can replace the connection while a status read is in flight.
        const latest = AppStorage.get<InputConnection>('remoteInputConnection');
        if (latest && latest!==conn && scope===JSON.stringify([latest.origin,latest.owner]) &&
          this.pendingText && this.pendingText.id===pending?.id) this.queueTextCheck();
      }
    }
  }

  private sendLocal(): void {
    if (!localPreview || this.sessionReadOnly() || this.streaming() || (!this.draft.trim() && !this.attachments.length)) { return; }
    const message: ConversationMessage = { messageId: String(++this.nextId), role: 'user',
      text: this.draft.trim(), attachments: this.attachments.slice() };
    const current = this.current();
    const id = current?.id ?? util.generateRandomUUID();
    const session: LocalConversation = { id: id, updatedAt:new Date().toISOString(), runStatus:'running', title: current?.title || this.draft.trim().slice(0, 32) || this.attachments[0].label,
      agentIcon:current ? current.agentIcon : this.activeAgent()?.icon,agentId:current ? current.agentId : this.activeAgent()?.agentId, agentName:current ? current.agentName : this.activeAgentLabel(), deviceId:current?.deviceId ?? (this.selectedDesktop || undefined), deviceName:current?.deviceName ?? this.selectedDesktopName(),
      tools: current?.tools, messages: (current?.messages ?? []).concat([message]) };
    this.sessions = [session].concat(this.sessions.filter((item: LocalConversation) => item.id !== id));
    this.cancelDraftSave();
    this.writeDraft(this.currentId,'');
    if (!current) { this.homeAttachments = []; }
    this.currentId = id;
    this.editorGeneration++;
    this.playReply(id);
    this.replaceDraft('');
    this.attachments = [];
  }

  aboutToAppear(): void {
    if (this.businessAccount && !localPreview) {
      feedbackDiagnostics.configure(this.host().cacheDir,this.businessAccount);
      feedbackDiagnostics.record(this.businessAccount,'app_started');
    }
    this.host().getApplicationContext().eventHub.on('lobsterForeground',this.appForeground);
    this.host().getApplicationContext().eventHub.on('cloudTaskRetired',this.onCloudRetired);
    this.host().getApplicationContext().eventHub.on('lobsterBackground',this.appBackground);
    if (localPreview) {
      this.sessions = [{ id: 'example', updatedAt:new Date().toISOString(), title: '示例对话', messages: [
        { messageId: 'sample-user', role: 'user', text: '帮我整理今天的待办。' },
        { messageId: 'sample-answer', role: 'assistant', blocks: [
          { type: 'markdown', text: '今天有两件待办，见[初版待办清单](sandbox:/mnt/data/今日待办.md)。' },
          { type: 'text', text: '1. 确认需求范围。\n2. 整理会议纪要。' },
          {type:'artifact',artifactId:'sample-tasks',artifactVersion:'1',referenceMode:'pinned',name:'今日待办.md',mimeType:'text/markdown',sizeBytes:67,availability:'ready'}
        ] },
        { messageId:'sample-update',role:'assistant',blocks:[{type:'markdown',text:'已整理好[更新后的清单](今日待办.md)。'},
          {type:'artifact',artifactId:'sample-tasks',artifactVersion:'2',referenceMode:'pinned',name:'今日待办.md',mimeType:'text/markdown',sizeBytes:82,availability:'ready'}] }
      ] }];
    }
    if (localPreview && AppStorage.get<boolean>('desktopCatalogSample') && this.sessions.length) {
      this.sessions[0].deviceId = 'sample-sync';
      this.sessions[0].deviceName = '示例电脑';
    }
    if (localPreview && AppStorage.get<boolean>('originalDownloadSample')) {
      const file = archiveSample();
      this.sessions = [{id:file.session, title:'原件下载测试', messages:[{messageId:'sample-reply', role:'assistant',
        blocks:[{type:'artifact', artifactId:file.id, artifactVersion:file.version, name:file.name, mimeType:file.mime,
          sizeBytes:file.size, availability:'ready', referenceMode:'pinned'}]}]}];
      this.currentId = file.session;
    }
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
    this.getUIContext().getFont().registerFont({ familyName: 'HomeHeading', familySrc: $rawfile('home_heading_sc_bold.otf') });
  }

  @State @Watch('scheduleDraftSave') draft: string = '';
  @State editorGeneration: number = 0;
  private homeAttachments: HomeAttachment[] = [];
  @State @Watch('syncCameraDrafts') private sessionAttachments:Map<string,HomeAttachment[]> = new Map();
  private draftOwner: string = '';
  private draftStore?: ConversationDrafts;
  private draftTimer: number = -1;
  private savedDraft: string = '';
  private readonly draftMemory: Map<string,string> = new Map();
  private draftAccountRequest: number = 0;

  private setDraftOwner(owner: string): void {
    if (owner === this.draftOwner) { return; }
    this.flushDraft();
    this.draftMemory.clear(); this.sessionAttachments.clear();
    this.homeAttachments = [];
    this.attachments = [];
    this.editorGeneration++;
    this.draftOwner = owner;
    this.replaceDraft(this.readDraft(this.currentId));
  }

  private draftDatabase(): ConversationDrafts {
    if (!this.draftStore) throw new Error(this.tr('草稿读取失败，请稍后重试'));
    return this.draftStore;
  }

  private readDraft(id: string): string {
    const cached = this.draftMemory.get(id);
    if (cached !== undefined) { return cached; }
    if (!this.draftOwner) { return ''; }
    try { return this.draftDatabase().read(this.draftOwner,id); }
    catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('草稿读取失败，请稍后重试')}); return ''; }
  }

  private writeDraft(id: string, value: string): void {
    this.draftMemory.set(id,value);
    if (!this.draftOwner) { return; }
    try { this.draftDatabase().write(this.draftOwner,id,value); }
    catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('草稿保存失败，请稍后重试')}); }
  }

  private replaceDraft(value: string): void {
    this.savedDraft = value;
    this.draft = value;
  }

  private cancelDraftSave(): void { clearTimeout(this.draftTimer); this.draftTimer = -1; }
  private flushDraft(): void {
    if (this.draftTimer === -1) { return; }
    this.cancelDraftSave();
    this.writeDraft(this.currentId,this.draft);
    this.savedDraft = this.draft;
  }
  private scheduleDraftSave(): void {
    this.cancelResend();
    this.cancelDraftSave();
    if (this.draft === this.savedDraft) { return; }
    this.draftTimer = setTimeout(() => this.flushDraft(),250);
  }
  onPageHide(): void {
    this.pauseInputSync();
    this.stores.hide();
    this.host().getApplicationContext().eventHub.emit('lobsterIndexHidden');
    this.pageVisible = false; this.shellBars.hide();
    this.stopRealtime();
    this.deleteDialog?.close();
    this.stopPickerMonitor();
    clearTimeout(this.awardTimer); this.awardCredits = ''; this.awardFailed = false; clearInterval(this.giftTimer); this.giftEpoch++; this.giftClaiming = false; this.giftBusy = false; this.gift = undefined;
    this.editorGeneration++;
    const target = this.liveControl;
    const session = this.current();
    this.resumeTarget = target && session && terminalRunStatuses.includes(target.status) &&
      !this.liveStale && !this.messageReadFailed && !this.snapshotUnverified && !this.partialHistory &&
      !this.readingMessages && !this.pendingText && !this.sendingText && !detailHasStreaming(session) ? target : undefined;
    this.leaveTextSend(); this.pageVisible = false; clearTimeout(this.stopPoll);
    this.historyEpoch++; this.liveControl = undefined; this.readingMessages = false;
    this.flushDraft();
  }
  private focusAfterCase: boolean = false;
  @State statusHighlighted:boolean = false;
  @State statusRetryDevice:string|undefined = undefined;
  private statusHighlightTimer:number = -1;
  private highlightHomeStatus():void {
    this.statusHighlighted = true; clearTimeout(this.statusHighlightTimer);
    this.statusHighlightTimer = setTimeout(() => { this.statusHighlighted = false; },550);
  }
  private detailPlaceholder():DetailPlaceholder|undefined {
    const session = this.current();
    if (!session || !this.remoteIds.has(session.id)) return undefined;
    const device = this.findDesktop(session.deviceId || '');
    return emptyDetail({device,name:session.deviceName,language:this.language,online:this.pickerOnline,
      baseline:this.liveControl?.session===session.id,reading:this.readingMessages,partial:!!this.partialHistory,
      error:!!this.snapshotError || this.messageReadFailed,code:this.snapshotCode,
      expected:this.sendingText || !!this.pendingText || this.outgoingTurn?.session===session.id ||
        this.awaitingCreatedSnapshot===session.id,
      content:!!session.messages.length || !!session.tools?.length,earlier:!!this.beforeMessage,
      status:session.runStatus,label:this.liveControl?.runLabel ?? session.statusLabel});
  }
  private detailControlState():string {
    const target = this.liveControl;
    if (!target || !this.current()?.messages.length || this.currentId!==target.session || !this.pickerOnline ||
        this.snapshotUnverified || this.liveStale || this.partialHistory || this.messageReadFailed || this.readingMessages ||
        this.sendingText || this.pendingText || this.awaitingCreatedSnapshot===target.session) return '';
    const device = this.findDesktop(target.device);
    return detailControlNotice(device,canContinue(target,device),target.status);
  }
  private hideDesktopComposer():boolean {
    if (!this.currentId) return false;
    if (this.questionReplyFocused) return true;
    const state = this.detailPlaceholder()?.kind;
    return !this.draft.trim() && !this.attachments.length && (state==='retired' || state==='offline' || state==='disabled');
  }
  private offlineDetail():boolean {
    const session = this.current();
    if (!session || !this.remoteIds.has(session.id) || !this.pickerOnline || this.questionReplyFocused ||
      this.awaitingCreatedSnapshot===session.id || this.showRemoteStop()) return false;
    const placeholder = this.detailPlaceholder();
    if (placeholder && placeholder.kind!=='empty') {
      return placeholder.kind==='offline' && (!!this.draft || !!this.attachments.length);
    }
    return this.findDesktop(session.deviceId || '')?.connectionStatus==='offline';
  }
  private async recheckDetail(id:string):Promise<void> {
    if (!this.pickerOnline || this.currentId!==id || this.readingMessages || this.catalogBusy ||
        this.snapshotUnverified || !this.remoteIds.has(id) || this.detailPlaceholder()?.kind==='retired') return;
    const epoch = this.historyEpoch;
    playTapFeedback();
    await this.refreshCatalog();
    // Going online can already have started a fresh read in refreshCatalog.
    if (this.currentId===id && this.pageVisible && this.inForeground && this.historyEpoch===epoch &&
        this.pickerOnline && !this.liveControl && !this.readingMessages && this.remoteIds.has(id)) this.retrySnapshot(id);
  }
  private retryDetailDevice(id:string):void {
    if (this.currentId!==id || this.statusRetryDevice!==undefined || !this.pickerOnline) return;
    const deviceId = this.current()?.deviceId;
    if (!deviceId) return;
    playTapFeedback();
    this.retryHomeDesktop(deviceId);
  }
  private desktopPlaceholder():string {
    const locked = this.desktopLock();
    if (locked) return locked;
    const agent = this.composerAgentInfo();
    return !agent.main && agent.label ? this.tr('向 %@ 发送任务…').replace('%@',()=>agent.label) : '分配一个任务或提问任何问题';
  }
  private desktopState():HomeDesktopState|undefined {
    if (this.currentId || this.cloudLocation || !this.accountLabel && !this.businessAccount && !this.remoteAccount ||
        localPreview && !this.remoteAccount && !AppStorage.get<boolean>('desktopCatalogSample')) return undefined;
    const device = this.findDesktop(this.selectedDesktop);
    const waiting = this.capsLoading && !this.deletionCaps && canCreate(device);
    return homeDesktopState(device,this.pickerOnline,waiting || this.catalogBusy && !this.catalogLoaded,
      !!(this.catalogError || this.remoteConnectionError),this.deletionCaps?.features?.textInput === true && this.deletionCaps.features.sessionControl === true);
  }
  private desktopLock():string {
    if (this.remoteIds.has(this.currentId)) {
      if (this.showRemoteStop()) return '';
      return desktopConversationLock(this.findDesktop(this.current()?.deviceId || ''),this.pickerOnline);
    }
    return this.locationLoading && !this.locationAccess ? '' : this.desktopState()?.placeholder || '';
  }
  private desktopEditorLocked():boolean {
    // The user can keep editing an existing draft while the computer is offline.
    // Sending still requires a ready target, even for an attachment-only draft.
    return !this.draft.length && !this.attachments.length && !!this.desktopLock();
  }
  private explainDesktopLock():void {
    if (!this.desktopEditorLocked()) return;
    playTapFeedback();
    if (!this.currentId) {
      this.highlightHomeStatus();
      return;
    }
    this.getUIContext().getPromptAction().showToast({message:this.tr(this.desktopLock())});
  }
  private async retryHomeDesktop(deviceId:string = this.selectedDesktop):Promise<void> {
    if (!this.pickerOnline) { this.getUIContext().getPromptAction().showToast({message:this.tr('网络不可用，请检查网络连接。')}); return; }
    if (this.statusRetryDevice !== undefined) return;
    const scope = this.historyScope;
    this.statusRetryDevice = deviceId;
    try {
      if (!desktopConnection()) await accountService.syncConnections?.(true);
      if (scope !== this.historyScope || this.statusRetryDevice === undefined) return;
      const connection = desktopConnection();
      if (!connection) { this.finishDesktopRetry('请稍后再试'); return; }
      if (!this.deletionCaps?.features?.textInput || !this.deletionCaps.features.sessionControl) {
        this.waitingRetryCaps = true;
        try { await this.refreshCapabilities(connection,true); }
        finally { if (scope === this.historyScope) this.waitingRetryCaps = false; }
        if (scope !== this.historyScope || this.statusRetryDevice === undefined) return;
      }
      if (!this.catalogBusy) await this.refreshCatalog();
    } catch (_) { if (scope === this.historyScope) this.finishDesktopRetry('请稍后再试'); }
  }
  private finishDesktopRetry(error:string):void {
    const id = this.statusRetryDevice;
    if (id === undefined) return;
    this.statusRetryDevice = undefined;
    if (!this.pageVisible || !this.inForeground) return;
    const device = this.findDesktop(id || this.selectedDesktop);
    let message = error;
    if (!message) {
      if (id && !device) message = '设备已移除';
      else if (device && canCreate(device) && this.deletionCaps?.features?.textInput && this.deletionCaps?.features?.sessionControl) message = '电脑已上线';
      else if (device && syncOnly(device)) message = '电脑端仍未开启手机远程控制';
      else if (device?.connectionStatus === 'offline') message = '电脑仍处于离线状态';
      else message = '电脑暂未就绪，请稍后重试';
    }
    this.getUIContext().getPromptAction().showToast({message:this.tr(message)});
  }
  private chooseHomeCase(item:HomeCase):void {
    playTapFeedback();
    const category = capabilities[this.category];
    const index = category.cases.findIndex(c => c.title === item.title);
    if (index >= 0) analytics.record('recommendation',{'recommendation_id':category.id,'example_id':category.id+'.'+(index+1)});
    const selection = chooseCasePrompt(this.desktopState(),!!this.locationAccess,
      this.cloudLocation ? this.cloudDraft : this.draft,this.tr(item.prompt));
    this.showCases = false;
    if (selection.warning) {
      this.highlightHomeStatus();
      this.getUIContext().getPromptAction().showToast({message:this.tr(selection.warning)});
      return;
    }
    this.editorGeneration++;
    if (this.cloudLocation) this.cloudDraft = selection.draft;
    else this.draft = selection.draft;
    this.focusAfterCase = true;
  }
  @State category: number = 0;
  @State showCases: boolean = false;
  @State editing: boolean = false;
  @StorageProp('keyboardVisible') keyboardVisible:boolean = false;
  @StorageProp('appFontScale') private caseFontScale:number = 1;
  private readonly caseTabScroller:Scroller = new Scroller();
  private readonly caseContentScroller:Scroller = new Scroller();

  private caseTabsSegmented():boolean {
    if (largeCaseText(this.caseFontScale)) return false;
    const ui = this.getUIContext();
    let longest = 0;
    for (const item of capabilities) {
      const size = ui.getMeasureUtils().measureTextSize({textContent:this.tr(item.title),fontSize:'13.5fp',fontWeight:600});
      longest = Math.max(longest,ui.px2vp(Number(size.width)));
    }
    return caseTabsFit(this.overlayWindowWidth,this.caseFontScale,longest,capabilities.length);
  }

  private chooseCaseCategory(index:number,scrolling:boolean):void {
    if (this.category === index) return;
    playTapFeedback();
    this.category = index;
    this.caseContentScroller.scrollTo({xOffset:0,yOffset:0,animation:false});
    if (scrolling) this.caseTabScroller.scrollToIndex(index,true,ScrollAlign.START);
  }

  @Builder
  caseTab(item:HomeCapability,index:number,scrolling:boolean) {
    Button({type:ButtonType.Normal,stateEffect:false}) {
      Text(this.tr(item.title)).maxLines(1).fontSize(13.5).fontWeight(index === this.category ? 600 : 500)
        .fontColor(index === this.category ? $r('app.color.ink') : $r('app.color.secondary'))
    }.width(scrolling ? undefined : '100%').constraintSize({minHeight:36}).borderRadius(24)
      .padding({left:scrolling ? 14 : 10,right:scrolling ? 14 : 10,top:6,bottom:6})
      .backgroundColor(index === this.category ? $r('app.color.surface') : scrolling ? $r('app.color.case_track') : Color.Transparent)
      .border({width:index === this.category ? 0.5 : 0,color:$r('app.color.session_modal_border'),radius:24})
      .accessibilitySelected(index === this.category).onClick(() => this.chooseCaseCategory(index,scrolling))
  }

  @Builder
  caseTabs() {
    if (this.caseTabsSegmented()) {
      Row({space:3}) {
        ForEach(capabilities,(item:HomeCapability,index:number) => {
          Row() { this.caseTab(item,index,false) }.layoutWeight(1).justifyContent(FlexAlign.Center)
        },(item:HomeCapability) => item.id)
      }.width('100%').padding(3).backgroundColor($r('app.color.case_track')).borderRadius(24)
    } else {
      List({space:6,initialIndex:this.category,scroller:this.caseTabScroller}) {
        ForEach(capabilities,(item:HomeCapability,index:number) => {
          ListItem() { this.caseTab(item,index,true) }
        },(item:HomeCapability) => item.id)
      }.listDirection(Axis.Horizontal).scrollBar(BarState.Off).width('100%')
        .height(Math.max(36,Math.ceil(20*this.caseFontScale+12)))
    }
  }

  @Builder
  caseTag(item:HomeCase) {
    Text(this.tr(item.tag)).maxLines(1).fontSize(11.5).fontWeight(500).fontColor($r('app.color.secondary'))
      .padding({left:8.5,right:8.5,top:3.5,bottom:3.5}).borderRadius(24).backgroundColor($r('app.color.purchase_badge_neutral'))
  }

  @State private permissionBusy:string = '';

  private showPermissions(target:StopTarget):boolean {
    return this.pickerOnline && !this.snapshotUnverified && !this.liveStale && !this.messageReadFailed &&
      this.capsLoadedFor === AppStorage.get<InputConnection>('remoteInputConnection') &&
      permissionAvailable(target,this.findDesktop(target.device),this.deletionCaps);
  }

  @State private initialPermission:string = '';
  @State private permissionOpen:boolean = false;
  @State private permissionTarget?:StopTarget = undefined;
  private permissionBars = new SystemBarLayer();

  private desktopPermission():string {
    return desktopPermissionDefault(this.findDesktop(this.selectedDesktop)?.capabilities || []);
  }

  private permissionLabel():string {
    if (!this.currentId) {
      const device = this.findDesktop(this.selectedDesktop);
      if (this.cloudLocation || !this.pickerOnline || !canCreate(device) || !this.deletionCaps?.features?.sessionControl ||
        !this.deletionCaps?.capabilities?.includes('session.create_permission_preset') ||
        !device?.capabilities.includes('session.create_permission_preset')) return '';
      const desktopDefault = this.desktopPermission();
      if (!desktopDefault) return '';
      return permissionNames[permissionValues.indexOf(this.initialPermission || desktopDefault)] || '';
    }
    const target = this.liveControl;
    if (!target || !this.remoteIds.has(this.currentId) || this.questionReplyFocused || (this.permissionBusy !== target.session && !this.showPermissions(target))) return '';
    return permissionNames[permissionValues.indexOf(target.permissionPreset || '')] || '';
  }

  @Builder
  private permissionSheet() {
    if (this.permissionTarget) {
      PermissionSheet({viewport:this.visibleHeight,
        selected:this.permissionTarget.session ? this.permissionTarget.permissionPreset || '' : this.initialPermission || this.desktopPermission(),
        close:() => { this.permissionOpen = false; },
        choose:(preset:string) => {
          const target = this.permissionTarget;
          this.permissionOpen = false;
          if (target?.session) this.submitPermission(target,preset);
          else if (target && !this.currentId && target.device === this.selectedDesktop && this.permissionLabel()) {
            this.initialPermission = preset;
          }
        }})
    }
  }

  private async submitPermission(target:StopTarget,preset:string):Promise<void> {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const device = this.findDesktop(target.device);
    if (!conn || !device || this.permissionBusy || preset === target.permissionPreset) return;
    const epoch = this.historyEpoch;
    const same = ():boolean => conn === AppStorage.get<InputConnection>('remoteInputConnection') &&
      this.historyEpoch === epoch && this.pageVisible && this.currentId === target.session && this.liveControl?.device === target.device;
    const reflected = ():boolean => reflectsPermissionChange(this.liveControl,target,preset);
    const valid = ():boolean => same() && this.liveControl?.version === target.version && this.showPermissions(target);
    if (!valid()) return;
    this.permissionBusy = target.session;
    let expired = false;
    try {
      const applied = await changePermission(settingsRequest(conn,same),target,device,preset,util.generateRandomUUID(),
        valid,ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)),() => { expired = true; });
      if (!same() || reflected()) return;
      if (!applied) throw new Error('Permission change unconfirmed');
      // Keep the toolbar slot while the read model catches up. Never retry the write.
      for (let tick = 0; tick < 100; tick++) {
        if (!same() || reflected()) return;
        if (tick === 0 || tick === 10 || tick === 20 || tick === 50) this.readLive(target,epoch,1000);
        await new Promise<void>(resolve=>setTimeout(resolve,100));
      }
      if (same() && !reflected()) this.getUIContext().getPromptAction().showToast({message:this.tr('权限同步超时，请刷新会话')});
    } catch (_) {
      if (same() && !reflected()) {
        this.getUIContext().getPromptAction().showToast({message:this.tr(expired ? '权限切换超时，请重试' : '权限切换失败，请重试')});
        this.readLive(target,epoch,1000);
      }
    } finally {
      this.permissionBusy = '';
    }
  }

  @Builder
  caseSheet() {
    Column() {
      if (caseLargeOnly(this.overlayLandscape,this.caseFontScale)) { sheetHandle(16) }
      Stack() {
        Text(this.tr('场景案例')).fontSize(17).fontWeight(600).fontColor($r('app.color.ink'))
          .padding({left:48,right:48}).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        Row() {
          SheetIconButton({label:this.tr('关闭推荐示例'),controlId:'cases-close',action:() => { this.showCases = false; }})
        }.width('100%')
      }.width('100%').constraintSize({minHeight:44})
      Column() { this.caseTabs() }.width('100%').padding({top:12,bottom:14})
      Scroll(this.caseContentScroller) {
        Column({ space: 10 }) {
          Row({space:8}) {
            Text(this.tr(capabilities[this.category].subtitle)).fontSize(13).fontWeight(500)
              .fontColor($r('app.color.secondary')).layoutWeight(1)
            if (!largeCaseText(this.caseFontScale)) {
              Text(this.tr('轻点填入')).fontSize(12).maxLines(1).fontColor($r('app.color.secondary'))
            }
          }.width('100%').padding({left:4,right:4})
          ForEach(capabilities[this.category].cases, (item: HomeCase) => {
            Button({ type: ButtonType.Normal, stateEffect: false }) {
              Column({ space: 8 }) {
                if (largeCaseText(this.caseFontScale)) {
                  Text(this.tr(item.title)).fontSize(15).fontWeight(600).fontColor($r('app.color.ink'))
                  this.caseTag(item)
                } else {
                  Row({ space: 10 }) {
                    Text(this.tr(item.title)).fontSize(15).layoutWeight(1).fontWeight(600).fontColor($r('app.color.ink'))
                    this.caseTag(item)
                  }.width('100%')
                }
                Text(this.tr(item.prompt)).fontSize(13.5).lineHeight('20fp').fontColor($r('app.color.secondary'))
              }.alignItems(HorizontalAlign.Start).width('100%').padding({left:16,right:16,top:14,bottom:14})
            }.width('100%').padding(0).backgroundColor($r('app.color.surface')).border({ width: 0.5, radius: 18, color: $r('app.color.border') }).borderRadius(18)
            .onClick(() => this.chooseHomeCase(item))
          }, (item: HomeCase) => item.title)
        }.width('100%').padding({bottom:28})
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.height('100%').width('100%').padding({left:caseInset,right:caseInset})
  }

  @Builder
  card(item: HomeCapability, index: number) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      if (largeCaseText(this.caseFontScale)) {
        Row({space:12}) {
          Image(item.icon).width(24).height(24)
          Column({space:3}) {
            Text(this.tr(item.title)).fontSize(15.5).fontWeight(600).fontColor($r('app.color.ink'))
            Text(this.tr(item.subtitle)).fontSize(12.5).fontColor($r('app.color.secondary'))
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Image($r('app.media.reply_chevron_right')).width(12).height(12).colorFilter(iconTint($r('app.color.supporting_icon')))
        }.width('100%').padding(16)
      } else {
        Column({space:3}) {
          Image(item.icon).width(24).height(24).margin({bottom:11})
          Text(this.tr(item.title)).fontSize(15).fontWeight(600).fontColor($r('app.color.ink'))
            .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          Text(this.tr(item.subtitle)).fontSize(12).fontColor($r('app.color.secondary'))
            .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        }.alignItems(HorizontalAlign.Start).width('100%').padding(16)
      }
    }.padding(0).width('100%').constraintSize({ minHeight: largeCaseText(this.caseFontScale) ? 64 : 104 }).borderRadius(16)
    .backgroundColor(Color.Transparent).attributeModifier(glassPanel)
    .onClick(() => {
      playTapFeedback();
      this.getUIContext().getFocusController().clearFocus();
      analytics.record('recommendation',{'operation':'open_category','recommendation_id':capabilities[index].id});
      this.category = index;
      this.showCases = true;
    })
  }

  @State filesOpen: boolean = false;
  @State fileSheets: FileSheetSession[] = [];
  private nextSheetKey: number = 0;
  private versionsBySession: Map<string,Map<string,string>> = new Map();

  private closeFiles(): void {
    this.fileSheets.forEach((sheet: FileSheetSession) => sheet.pages.dispose());
    this.filesOpen = false;
  }

  @State private deletionCaps?:DeletionCapabilities = undefined;
  @State private deleting:string = '';
  private deletedRemote:Set<string> = new Set();
  private deletionIds:Map<string,string> = new Map();
  private deletionAttempt:number = 0;
  private deletionReason(item:LocalConversation|undefined):string {
    if (!item) return '任务的删除校验信息尚未同步，暂时无法删除。';
    if (this.deleting) return '任务正在删除';
    if (!this.remoteIds.has(item.id)) return localPreview && !this.historyScope ? '' : '当前服务暂不支持从手机删除任务。';
    let online = false;
    try { online = deviceNetwork.getDefaultNetSync().netId > 0; } catch (_) {}
    return deletionUnavailable(item,this.findDesktop(item.deviceId || ''),this.deletionCaps,online);
  }
  private deleteDialog?:CustomDialogController;
  private confirmDelete(item:LocalConversation):void {
    const reason = this.deletionReason(item);
    if (reason) { this.getUIContext().getPromptAction().showToast({message:this.tr(reason)}); return; }
    const remote = this.remoteIds.has(item.id);
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    if (remote && !conn) return;
    const dialogBars = new SystemBarLayer();
    this.deleteDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:SessionDeleteConfirmation({bars:dialogBars,running:deletionStopsRun(item),
        message:remote ? '将同步删除手机和电脑上的任务记录，电脑中的文件会保留。' : '将删除本机调试会话的任务记录。',
        confirm:() => {
          if (remote && conn) this.submitDeletion(item,conn);
          else if (!remote) this.removeLocalSession(item.id);
        }}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.deleteDialog.open();
  }
  private async submitDeletion(item:LocalConversation,conn:InputConnection):Promise<void> {
    const same = ():boolean => conn === AppStorage.get<InputConnection>('remoteInputConnection');
    if (!same() || this.deleting) return;
    const live = this.sessions.find(s => s.id === item.id);
    const device = this.findDesktop(item.deviceId || '');
    const reason = live ? this.deletionReason(live) : '';
    if (!live || !device || reason || live.deviceId !== item.deviceId ||
      live.controlVersion !== item.controlVersion || live.deletionGuard?.version !== item.deletionGuard?.version ||
      live.deletionGuard?.runId !== item.deletionGuard?.runId || deletionStopsRun(item) !== deletionStopsRun(live)) {
      this.getUIContext().getPromptAction().showToast({message:this.tr(reason || '任务状态已变化，删除尚未完成。')});
      return;
    }
    const requestId = this.deletionIds.get(item.id) || util.generateRandomUUID();
    this.deletionIds.set(item.id,requestId);
    const attempt = ++this.deletionAttempt;
    this.deleting = item.id;
    let message = '任务已删除';
    const deletion = analytics.begin('history_action',{'operation':deletionStopsRun(item) ? 'stop_and_delete' : 'delete',
      'entry':this.drawerOpen ? 'drawer' : this.historyOpen ? 'history' : 'conversation'});
    try {
      await deleteRemoteSession(settingsRequest(conn,same),item,device,requestId,ms => new Promise<void>(resolve => setTimeout(resolve,ms)));
      deletion.finish('completed');
      if (!same() || attempt !== this.deletionAttempt) return;
      this.deletedRemote.add(item.id);
      this.deletionIds.delete(item.id);
      if (this.currentId === item.id) this.leaveUnavailableDetail(false);
      this.remoteIds.delete(item.id);
      this.sessions = this.sessions.filter(s => s.id !== item.id);
      this.versionsBySession.delete(item.id);
      this.sessionAttachments.delete(item.id);
      if (this.searchOrigin === item.id) this.searchOrigin = '';
      this.writeDraft(item.id,'');
      this.snapshotStore?.forgetSession(this.historyScope,item.id,device.deviceId);
      this.refreshUnread();
    } catch (e) {
      deletion.failure(e as Error);
      message = (e as Error).message || '删除任务失败，请稍后重试。';
    } finally {
      if (attempt === this.deletionAttempt) this.deleting = '';
    }
    if (same() && attempt === this.deletionAttempt) {
      this.getUIContext().getPromptAction().showToast({message:this.tr(message)});
    }
  }
  private openFiles(): void {
    analytics.record('navigation',{'page':'artifacts','entry':'conversation'});
    this.closeFiles();
    const session = this.currentId;
    const histories = () => sessionArtifacts(this.sessions.find((s: LocalConversation) => s.id === session)?.messages ?? []);
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const read = conn && this.remoteIds.has(session) ? remoteArtifactPages(conn.origin,session,conn.headers,histories) : localPreview && session === 'sample-download' && AppStorage.get<boolean>('originalDownloadSample') ?
      remoteArtifactPages('http://127.0.0.1:18741',session,{},histories) : localArtifactPages(histories);
    const key = ++this.nextSheetKey, generation = cacheGeneration();
    this.fileSheets = [{key,session,read:async (cursor:string|null):Promise<ArtifactPage> => {
      const page = await read(cursor);
      if (conn && this.filesOpen && this.fileSheets[0]?.key === key && this.currentId === session && generation === cacheGeneration() &&
          conn === AppStorage.get<InputConnection>('remoteInputConnection') && this.manifestEnabled) this.observeManifestPage(page);
      return page;
    },pages:new ArtifactPages()}];
    this.filesOpen = true;
  }

  @Builder
  fileSheet() {
    ForEach(this.fileSheets, (sheet: FileSheetSession) => {
      SessionFiles({localVersions:localPreview && !this.remoteIds.has(sheet.session),readPage:sheet.read, pages:sheet.pages, revision:this.fileRevision,
        selected:new Map<string,string>(this.versionsBySession.get(sheet.session)),
        remember:(id: string, version: string) => {
          if (this.fileSheets[0]?.key === sheet.key) {
            const choices = this.versionsBySession.get(sheet.session) ?? new Map<string,string>();
            choices.set(id,version);
            this.versionsBySession.set(sheet.session,choices);
          }
        },
        loader:(f: Artifact, progress: (n: number) => void) => this.loadArtifact(f,progress,sheet.session),
        close:() => { if (this.fileSheets[0]?.key === sheet.key) { this.closeFiles(); } }})
    }, (sheet: FileSheetSession) => String(sheet.key))
  }
  @State catalog: DesktopSnapshot = {items:[]};
  @State catalogLoaded:boolean = false;
  @State catalogBusy: boolean = false;
  private catalogRefreshPending:boolean = false;
  @State catalogError: string = '';
  @State selectedDesktop: string = '';
  @State agentSheet:boolean = false;
  private returnAgentKey:string = '';
  private restoreAgentPicker():void {
    const key = this.returnAgentKey;
    this.returnAgentKey = '';
    const conn = desktopConnection();
    if (key && conn && this.agentCatalog && key === this.agentKey(conn,this.selectedDesktop)) { this.agentSheet = true; }
  }
  @State homeModels:SettingsModel[] = [];
  @State homeModel:ModelChoice = {ref:'',version:'',thinking:''};
  private storeHomeModel(value:ModelChoice):void {
    const conn = desktopConnection();
    if (!conn) { return; }
    this.homeModel = value;
    const store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_models'});
    store.putSync(this.agentKey(conn,this.selectedDesktop),JSON.stringify(value)); store.flush().catch(() => {});
  }
  @State agentCatalog?:AgentDirectory = undefined;
  @State agentDirectories:Map<string,AgentDirectory> = new Map();
  private readyAgentIds:Map<string,string[]> = new Map();
  private removeCachedRows(rows:LocalConversation[]):void {
    const ids = new Set<string>(rows.map(row => row.id));
    if (ids.has(this.currentId)) this.leaveUnavailableDetail(false);
    for (const id of ids) {
      this.remoteIds.delete(id);
      this.sessionAttachments.delete(id);
      this.versionsBySession.delete(id);
    }
    this.sessions = this.sessions.filter(s => !ids.has(s.id));
    this.refreshUnread();
  }
  private acceptAgentDirectory(device:string,catalog:AgentDirectory):void {
    const conn = desktopConnection();
    if (!conn) return;
    const scope = JSON.stringify([conn.origin,conn.owner]);
    if (scope !== this.historyScope && !localPreview) return;
    const previous = this.agentDirectories.get(device);
    if ((previous?.readOrder || 0) > (catalog.readOrder || 0)) return;
    this.agentDirectories = new Map(this.agentDirectories).set(device,catalog);
    if (this.selectedDesktop === device) this.agentCatalog = catalog;
    if (catalog.syncStatus !== 'ready') return;
    const ids = catalog.items.map(a => a.agentId);
    const removed = new Set<string>((this.readyAgentIds.get(device) || []).filter(id => !ids.includes(id)));
    try { this.snapshotStore?.reconcileAgentIds(scope,device,ids).forEach(id => removed.add(id)); } catch (_) {}
    this.readyAgentIds.set(device,ids);
    if (removed.size) {
      if (this.historyDevice === device && removed.has(this.historyAgent)) this.historyAgent = '';
      const stale = this.sessions.filter(s => this.remoteIds.has(s.id) && s.deviceId === device && removed.has(s.agentId || ''));
      if (stale.length) {
        this.removeCachedRows(stale);
        // Discard pages requested before the ready directory arrived.
        if (this.syncingHistory) this.syncHistory();
      }
    }
    if (this.selectedDesktop === device) {
      const key = this.agentKey(conn,device);
      const prefs = preferences.getPreferencesSync(this.host(),{name:'home_agents'});
      const saved = String(prefs.getSync(key,''));
      if (saved && removed.has(saved)) {
        this.chosenAgent = catalog.defaultAgentId;
        prefs.putSync(key,this.chosenAgent); prefs.flush().catch(() => {});
      }
    }
  }
  @State chosenAgent:string = '';
  private drawerNavigationEpoch:number = 0;
  private agentEpoch:number = 0;
  private desktopEpoch:number = 0;
  private activeAgent():CatalogAgent | undefined {
    return this.agentCatalog?.items.find(a => a.agentId === (this.chosenAgent || this.agentCatalog?.defaultAgentId));
  }
  private composerAgentInfo():ComposerAgent {
    if (this.currentId || this.cloudLocation) return {label:'',icon:'',main:true};
    return composerAgent(this.findDesktop(this.selectedDesktop),this.deletionCaps,this.chosenAgent,
      this.agentCatalog,this.sessions,this.tr('主 Agent'));
  }
  @State homeViewportHeight:number = 720;
  @State checkingAgent:boolean = false;
  private customHeader():ComposerAgent|undefined {
    if (this.cloudLocation || this.currentId) return undefined;
    return customHomeAgent(this.selectedDesktop,this.chosenAgent,this.agentCatalog,this.sessions);
  }
  private canSwitchAgent():boolean {
    const device = this.findDesktop(this.selectedDesktop);
    return !!device && this.desktopState()?.kind === 'ready' && canSelectAgent(device.capabilities) &&
      canSelectAgent(this.deletionCaps?.capabilities || []);
  }
  private showAgentPicker():void {
    playTapFeedback();
    analytics.record('navigation',{'page':'agent_picker','entry':'home'});
    this.agentSheet = true;
  }
  private async checkAgent():Promise<void> {
    const conn = desktopConnection();
    const device = this.findDesktop(this.selectedDesktop);
    if (!conn || !device || this.checkingAgent) return;
    const epoch = this.agentEpoch;
    this.checkingAgent = true;
    try {
      const catalog = await loadAgentDirectory(discoveryRead(conn,historyRequest(conn),true),device.deviceId);
      if (epoch !== this.agentEpoch || conn !== desktopConnection() || this.selectedDesktop !== device.deviceId) return;
      if (!catalog) throw new Error();
      this.acceptAgentDirectory(device.deviceId,catalog);
    } catch (_) {
      if (epoch === this.agentEpoch && conn === desktopConnection() && this.pageVisible && !this.currentId && !this.cloudLocation) {
        this.getUIContext().getPromptAction().showToast({message:this.tr('当前不可用')});
      }
    } finally { if (epoch === this.agentEpoch) this.checkingAgent = false; }
  }
  private activeAgentLabel():string {
    const agent = this.activeAgent();
    return agent ? catalogLabel(agent,this.tr('主 Agent')) : this.chosenAgent;
  }
  private agentKey(conn:InputConnection,device:string):string { return JSON.stringify([conn.origin,conn.owner,device]); }
  private resetHomeMetadata():void {
    this.agentEpoch++; this.checkingAgent = false;
    this.homeModels = []; this.homeModel = {ref:'',version:'',thinking:''};
    this.agentCatalog = undefined; this.chosenAgent = ''; this.agentSheet = false;
  }
  private selectHomeDesktop(id:string):void {
    const conn = desktopConnection();
    if (this.selectedDesktop && this.selectedDesktop !== id && conn) {
      const store = preferences.getPreferencesSync(this.host(),{name:'home_agents'});
      store.deleteSync(this.agentKey(conn,id));
      store.flush().catch(() => {});
    }
    const changed = this.selectedDesktop !== id;
    if (changed) { settingsConversation.clear(); this.initialPermission = ''; this.permissionOpen = false; }
    this.selectedDesktop = id;
    if (changed) this.recoverHome();
    const selected = this.findDesktop(id);
    if (conn && selected && !localPreview) {
      this.homeLocation.bind(this.host(),conn);
      this.homeLocation.rememberDesktop(id,deviceName(selected));
    }
  }
  private homeModelRead:number = 0;
  private refreshHomeModels(conn:InputConnection,id:string):void {
    const request = ++this.homeModelRead;
    const epoch = this.agentEpoch;
    const current = ():boolean => request === this.homeModelRead && epoch === this.agentEpoch &&
      this.selectedDesktop === id && conn === desktopConnection();
    settingsModels(settingsRequest(conn,current),id).then((rows:SettingsModel[]) => {
      if (!current()) return;
      if (this.sendingText) {
        if (this.inForeground && this.pageVisible) {
          this.queueMetadata(id,false,true);
          this.scheduleHints();
        }
        return;
      }
      const catalog = this.agentCatalog;
      if (!catalog || catalog.syncStatus !== 'ready') return;
      const prefs = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_models'});
      const saved = String(prefs.getSync(this.agentKey(conn,id),''));
      const choice = restoreHomeModel(saved,rows,catalog.items.find(a => a.agentId === (this.chosenAgent || catalog.defaultAgentId)));
      if (this.homeModel.ref !== choice.ref || this.homeModel.version !== choice.version || this.homeModel.thinking !== choice.thinking) {
        this.homeModel = choice;
      }
      this.homeModels = rows;
    }).catch(() => {});
  }
  private async refreshAgents(device:Desktop,known?:AgentDirectory):Promise<void> {
    this.resetHomeMetadata();
    const epoch = this.agentEpoch;
    const conn = desktopConnection();
    if (!conn || this.selectedDesktop !== device.deviceId) return;
    const key = this.agentKey(conn,device.deviceId);
    // Restore the selection before doing any I/O. A slow or failed directory
    // read must never turn a draft for a specific Agent into a main-Agent task.
    const store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_agents'});
    this.chosenAgent = String(store.getSync(key,'')).trim();
    if (!canSelectAgent(device.capabilities) || !openable(device) || syncOnly(device)) return;
    try {
      const fetched = known || await loadAgentDirectory(discoveryRead(conn,historyRequest(conn)),device.deviceId);
      const current = desktopConnection();
      if (epoch !== this.agentEpoch || this.selectedDesktop !== device.deviceId || !current || this.agentKey(current,device.deviceId) !== key) { return; }
      if (fetched) this.acceptAgentDirectory(device.deviceId,fetched);
      const catalog = fetched ? this.agentDirectories.get(device.deviceId) : undefined;
      this.agentCatalog = catalog;
      if (device.capabilities.includes('input_schema_v2') && catalog?.syncStatus === 'ready') {
        this.refreshHomeModels(conn,device.deviceId);
      }
    } catch (_) { /* The computer can still be used when its Agent directory is unavailable. */ }
  }
  private async openDrawerAgent(deviceId:string,id:string,fresh:boolean,stillSelected:()=>boolean):Promise<void> {
    const conn = desktopConnection(), device = this.findDesktop(deviceId);
    if (!conn || !device || !readable(device) || !this.drawerOpen) return;
    const epoch = ++this.drawerNavigationEpoch;
    const key = this.agentKey(conn,deviceId);
    const current = ():boolean => {
      const latest = desktopConnection();
      return epoch===this.drawerNavigationEpoch && this.drawerOpen && stillSelected() && !!latest &&
        this.agentKey(latest,deviceId)===key;
    };
    try {
      const fetched = await loadAgentDirectory(discoveryRead(conn,historyRequest(conn)),deviceId);
      if (!current()) return;
      if (fetched) this.acceptAgentDirectory(deviceId,fetched);
      const catalog = fetched ? this.agentDirectories.get(deviceId) : undefined;
      const latestDevice = this.findDesktop(deviceId);
      const agent = catalog?.items.find(item => item.agentId===id);
      if (!catalog || !agent || !latestDevice || !readable(latestDevice) || fresh &&
        (!openable(latestDevice) || syncOnly(latestDevice) || !usableAgent(agent) || catalog.syncStatus!=='ready')) throw new Error();
      const changed = this.selectedDesktop !== deviceId || this.chosenAgent !== id;
      this.selectHomeDesktop(deviceId);
      this.selectSession('',fresh);
      const metadataEpoch = this.agentEpoch+1;
      await this.refreshAgents(latestDevice,catalog);
      if (this.agentEpoch!==metadataEpoch || this.selectedDesktop!==deviceId) return;
      if (usableAgent(agent) && catalog.syncStatus==='ready') this.selectAgent(agent);
      else this.chosenAgent = id;
      if (changed && this.chosenAgent === id) this.recordAgent(agent,'drawer_agent');
    } catch (_) {
      if (current()) this.getUIContext().getPromptAction().showToast({message:this.tr('当前不可用')});
    }
  }
  private recordAgent(agent:CatalogAgent,entry:string):void {
    const kind = agent.kind || '';
    analytics.record('agent_selected',{'entry':entry,'agent_kind':['main','custom','built_in','preset'].includes(kind) ? kind : 'unknown'});
  }
  private selectAgent(agent:CatalogAgent):void {
    const conn = desktopConnection();
    if (!conn || !usableAgent(agent) || !this.agentCatalog?.items.some(a => a.agentId === agent.agentId && usableAgent(a))) return;
    settingsConversation.navigate(this.selectedDesktop,agent.agentId);
    if (this.agentSheet && this.chosenAgent !== agent.agentId) this.recordAgent(agent,'agent_picker');
    this.chosenAgent = agent.agentId;
    this.agentSheet = false;
    const store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_agents'});
    store.putSync(this.agentKey(conn,this.selectedDesktop),agent.agentId);
    store.flush().catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('Agent 选择保存失败')}));
  }
  @Builder
  agentPicker() {
    if (this.selectedDesktop) {
      HomeAgentChooser({catalog:this.agentCatalog || {items:[],defaultAgentId:'main',syncStatus:'pending'},
        selected:this.chosenAgent || this.agentCatalog?.defaultAgentId || 'main',
        close:() => { this.agentSheet = false; },configure:(agent:CatalogAgent) => {
          const conn = desktopConnection();
          if (!conn) { return; }
          this.agentSheet = false;
          this.returnAgentKey = this.agentKey(conn,this.selectedDesktop);
          analytics.page('agent_settings',this.currentId ? 'conversation' : 'home');
          router.pushUrl({url:'pages/AgentSettings',params:{device:this.selectedDesktop,deviceName:this.selectedDesktopName(),deviceStatus:this.findDesktop(this.selectedDesktop)?.connectionStatus,
            agent:agent.agentId,name:catalogLabel(agent,this.tr('主 Agent')),main:agent.kind === 'default' || agent.agentId === 'main',
            agents:this.agentCatalog?.items,icon:agent.icon,modelLabel:agent.defaultModelLabel,owner:conn.owner,origin:conn.origin}}).catch(() => { this.restoreAgentPicker(); });
        },choose:(agent:CatalogAgent) => this.selectAgent(agent)})
    }
  }
  @State desktopMenuId:string = '';
  @State accessBusy:string = '';
  @State approvalPending:string = '';
  @State accessError:string = '';
  private accessEpoch:number = 0;
  private accessIds = new Map<string,string>();

  private retireDialog?:CustomDialogController;
  private suppressedAutoAccess = new Set<string>();
  private accessKey(conn:InputConnection,id:string):string { return JSON.stringify([conn.origin,conn.owner,id]); }
  private requestId(conn:InputConnection,id:string):string {
    const key = this.accessKey(conn,id);
    const value = this.accessIds.get(key) ?? util.generateRandomUUID().toLowerCase();
    this.accessIds.set(key,value);
    return value;
  }
  private confirmRetireDesktop(device:Desktop):void {
    const conn = desktopConnection();
    if (!conn || this.accessBusy || !this.findDesktop(device.deviceId)) return;
    const epoch = this.accessEpoch;
    const dialogBars = new SystemBarLayer();
    this.retireDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:CompactConfirmationDialog({bars:dialogBars,title:this.tr('从账号移除此电脑？'),
        message:this.tr('移除后，所有手机对该电脑的授权将失效，需在电脑端重新登记。本地任务不受影响。'),
        cancelLabel:this.tr('取消'),confirmLabel:this.tr('从账号移除'),cancelId:'retire-cancel',confirmId:'retire-confirm',
        confirmAction:() => { if (epoch === this.accessEpoch) this.retireDesktop(device.deviceId,conn); }}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,width:'100%',
      maskColor:$r('app.color.modal_scrim')
    });
    this.retireDialog.open();
  }
  private async retireDesktop(id:string,conn:InputConnection):Promise<void> {
    if (this.accessBusy || !this.findDesktop(id)) return;
    const epoch = this.accessEpoch;
    const current = ():boolean => {
      const active = desktopConnection();
      return epoch === this.accessEpoch && active?.owner === conn.owner && active?.origin === conn.origin;
    };
    if (!current()) return;
    const presence = this.findDesktop(id)?.connectionStatus;
    const attempt = analytics.begin('device_action',{'operation':'remove_device','connection_status':
      presence === 'online' || presence === 'offline' ? presence : 'unknown'});
    this.accessBusy = id; this.accessError = '';
    try {
      await settingsRequest(conn,current)('/api/remote/v1/devices/'+encodeURIComponent(id)+'/retire','{}');
      if (!current()) return;
      attempt.success();
      this.suppressedAutoAccess.add(this.accessKey(conn,id));
      if (this.selectedDesktop === id) { this.selectedDesktop = ''; this.resetHomeMetadata(); this.recoverHome(); }
      this.catalog = {items:this.catalog.items.filter(d => d.deviceId !== id),used:this.catalog.used,maximum:this.catalog.maximum,presenceAvailable:this.catalog.presenceAvailable};
      await this.refreshCatalog(true);
    } catch (e) {
      attempt.failure(e as Error);
      if (current()) this.accessError = (e as Error).message || this.tr('移除设备失败，请稍后重试');
    } finally {
      if (epoch === this.accessEpoch) this.accessBusy = '';
    }
  }
  private resetDesktopAccess():void {
    this.accessEpoch++;
    this.retireDialog?.close(); this.suppressedAutoAccess.clear(); this.accessIds.clear();
    this.accessBusy = ''; this.approvalPending = ''; this.accessError = '';
  }
  private async requestDesktopAccess(device:Desktop):Promise<void> {
    const d = this.findDesktop(device.deviceId);
    if (!d || this.accessBusy || readable(d) || !d.remoteEnabled || d.connectionBlockReason || d.connectionStatus !== 'online') return;
    const conn = desktopConnection();
    if (!conn) { await this.refreshCatalog(); return; }
    const epoch = ++this.accessEpoch;
    const current = ():boolean => {
      const active = desktopConnection();
      return epoch === this.accessEpoch && active?.owner === conn.owner && active?.origin === conn.origin;
    };
    const request = settingsRequest(conn,current);
    const attempt = analytics.begin('device_action',{'operation':'request_access','connection_status':'online'});
    this.accessBusy = d.deviceId; this.accessError = '';
    try {
      let result = await requestAccess(request,d.deviceId,this.requestId(conn,d.deviceId));
      attempt.success();
      for (let poll = 0; result.status === 'pending' && poll < 20; poll++) {
        if (!current()) return;
        if (!result.requestId) throw new Error(this.tr('连接申请失败，请稍后重试'));
        this.approvalPending = d.deviceId;
        await new Promise<void>(resolve => setTimeout(resolve,3000));
        if (!current()) return;
        result = JSON.parse(await request('/api/remote/v1/access-requests/'+encodeURIComponent(result.requestId))) as DesktopApproval;
      }
      if (!current()) return;
      if (result.status === 'approved') {
        await this.refreshCatalog(true);
      } else if (result.status === 'pending') {
        this.accessError = this.tr('等待电脑确认，请稍后刷新');
      } else {
        this.accessError = result.status ? this.tr('连接申请未获批准（%@）').replace('%@',result.status) : this.tr('连接申请失败，请稍后重试');
      }
    } catch (e) {
      attempt.failure(e as Error);
      if (current()) this.accessError = (e as Error).message || this.tr('连接申请失败，请稍后重试');
    } finally {
      if (epoch === this.accessEpoch) { this.accessBusy = ''; this.approvalPending = ''; }
    }
  }
  private findDesktop(id: string): Desktop | undefined {
    return this.catalog.items.find((d: Desktop) => d.deviceId === id);
  }
  private selectedDesktopName(): string | undefined {
    const device = this.findDesktop(this.selectedDesktop);
    return device ? deviceName(device) : this.selectedDesktop && !this.catalogLoaded &&
      this.selectedDesktop === this.homeLocation.deviceId ? this.homeLocation.deviceName : undefined;
  }
  private sessionReadOnly(): boolean {
    if (!this.currentId && this.selectedDesktop) return !canCreate(this.findDesktop(this.selectedDesktop));
    const id = this.current()?.deviceId;
    return this.remoteIds.has(this.currentId) || this.catalog.items.some((d: Desktop) => d.deviceId === id && syncOnly(d));
  }
  private async refreshCatalog(afterApproval:boolean = false): Promise<void> {
    if (this.catalogBusy && !afterApproval) {
      if (this.devicesOpen || this.locationOpen) this.catalogRefreshPending = true;
      return;
    }
    const connection = desktopConnection();
    if (connection) {
      const epoch = ++this.desktopEpoch;
      const started = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
      this.catalogRefreshPending = false;
      this.catalogBusy = true;
      this.catalogError = '';
      try {
        const current = ():boolean => {
          const active = desktopConnection();
          return epoch === this.desktopEpoch && active?.origin === connection.origin && active?.owner === connection.owner;
        };
        const next = await readDesktopCatalog(settingsRequest(connection,current),id => this.requestId(connection,id),
          id => !current() || this.suppressedAutoAccess.has(this.accessKey(connection,id)) || this.accessBusy === id,
          discoveryRead(connection,historyRequest(connection)));
        if (!current()) return;
        const priorDevice = this.findDesktop(this.selectedDesktop);
        const priorDetail = this.findDesktop(this.current()?.deviceId || '');
        this.catalog = next;
        if (connection === this.readConnection && this.historyScope === JSON.stringify([connection.origin,connection.owner])) {
          next.items.filter(readable).forEach(device => this.restrictedReads.delete(device.deviceId));
          this.revokeReadAccess(next.items.filter(device => !readable(device)).map(device => device.deviceId));
        }
        if (this.locationOpen && this.pageVisible && this.inForeground && this.pickerScope === this.desktopPickerScope()) {
          this.pickerPresence.update(next.items,systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
          this.publishPickerPresence();
        }
        const detailDesktop = this.findDesktop(this.current()?.deviceId || '');
        const detailDeviceId = this.current()?.deviceId;
        if (detailDeviceId && this.remoteIds.has(this.currentId) && (!detailDesktop || !readable(detailDesktop))) {
          this.dropRemoteRows('missing',undefined,detailDeviceId);
        } else if (detailDeviceId && detailDesktop && this.remoteIds.has(this.currentId) && this.pageVisible &&
            this.inForeground && this.pickerOnline && !this.readingMessages && !this.snapshotUnverified) {
          const wasSyncOnly = !!priorDetail && syncOnly(priorDetail);
          const controlsRestored = openable(detailDesktop) && !syncOnly(detailDesktop) &&
            (wasSyncOnly || priorDetail?.connectionStatus!=='online');
          const needsSnapshot = !this.liveControl || this.liveStale || this.messageReadFailed;
          if (controlsRestored && wasSyncOnly ||
              needsSnapshot && recoverDetail(priorDetail,detailDesktop,this.snapshotCode)) {
            this.restoreHistory(this.currentId);
          } else if (controlsRestored && this.liveControl) {
            this.loadDetailModels(connection,this.liveControl);
          }
        }
        if (!this.manifestRows.length || !detailDesktop || !readable(detailDesktop)) this.refreshManifests();
        this.catalogLoaded = true;
        const previous = this.findDesktop(this.selectedDesktop);
        const selected = previous && readable(previous) ? previous :
          next.items.filter(readable).sort((a:Desktop,b:Desktop) => this.pickerRank(a)-this.pickerRank(b))[0];
        if (selected) {
          this.selectHomeDesktop(selected.deviceId);
          if (!priorDevice || priorDevice.deviceId !== selected.deviceId || !this.agentCatalog ||
            openable(priorDevice) !== openable(selected) || syncOnly(priorDevice) !== syncOnly(selected) ||
            canSelectAgent(priorDevice.capabilities) !== canSelectAgent(selected.capabilities) ||
            priorDevice.capabilities.includes('input_schema_v2') !== selected.capabilities.includes('input_schema_v2')) {
            this.refreshAgents(selected);
          }
        }
        else { this.selectedDesktop = ''; this.resetHomeMetadata(); this.recoverHome(); }
      } catch (error) {
        if (epoch !== this.desktopEpoch || desktopConnection() !== connection) return;
        if (error instanceof SettingsRejected && (error.httpStatus === 403 || error.code === 47002)) {
          this.dropRemoteRows('revoked');
          this.resetHomeMetadata();
          this.resetDesktopAccess();
          this.catalog = {items:[]};
          this.catalogLoaded = false;
          this.selectedDesktop = '';
          this.agentDirectories = new Map();
          this.readyAgentIds.clear();
          this.catalogError = '远程控制授权已失效。';
        } else if (error instanceof SettingsRejected && (error.httpStatus === 429 || error.code === 47011)) {
          this.catalogError = '请求过于频繁，请稍后重试。';
        } else {
          this.catalogError = commandErrorMessage(error instanceof SettingsRejected ? error.code : undefined,
            '电脑列表加载失败',error as Error);
        }
        if (this.locationOpen) {
          this.pickerPresence.confirmationFailed();
          this.publishPickerPresence();
        }
      }
      finally {
        if (this.devicesOpen || this.locationOpen) {
          const remaining = 400 - (systemDateTime.getUptime(systemDateTime.TimeType.STARTUP) - started);
          if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve,remaining));
        }
        if (epoch === this.desktopEpoch) {
          this.catalogBusy = false;
          if (!this.waitingRetryCaps) this.finishDesktopRetry(this.catalogError);
          if (this.catalogRefreshPending && this.pageVisible && (this.devicesOpen || this.locationOpen)) this.refreshCatalog();
        }
      }
    } else if (localPreview || this.accountLabel) {
      this.getUIContext().getPromptAction().showToast({message:'当前未连接电脑服务'});
    } else { this.openLogin(); }
  }
  private useDesktop(device: Desktop): void {
    const current = this.findDesktop(device.deviceId);
    if (!current || !readable(current) || this.cloudCreating || this.sendingText) { return; }
    playTapFeedback();
    this.chooseLocation(false);
    this.selectSession('');
    analytics.record('device_action',{'operation':'select','entry':'devices',
      'connection_status':current.connectionStatus === 'online' || current.connectionStatus === 'offline' ? current.connectionStatus : 'unknown'});
    this.selectHomeDesktop(current.deviceId);
    this.refreshAgents(current);
    if (!canCreate(current)) this.settle(true);
    else this.recoverHome();
  }
  @State @Watch('syncPickerMonitor') locationOpen:boolean = false;
  @State pickerOnline:boolean = true;
  @State pickerManual:boolean = false;
  @State pickerThrottled:boolean = false;
  private pickerThrottleTimer:number = -1;
  private pickerPoll:number = -1;
  private pickerNetwork?:deviceNetwork.NetConnection;
  private pickerPresence = new DesktopSyncDisplay('connection');
  private pickerConfirmTimer:number = -1;
  @State pickerConnections:Map<string,string> = new Map<string,string>();
  private resetPickerPresence():void {
    clearTimeout(this.pickerConfirmTimer);
    this.pickerConfirmTimer = -1;
    this.pickerPresence = new DesktopSyncDisplay('connection');
    if (this.pickerConnections.size) this.pickerConnections = new Map<string,string>();
  }
  private publishPickerPresence():void {
    const shown = new Map<string,string>();
    this.catalog.items.forEach(d => { shown.set(d.deviceId,this.pickerPresence.status(d)); });
    this.pickerConnections = shown;
    if (!this.pickerPresence.needsConfirmation) {
      clearTimeout(this.pickerConfirmTimer);
      this.pickerConfirmTimer = -1;
    } else if (this.pickerConfirmTimer < 0) {
      this.pickerConfirmTimer = setTimeout(() => {
        this.pickerConfirmTimer = -1;
        if (!this.locationOpen || !this.pageVisible || !this.inForeground || this.pickerScope !== this.desktopPickerScope()) return;
        this.pickerPresence.expire(systemDateTime.getUptime(systemDateTime.TimeType.STARTUP));
        this.publishPickerPresence();
        if (this.pickerOnline) this.refreshCatalog();
      },4000);
    }
  }
  private stopPickerMonitor():void {
    this.resetPickerPresence();
    clearInterval(this.pickerPoll);
    this.pickerPoll = -1;
    this.pickerNetwork?.unregister(() => {});
    this.pickerNetwork = undefined;
    this.pickerManual = false;
  }
  private syncPickerMonitor():void {
    if (!this.pageVisible || !this.inForeground) { this.stopPickerMonitor(); return; }
    if (!this.locationOpen) this.resetPickerPresence();
    if (this.pickerNetwork) return;
    const net = deviceNetwork.createNetConnection();
    this.pickerNetwork = net;
    const readNetwork = ():boolean => {
      try { return deviceNetwork.hasDefaultNetSync(); } catch (_) { return this.pickerOnline; }
    };
    this.pickerOnline = readNetwork();
    const refresh = ():void => {
      if (this.locationOpen && this.pickerNetwork === net && this.pickerOnline && desktopConnection() && this.pickerScope === this.desktopPickerScope()) this.refreshCatalog();
    };
    const changed = ():void => {
      if (this.pickerNetwork !== net) return;
      const wasOnline = this.pickerOnline;
      this.pickerOnline = readNetwork();
      if (!wasOnline && this.pickerOnline) {
        if (this.locationOpen) refresh(); else if (desktopConnection()) this.refreshCatalog();
        this.scheduleLive();
        if (this.pendingText && !this.sendingText) this.queueTextCheck();
      }
    };
    net.on('netAvailable',changed); net.on('netLost',changed); net.register(() => {});
    this.pickerPoll = setInterval(refresh,15000);
  }
  private async manualPickerRefresh():Promise<void> {
    if (!this.pickerOnline) return;
    this.pickerManual = true;
    const work:Promise<void>[] = [];
    if (!this.catalogBusy && !this.pickerThrottled && desktopConnection()) {
      this.pickerThrottled = true;
      clearTimeout(this.pickerThrottleTimer);
      this.pickerThrottleTimer = setTimeout(() => { this.pickerThrottled = false; },3000);
      work.push(this.refreshCatalog());
    }
    if (this.pickerCloud && !this.locationLoading) work.push(this.discoverLocation());
    if (work.length) analytics.record('device_action',{'operation':'refresh','entry':'device_switcher'});
    try { await Promise.all(work); } finally { this.pickerManual = false; }
  }
  @State cloudLocation:boolean = false;
  @State locationLoading:boolean = false;
  @State locationError:string = '';
  @State cloudOptions?:CreationOptions = undefined;
  @State homeRejection?:RunNotice = undefined;
  @State locationAccess?:CloudAccess = undefined;
  @State cloudCreating:boolean = false;
  @State cloudDraft:string = '';
  @State @Watch('syncCameraDrafts') cloudAttachments:HomeAttachment[] = [];
  @State createModelOpen:boolean = false;
  private homeUploads:CloudDraftUploads = new CloudDraftUploads();
  private homeUploadDraft:string = util.generateRandomUUID();
  private releaseHomeUpload?:(id:string)=>void;
  private homeTurnPending?:()=>boolean;
  private discardHomeUploads(confirmed:boolean = false):void {
    let release = this.releaseHomeUpload;
    try { if (confirmed || this.homeTurnPending?.()) release = undefined; } catch (_) { release = undefined; }
    this.homeUploads.discard(release);
    this.homeUploads = new CloudDraftUploads(); this.homeUploadDraft = util.generateRandomUUID();
    this.releaseHomeUpload = undefined; this.homeTurnPending = undefined;
  }
  private async checkHomeCloudFiles(items:HomeAttachment[]):Promise<void> {
    const opts = this.cloudOptions, conn = businessFormsConnection(), key = this.locationKey;
    const current = ():boolean => this.pageVisible && this.cloudLocation && !this.currentId && !!conn && this.locationCurrent(conn) &&
      key===this.locationKey && opts?.version===this.cloudOptions?.version && opts?.mode?.executionMode===this.cloudOptions?.mode?.executionMode;
    const files = await cloudLocalFiles(items,current,this.host().cacheDir);
    const policy = this.cloudOptions?.mode?.inputPolicy;
    if (!current() || !this.locationAccess?.fileUpload || !policy || this.cloudCreating) throw new Error('当前输入已变化');
    validateCloudFiles(files,policy,this.language.startsWith('en'));
  }
  private homeLocation:HomeLocation = new HomeLocation();
  private locationOwner:string = '';
  private locationEpoch:number = 0;
  private locationKey:string = '';
  private locationCurrent(conn:InputConnection):boolean {
    const now = businessFormsConnection();
    return !!now && now.owner===conn.owner && now.origin===conn.origin && now.headers.Authorization===conn.headers.Authorization &&
      now.headers.authorization===conn.headers.authorization;
  }
  private async discoverLocation(recoverWrites:boolean = true):Promise<void> {
    const epoch = ++this.locationEpoch, conn = businessFormsConnection();
    const owner = conn ? JSON.stringify([conn.origin,conn.owner]) : '';
    if (!localPreview) this.homeLocation.bind(this.host(),conn);
    if (!conn || this.locationOwner!==owner) {
      this.discardHomeUploads(); this.cloudAttachments = [];
      this.locationOwner = owner;
      this.homeRejection = undefined; this.cloudDraft = ''; this.locationKey = ''; this.cloudOptions = undefined; this.locationAccess = undefined; this.cloudLocation = false;
    }
    if (!conn) { this.locationLoading = false; return; }
    this.locationLoading = true; this.locationError = '';
    const read = cloudRead(conn);
    let loadingCapabilities = true;
    try {
      const access = cloudAccess(await read('capabilities',''));
      if (epoch!==this.locationEpoch || !this.locationCurrent(conn)) return;
      if (!access) {
        this.locationAccess = undefined; this.cloudOptions = undefined; this.locationError = '当前环境暂未开放云端运行'; return;
      }
      loadingCapabilities = false;
      const key = JSON.stringify([conn.origin,conn.owner,access.environment]);
      if (this.locationKey!==key) {
        this.discardHomeUploads(); this.cloudAttachments = [];
        this.homeRejection = undefined; this.cloudDraft = ''; this.cloudOptions = undefined;
        this.cloudLocation = this.homeLocation.resolve(key,cloudPermitted(access.admission));
        this.recoverHome();
        this.locationKey = key;
      }
      this.locationAccess = access;
      if (recoverWrites && this.cloudLocation && !this.currentId && this.pageVisible) {
        await this.recoverCloudHome(conn,access,key);
        if (epoch!==this.locationEpoch || !this.locationCurrent(conn)) return;
      }
      if (!access.mainAgent) { this.cloudOptions = undefined; this.locationError = '云端服务暂不可用'; return; }
      const raw = await read('main-agent',access.environment);
      if (epoch===this.locationEpoch && this.locationCurrent(conn)) this.cloudOptions = creationOptions(raw,this.cloudOptions);
    } catch (e) {
      if (epoch===this.locationEpoch && this.locationCurrent(conn)) {
        this.locationError = e instanceof CloudReadFailure && e.status===401 ? '需要验证登录状态' :
          loadingCapabilities && e instanceof CloudReadFailure && [404,501].includes(e.status) ? '当前环境暂未开放云端运行' :
          !(e instanceof CloudReadFailure) && Number((e as BusinessError).code)>0 ? '连接失败' : '云端服务暂不可用';
        if (e instanceof CloudReadFailure && e.status>=400 && e.status<500 && ![408,429].includes(e.status) ||
          this.locationError==='当前环境暂未开放云端运行') this.cloudOptions = undefined;
        if (this.locationError==='当前环境暂未开放云端运行') this.locationAccess = undefined;
      }
    } finally { if (epoch===this.locationEpoch) this.locationLoading = false; }
  }
  private chooseLocation(cloud:boolean):void {
    if (this.cloudCreating || this.sendingText) return;
    if (this.cloudLocation && !cloud) this.discardHomeUploads();
    if (cloud) settingsConversation.clear();
    if (cloud) this.initialPermission = '';
    this.cloudLocation = cloud; this.locationOpen = false; this.editorGeneration++;
    if (cloud) this.recoverHome();
    this.homeLocation.pick(this.locationKey,cloud);
    if (cloud && this.locationKey) this.discoverLocation();
  }
  private openLocation():void {
    playTapFeedback();
    if (this.currentId || (!businessFormsConnection() && !desktopConnection())) { this.openDevices(); return; }
    analytics.record('navigation',{'page':'device_switcher','entry':'home'});
    this.pickerCloud = !!businessFormsConnection();
    this.pickerScope = this.desktopPickerScope();
    this.pickerError = '';
    this.locationOpen = true;
    if (this.pickerOnline) {
      this.discoverLocation();
      if (desktopConnection()) this.refreshCatalog();
    }
  }
  private async recoverCloudHome(conn:InputConnection,access:CloudAccess,key:string):Promise<void> {
    const visible = ():boolean => this.pageVisible && !this.currentId && this.cloudLocation && this.locationCurrent(conn) && this.locationKey===key;
    const read = cloudRead(conn,access.errorContractV2);
    await recoverCloudWrites(this.host(),key,(path,body,images) => {
      if (!visible()) throw new Error('当前运行位置已变化');
      return read(path,access.environment,body,undefined,images);
    },(route,error) => {
      if (route!=='tasks' || !visible()) return;
      if (!error) this.homeRejection = undefined;
      else if (error instanceof CloudReadFailure && error.failure) this.homeRejection = cloudFailureNotice(error.failure,[error.diagnosticId]);
    },id => this.host().getApplicationContext().eventHub.emit('cloudTaskRetired',conn.origin,conn.owner,access.environment,id));
  }
  private async sendCloudHome(dictated:boolean = false):Promise<void> {
    const conn = businessFormsConnection(), access = this.locationAccess, opts = this.cloudOptions, draft = this.cloudDraft;
    const files = this.cloudAttachments.slice(), fileKey = JSON.stringify(files.map(f => f.id));
    if (!conn || !access || !opts?.mode || !this.cloudLocation || (!draft.trim() && !files.length) ||
      !cloudPermitted(access.admission) || opts.mode.availability && !cloudPermitted(opts.mode.availability) || this.locationLoading || this.locationError) return;
    const key = JSON.stringify([conn.origin,conn.owner,access.environment]);
    const submit = analytics.begin('input_submit',{'operation':'submit','page':'cloud_new','conversation_state':'new',
      'input_mode':dictated ? 'voice' : 'text','attachment_count':String(files.length)});
    if (key!==this.locationKey || this.cloudCreating || activeCloudWrites.has(key)) {
      submit.record('local_result','blocked',{'reason_code':'busy'}); return;
    }
    if (!opts.model?.modelRef || !opts.model.version) {
      submit.record('local_result','blocked',{'reason_code':'model_unavailable'});
      if (opts.mode.models?.length) this.createModelOpen = true;
      return;
    }
    if (new util.TextEncoder().encodeInto(draft).length>(access.textLimit || 65536)) {
      this.getUIContext().getPromptAction().showToast({message:this.tr('输入内容过长，请精简后重试。')}); return;
    }
    const read = cloudRead(conn,access.errorContractV2), journal = cloudTurnJournal(this.host(),key), staged = this.homeUploads;
    this.homeTurnPending = ():boolean => !!journal.get();
    this.releaseHomeUpload = (id:string):void => {
      read('assets/uploads/'+id+'/abort',access.environment,JSON.stringify({requestId:util.generateRandomUUID()})).catch(() => {});
    };
    const current = ():boolean => this.pageVisible && !this.currentId && this.cloudLocation && this.locationCurrent(conn) &&
      this.locationKey===key && this.homeUploads===staged && this.cloudDraft===draft &&
      this.cloudOptions?.version===opts.version && this.cloudOptions?.mode?.executionMode===opts.mode?.executionMode &&
      this.cloudOptions?.model?.modelRef===opts.model?.modelRef && this.cloudOptions?.model?.version===opts.model?.version &&
      fileKey===JSON.stringify(this.cloudAttachments.map(f => f.id));
    const pending:CloudPendingInput = {requestId:util.generateRandomUUID(),text:draft,attachments:files,afterSeq:'0'};
    const ownsPreview = ():boolean => this.homeCloud[0]?.initialInput?.requestId===pending.requestId && !this.homeCloud[0]?.id;
    let uploading = false, postedRoute = '';
    submit.record('dispatch','started');
    activeCloudWrites.add(key); this.cloudCreating = true; this.homeRejection = undefined;
    try {
      if (cloudCommandJournal(this.host(),key).get()) throw new Error('上一项操作正在确认，请稍后重试');
      this.homeCloud = [{id:'',origin:conn.origin,owner:conn.owner,environment:access.environment,
        title:draft.trim().slice(0,80),initialInput:pending,composerWhileLoading:true}];
      let assets:CloudInputAsset[] = [];
      if (files.length) {
        uploading = true;
        if (!access.fileUpload || !opts.mode.inputPolicy) throw new Error('附件数量或大小超过限制');
        assets = await uploadCloudInputs(conn,access.environment,access.uploadTargetPolicy ?
          {catalogVersion:opts.version,executionMode:opts.mode.executionMode} : undefined,opts.mode.inputPolicy,
          this.homeUploadDraft,files,staged,current,this.language.startsWith('en'),this.host().cacheDir);
        if (!current()) return;
        uploading = false;
      }
      let task = '';
      const ok = await resolveFollowTurn(createTurn(opts.version,opts.mode.executionMode,draft,pending.requestId,
        {modelRef:opts.model.modelRef,version:opts.model.version},assets,access.imageGeneration===true && this.cloudOptions?.mode?.imageGeneration?.available===true),journal,
        (path,body,images) => { postedRoute = path; return read(path,access.environment,body,undefined,images); },turnRejected,(id,run,message) => { task = id; pending.runId = run; pending.messageId = message; },
        (stage,outcome,id) => {
          if (stage==='local_result' && outcome==='failed') submit.record(stage,outcome,{'reason_code':'persistence'});
          else submit.record(stage,outcome,{'command_id':id});
        });
      if (!this.pageVisible || this.currentId || !this.cloudLocation || !this.locationCurrent(conn) || this.locationKey!==key) return;
      if (postedRoute==='tasks') this.homeRejection = undefined;
      if (!ok) throw new Error('上次发送已确认，请再次发送当前消息');
      if (current()) { this.cloudDraft = ''; this.cloudAttachments = []; }
      if (staged===this.homeUploads) this.discardHomeUploads(true);
      if (ownsPreview()) {
        this.homeCloud = [{id:task,owner:conn.owner,origin:conn.origin,environment:access.environment,
          title:draft.trim().slice(0,80),initialInput:pending,composerWhileLoading:true}];
      }
    } catch (e) {
      if (!this.pageVisible || this.currentId || !this.cloudLocation || !this.locationCurrent(conn) || this.locationKey!==key) return;
      if ((!postedRoute || postedRoute==='tasks') && e instanceof CloudReadFailure && e.failure) {
        this.homeRejection = cloudFailureNotice(e.failure,[e.diagnosticId]);
      } else {
        this.getUIContext().getPromptAction().showToast({message:this.tr(cloudSubmitMessage(e as Error,true))});
      }
      if (postedRoute==='tasks' && !uploading && e instanceof CloudReadFailure && e.status===422 && e.code===48023 && staged===this.homeUploads) this.discardHomeUploads();
      if ((!postedRoute || postedRoute==='tasks') && (cloudModelChanged(e as Error) || cloudAdmissionChanged(e as Error))) {
        if (ownsPreview()) this.closeHomeCloud();
        // Refresh just the directory. Do not recover or replay the rejected write.
        this.discoverLocation(false);
      }
    } finally {
      if (ownsPreview()) this.closeHomeCloud();
      this.cloudCreating = false; activeCloudWrites.delete(key);
    }
  }
  @State pickerCloud:boolean = false;
  @State pickerError:string = '';
  private pickerScope:string = '';
  private desktopPickerScope():string {
    const conn = desktopConnection();
    return conn ? JSON.stringify([conn.origin,conn.owner]) : '';
  }
  private pickerRank(d:Desktop):number {
    if (canCreate(d)) return 0;
    if (!readable(d)) return 3;
    return d.connectionStatus === 'online' ? 1 : 2;
  }
  private pickerSyncError(d:Desktop):boolean {
    return d.connectionStatus === 'online' && readable(d) && d.remoteEnabled && !d.connectionBlockReason &&
      d.connection?.connectionState !== 'removed' && d.syncStatus === 'error';
  }
  private pickerStatus(d:Desktop):string {
    const removed = d.connection?.connectionState === 'removed';
    const displayed = this.pickerConnections.get(d.deviceId) ?? d.connectionStatus;
    if (!readable(d)) return removed ? '连接已断开，需在电脑端恢复' : deviceStatus(d,d.syncStatus,displayed);
    const online = d.connectionStatus === 'online';
    if (this.pickerSyncError(d)) return '在线 · 记录同步异常';
    if (canCreate(d)) return '在线';
    if (online && syncOnly(d)) return '仅云端同步 · 可查看历史';
    if (!removed && (!d.remoteEnabled || d.connectionBlockReason === 'REMOTE_DISABLED')) return '远控已关闭 · 可查看历史';
    if (!removed && !d.connectionBlockReason && !online && displayed === 'offline') return '电脑离线 · 可查看历史';
    return '仅查看历史';
  }
  private pickComputer(id:string):void {
    const d = this.findDesktop(id);
    if (!d || !readable(d) || this.desktopPickerScope() !== this.pickerScope || this.cloudCreating || this.sendingText) {
      this.pickerError = '设备信息正在同步，请稍后重试'; return;
    }
    analytics.record('device_action',{'operation':'select','entry':'device_switcher',
      'connection_status':d.connectionStatus === 'online' || d.connectionStatus === 'offline' ? d.connectionStatus : 'unknown'});
    if (this.cloudLocation || this.selectedDesktop !== id) playTapFeedback();
    this.chooseLocation(false);
    if (this.selectedDesktop !== id || !this.agentCatalog) { this.selectHomeDesktop(id); this.refreshAgents(d); }
    this.recoverHome();
  }
  private pickerLargeText():boolean { return (this.host()?.config?.fontSizeScale ?? 1) >= 1.5; }
  @Builder
  pickerSelection(selected:boolean) {
      Stack() {
        if (selected) {
          Stack() { Image($r('app.media.device_check')).width(10.5).height(10.5).colorFilter(iconTint($r('app.color.primary_action_text'))) }
            .width(20).height(20).borderRadius(10).backgroundColor($r('app.color.primary_action_surface'))
        }
      }.width(24).height(24)
  }
  private cloudPickerSubtitle():string {
    if (this.locationAccess) return this.locationAccess.admission?.available ? '无需连接电脑' : '可查看云端任务';
    return this.locationLoading ? '正在连接云端…' : '云端服务暂不可用';
  }
  @Builder
  pickerRow(d:Desktop,selected:boolean) {
    Row({space:12}) {
      if (!this.pickerLargeText()) {
        Stack() {
          Image($r('app.media.drawer_computer')).width(18).height(18)
            .colorFilter(iconTint(canCreate(d) && !this.pickerSyncError(d) ? $r('app.color.ink') : $r('app.color.supporting_icon')))
        }.width(36).height(36).borderRadius(10).backgroundColor(selected ? $r('app.color.location_selected_icon') : $r('app.color.device_secondary_surface'))
          .border({width:0.5,color:$r('app.color.border'),radius:10})
      }
      Column({space:3}) {
        Text(d.name?.trim() ? d.name : d.hostName || this.tr('未命名电脑')).fontSize(15).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
          .maxLines(this.pickerLargeText() ? 100 : 2).textOverflow({overflow:TextOverflow.Ellipsis})
        Row({space:6}) {
          Circle().width(6).height(6).foregroundColor(this.pickerSyncError(d) ? $r('app.color.history_warning') :
            canCreate(d) ? $r('app.color.cloud_online') : $r('app.color.profile_menu_arrow'))
          Text(this.tr(this.pickerStatus(d))).fontSize(12.5).lineHeight('17fp')
            .fontColor(this.pickerSyncError(d) ? $r('app.color.history_warning') :
              canCreate(d) ? $r('app.color.history_success') : $r('app.color.secondary'))
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      this.pickerSelection(selected)
    }.id('location-computer-'+d.deviceId).width('100%').constraintSize({minHeight:62}).padding({left:14,right:14,top:12,bottom:12})
      .backgroundColor(selected ? $r('app.color.location_selected') : $r('app.color.surface'))
      .accessibilitySelected(selected).opacity(readable(d) ? 1 : 0.55).enabled(readable(d) && !this.cloudCreating && !this.sendingText)
      .onClick(() => this.pickComputer(d.deviceId))
  }
  @Builder
  pickerHint(message:string,controlId:string) {
    Row({space:8}) {
      Image($r('app.media.notice_info_circle')).width(15).height(15).margin({top:2}).colorFilter(iconTint($r('app.color.history_warning')))
      Text(this.tr(message)).layoutWeight(1).fontSize(14).fontColor($r('app.color.secondary'))
    }.id(controlId).width('100%').alignItems(VerticalAlign.Top).padding({left:14,right:14,top:10,bottom:10})
      .backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:14})
  }
  @Builder
  locationSheet() {
    Column() {
      if (!this.locationCanHalfExpand()) { sheetHandle(14) }
      Row({space:8}) {
        Text(this.tr(this.pickerCloud ? '选择运行位置' : '选择设备')).layoutWeight(1).fontSize(22).lineHeight('29fp').fontWeight(600)
        SheetIconButton({pickerStyle:true,dimmed:!this.pickerOnline,controlId:'location-refresh',icon:$r('app.media.device_refresh'),label:this.tr(this.pickerCloud ? '刷新运行位置' : '刷新电脑列表'),busy:this.pickerManual && (this.locationLoading || this.catalogBusy),
          available:this.pickerOnline && ((!this.catalogBusy && !this.pickerThrottled) || (this.pickerCloud && !this.locationLoading)),action:() => { this.manualPickerRefresh(); }})
        SheetIconButton({pickerStyle:true,controlId:'location-close',label:this.tr('关闭'),action:() => { this.locationOpen = false; }})
      }.width('100%').padding({left:20,right:12,top:2,bottom:10})
      Scroll() {
        Column({space:18}) {
          if (this.pickerCloud) {
            Row({space:12}) {
              if (!this.pickerLargeText()) {
                Stack() {
                  Image($r('app.media.search_cloud')).width(16.5).height(16.5)
                    .colorFilter(iconTint(this.locationAccess ? $r('app.color.ink') : $r('app.color.supporting_icon')))
                }.width(36).height(36).borderRadius(10).backgroundColor(this.cloudLocation ? $r('app.color.location_selected_icon') : $r('app.color.device_secondary_surface'))
                  .border({width:0.5,color:$r('app.color.border'),radius:10})
              }
              Column({space:3}) {
                Text(this.tr('云端运行')).fontSize(15).lineHeight('22fp').fontWeight(600)
                  .fontColor(this.locationAccess ? $r('app.color.ink') : $r('app.color.history_neutral'))
                Text(this.tr(this.cloudPickerSubtitle())).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary'))
                  .maxLines(this.pickerLargeText() ? 100 : 2).textOverflow({overflow:TextOverflow.Ellipsis})
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              this.pickerSelection(this.cloudLocation)
            }.id('location-cloud').width('100%').constraintSize({minHeight:62}).padding({left:14,right:14,top:12,bottom:12})
              .backgroundColor(this.cloudLocation ? $r('app.color.location_selected') : $r('app.color.surface'))
              .border({width:0.5,color:$r('app.color.border'),radius:18}).accessibilitySelected(this.cloudLocation)
              .opacity(this.locationAccess ? 1 : 0.6).enabled(!!this.locationAccess && !this.cloudCreating && !this.sendingText)
              .onClick(() => { if (!this.cloudLocation) playTapFeedback(); this.chooseLocation(true); })
          }
          if (!this.pickerOnline) { this.pickerHint('网络不可用，显示上次同步的电脑状态','location-offline') }
          if (this.pickerError || this.catalogError) {
            this.pickerHint(this.pickerError || this.catalogError,'location-error')
          }
          Column({space:8}) {
            Text(this.tr('我的电脑')).width('100%').padding({left:4}).fontSize(12).fontWeight(600).fontColor($r('app.color.secondary'))
            if (!this.catalog.items.length && this.catalogBusy) {
              Row({space:12}) {
                if (!this.pickerLargeText()) {
                  Blank().width(36).height(36).borderRadius(10).backgroundColor($r('app.color.device_secondary_surface'))
                }
                Column({space:6}) {
                  Blank().width(132).height(14).borderRadius(4).backgroundColor($r('app.color.device_secondary_surface'))
                  Blank().width(64).height(11).borderRadius(3.5).backgroundColor($r('app.color.device_secondary_surface'))
                }.alignItems(HorizontalAlign.Start)
              }.id('location-loading').accessibilityText(this.tr('正在刷新电脑列表…')).width('100%').constraintSize({minHeight:62})
                .padding({left:14,right:14,top:12,bottom:12}).backgroundColor($r('app.color.surface'))
                .border({width:0.5,color:$r('app.color.border'),radius:18})
            }
            if (this.catalog.items.length) {
              Column() {
                ForEach(this.catalog.items.slice().sort((a:Desktop,b:Desktop) => this.pickerRank(a)-this.pickerRank(b)),(d:Desktop,index:number) => {
                  this.pickerRow(d,!this.cloudLocation && this.selectedDesktop === d.deviceId)
                  if (index < this.catalog.items.length-1) { Divider().strokeWidth(0.5).margin({left:this.pickerLargeText() ? 14 : 62}) }
                },(d:Desktop,index:number) => JSON.stringify([d,this.pickerConnections.get(d.deviceId),this.selectedDesktop,this.cloudLocation,index,this.catalog.items.length]))
              }.width('100%').borderRadius(18).clip(true).border({width:0.5,color:$r('app.color.border'),radius:18})
            }
            if (this.catalog.items.length || !this.catalogBusy) {
              Row({space:12}) {
                if (!this.pickerLargeText()) {
                  if (this.catalog.items.length) {
                    Stack() { Image($r('app.media.picker_circle_plus')).width(17).height(17).colorFilter(iconTint($r('app.color.supporting_icon'))) }.width(36)
                  } else {
                    Stack() { Image($r('app.media.drawer_computer')).width(18).height(18).colorFilter(iconTint($r('app.color.ink'))) }
                      .width(36).height(36).borderRadius(10).backgroundColor($r('app.color.device_secondary_surface'))
                      .border({width:0.5,color:$r('app.color.border'),radius:10})
                  }
                }
                Column({space:3}) {
                  Text(this.tr(this.catalog.items.length ? '管理或连接更多电脑' : '连接你的电脑')).fontSize(this.catalog.items.length ? 14.5 : 15).fontWeight(this.catalog.items.length ? 500 : 600).fontColor($r('app.color.ink'))
                  if (!this.catalog.items.length) { Text(this.tr('用手机远程指挥电脑操作本地文件与工具')).fontSize(12.5).fontColor($r('app.color.secondary')) }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Image($r('app.media.reply_chevron_right')).width(11.5).height(11.5).colorFilter(iconTint($r('app.color.profile_menu_arrow')))
              }.id('location-manage').width('100%').constraintSize({minHeight:this.catalog.items.length ? 50 : 62})
                .margin({top:this.catalog.items.length ? 2 : 0})
                .padding({left:14,right:14,top:this.catalog.items.length ? 13 : 12,bottom:this.catalog.items.length ? 13 : 12})
                .backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:18})
                .onClick(() => { this.locationOpen = false; this.openDevices(); })
            }
          }.width('100%')
        }.width('100%').padding({left:16,right:16,top:6,bottom:24})
      }.id('location-list').width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
  }
  @Builder
  creationModelSheet() {
    CloudModelSheet({rows:cloudModelRows(this.cloudOptions?.mode),selected:this.cloudOptions?.model,searchable:true,
      busy:this.locationLoading,locked:this.cloudCreating,banner:this.cloudOptions && this.locationError ? '刷新失败，当前显示上次加载的列表' :
        this.cloudOptions && (!cloudPermitted(this.locationAccess?.admission) || this.cloudOptions.mode?.availability &&
        !cloudPermitted(this.cloudOptions.mode.availability)) ? '暂时无法新建云端任务' : '',
      emptyTitle:this.locationError || '暂无可用模型',emptyHint:this.locationError==='连接失败' ? '请检查网络连接后重试' :
        this.locationError==='需要验证登录状态' ? '请重新登录后再试' : this.locationError ? '请稍后再试' : '当前账号还没有可用于云端对话的模型',
      onClose:() => { this.createModelOpen = false; },onRefresh:() => this.discoverLocation(),onSelect:(choice:CloudModelChoice) => {
        const opts = this.cloudOptions, model = opts?.mode?.models.find(row => row.modelRef===choice.modelRef && row.version===choice.version);
        if (!opts || !model || this.cloudCreating) return;
        this.cloudOptions = {version:opts.version,mode:opts.mode,model}; this.createModelOpen = false;
      }})
  }
  @State @Watch('homeCloudChanged') homeCloud:CloudTaskParams[] = [];
  private homeCloudChanged():void {
    this.syncShellBars();
    this.syncCameraDrafts();
  }
  private cloudBack?:()=>boolean;

  private openHomeCloud(task:CloudTaskParams):void {
    analytics.page('cloud_conversation',this.searchOpen ? 'search' : this.historyOpen ? 'history' : 'drawer');
    settingsConversation.clear();
    if (!this.homeCloud.some(current => this.cloudKey(current) === this.cloudKey(task))) {
      this.selectSession('');
      this.homeCloud = [task];
      this.recoverHome();
    }
    this.searchOpen = false;
    this.settle(false);
  }
  private cloudKey(task:CloudTaskParams):string {
    return JSON.stringify([task.origin,task.owner,task.environment,task.id]);
  }
  private clearHomeCloud():void {
    if (this.homeCloud.length) this.homeCloud = [];
    this.cloudBack = undefined;
  }
  private closeHomeCloud(task?:CloudTaskParams):void {
    const current = this.homeCloud[0];
    if (!current || (task && this.cloudKey(task) !== this.cloudKey(current))) return;
    this.clearHomeCloud();
    this.recoverHome();
  }
  private onCloudRetired = (origin:string,owner:string,environment:string,id:string):void => {
    if (this.homeCloud.some(task => task.origin===origin && task.owner===owner && task.environment===environment && task.id===id)) {
      this.closeHomeCloud();
    }
  };

  private openDevices(): void {
    analytics.page('devices','drawer');
    this.closeHomeCloud();
    this.settle(false);
    this.searchDetail = false;
    this.searchOpen = false;
    this.devicesOpen = true;
    if (desktopConnection()) { this.refreshCatalog(); }
  }
  @State @Watch('syncShellBars') devicesOpen: boolean = false;
  private searchFromDevices: boolean = false;
  @State historyDevice: string = '';
  @State historyAgent: string = '';
  @State @Watch('syncShellBars') historyOpen: boolean = false;
  private historyFromDevices:boolean = false;
  private returningFromHistory:boolean = false;
  private leaveUnavailableDetail(revoked:boolean):void {
    const detailVisible = !this.searchOpen && !this.historyOpen && !this.devicesOpen;
    const devices = this.devicesOpen || (detailVisible && revoked);
    const search = this.searchOpen || (this.searchDetail && !devices);
    const history = this.historyOpen || (this.historyDetail && !devices && !search);
    this.deleteDialog?.close();
    this.selectSession('',false,search);
    this.historyOpen = history;
    this.searchOpen = search;
    if (devices) this.openDevices();
  }
  private openSessionHistory():void {
    analytics.page('history',this.devicesOpen ? 'devices' : 'drawer');
    if (this.devicesOpen || !this.currentId || this.searchOpen) this.historyFromDevices = this.devicesOpen;
    this.selectSession('');
    this.searchOpen = false; this.searchOrigin = ''; this.historyOpen = true;
  }
  private async leaveSessionHistory():Promise<void> {
    if (!this.historyOpen || this.returningFromHistory) return;
    if (this.historyFromDevices) {
      this.selectSession(''); this.openDevices(); return;
    }
    this.returningFromHistory = true;
    try {
      await router.pushUrl({url:'pages/Profile',params:{account:this.accountLabel}});
      this.selectSession('');
    } catch (_) { this.getUIContext().getPromptAction().showToast({message:this.tr('当前不可用')}); }
    finally { this.returningFromHistory = false; }
  }
  @State @Watch('syncShellBars') historyDetail: boolean = false;
  @State @Watch('syncShellBars') searchDetail: boolean = false;
  private searchOrigin: string = '';
  @State searchEntry:number = 0;
  private readSearchTasks():LocalConversation[] {
    const conn = AppStorage.get<InputConnection>('remoteInputConnection');
    const scope = conn ? JSON.stringify([conn.origin,conn.owner]) : '';
    if (scope !== this.historyScope) throw new Error('账号已切换');
    if (!scope) return localPreview ? this.sessions : [];
    if (!this.snapshotStore) throw new Error('本地任务读取失败');
    const rows = new Map<string,LocalConversation>();
    for (const row of this.snapshotStore.catalog(scope)) {
      if (this.remoteIds.has(row.id)) rows.set(row.id,row);
    }
    for (const row of this.sessions) {
      if (this.remoteIds.has(row.id)) rows.set(row.id,row);
    }
    return Array.from(rows.values());
  }
  private openSearchTask(row:LocalConversation):boolean {
    if (!this.searchOpen || !this.sessions.some(s => s.id === row.id && s.deviceId === row.deviceId)) return false;
    this.selectSession(row.id,false,true);
    this.searchDetail = true;
    this.searchOpen = false;
    return true;
  }
  private returnToSearch(): void {
    this.searchOpen = true;
    this.searchDetail = false;
  }
  private leaveSearch(): void {
    this.searchOpen = false;
    const previous = this.sessions.some(s => s.id === this.searchOrigin) ? this.searchOrigin : '';
    this.selectSession(previous,false,true);
    this.devicesOpen = this.searchFromDevices;
  }
  @State @Watch('syncShellBars') searchOpen: boolean = false;
  @State @Watch('syncShellBars') drawerOpen: boolean = false;
  @State progress: number = 0;
  @State drawerWidth: number = 0;
  private dragging: boolean = false;
  // Keep the system bars clear until the closing animation has actually ended.
  private drawingDrawer:boolean = false;
  private replyScrolling: boolean = false;

  private revealRadius():number {
    return Math.min(48, this.drawerWidth * 0.156) * Math.min(1, this.progress * 6);
  }

  // Blur one continuous silhouette. Reserve 12 vp outside the left edge for
  // the blur, and hide the rest of this narrow strip behind the opaque page.
  @Builder
  revealShadow() {
    Stack({alignContent:Alignment.End}) {
      Column().width(104).height('100%').backgroundColor($r('app.color.drawer_page_shadow'))
        .borderRadius(this.revealRadius())
        .expandSafeArea([SafeAreaType.SYSTEM,SafeAreaType.CUTOUT],[SafeAreaEdge.TOP,SafeAreaEdge.BOTTOM])
    }.width(116).height('100%').translate({x:-12})
      .expandSafeArea([SafeAreaType.SYSTEM,SafeAreaType.CUTOUT],[SafeAreaEdge.TOP,SafeAreaEdge.BOTTOM])
      .blur(this.getUIContext().vp2px(4)).opacity(this.progress)
      .hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
  }

  private drawerPanAllowed(dx:number,dy:number):boolean {
    return this.pageVisible && this.inForeground && !this.loginRequired && this.drawerWidth > 0 &&
      !this.replyScrolling && !this.detailMenuVisible && !this.overlaySession &&
      !this.deleting && !this.desktopMenuId && !this.filesOpen && !this.agentSheet && !this.showCases &&
      !this.locationOpen && !this.createModelOpen && !this.historyOpen && !this.historyDetail &&
      !this.searchOpen && !this.searchDetail && Math.abs(dx) > Math.abs(dy)*1.25 &&
      (this.drawerOpen ? dx < 0 : dx > 0);
  }
  private judgeDrawerPan(info:GestureInfo,event:BaseGestureEvent):GestureJudgeResult {
    // Reject only our own recognizer, before it can cancel a native selection
    // drag. The finger may already have crossed the editor edge at this point.
    if (info.tag !== 'chat-drawer') return GestureJudgeResult.CONTINUE;
    const pan = event as PanGestureEvent;
    // ArkUI indexes fingerList by pointer id, so a single active finger can follow empty slots.
    const fingers = pan.fingerList.filter(finger => !!finger);
    if (!this.drawerPanAllowed(pan.offsetX,pan.offsetY) || fingers.length !== 1) return GestureJudgeResult.REJECT;
    const finger = fingers[0];
    if (!finger) return GestureJudgeResult.REJECT;
    const ui = this.getUIContext();
    const x = ui.vp2px(finger.globalX - pan.offsetX);
    const y = ui.vp2px(finger.globalY - pan.offsetY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return GestureJudgeResult.REJECT;
    const components = ui.getComponentUtils();
    const excluded = this.drawerOpen ? ['drawer-agent-strip'] :
      ['composer-expanded-panel','composer-touch-region','home-editor','desktop-question-answer','cloud-question-answer'];
    for (const id of excluded) {
      try {
        const rect = components.getRectangleById(id);
        if (rect.size.width <= 0 || rect.size.height <= 0) continue;
        if (id === 'composer-expanded-panel' ||
            (x >= rect.windowOffset.x && x <= rect.windowOffset.x + rect.size.width &&
             y >= rect.windowOffset.y && y <= rect.windowOffset.y + rect.size.height)) return GestureJudgeResult.REJECT;
      } catch (_) { /* Only currently mounted fields participate in hit testing. */ }
    }
    return GestureJudgeResult.CONTINUE;
  }
  private beginDrawerPan(event:GestureEvent):void {
    this.dragging = this.drawerPanAllowed(event.offsetX,event.offsetY);
    if (!this.dragging) return;
    this.drawingDrawer = true;
    this.syncShellBars();
    this.getUIContext().getFocusController().clearFocus();
    this.host().getApplicationContext().eventHub.emit('lobsterVoiceDismiss');
  }

  private toggleDrawer(open:boolean):void {
    if (open !== this.drawerOpen) playTapFeedback('primary');
    this.settle(open);
  }

  private settle(open: boolean): void {
    this.drawerNavigationEpoch++;
    if (open && !this.drawerOpen) {
      this.host().getApplicationContext().eventHub.emit('lobsterVoiceDismiss');
      if (!this.syncingHistory || (this.catalogRead && (this.catalogRead.device !== this.drawerCatalogDevice ||
          this.catalogRead.agent !== this.drawerCatalogAgent))) this.syncHistory(false,true);
      if (!this.catalogBusy && (!this.catalogLoaded || this.catalogError) && desktopConnection()) this.refreshCatalog();
      this.refreshGift();
    }
    this.dragging = false;
    this.drawingDrawer = open || this.progress > 0;
    this.drawerOpen = open;
    this.syncShellBars();
    if (open) {
      focusControl.requestFocus('drawer-search');
    }
    const transition = this.drawerNavigationEpoch;
    animateTo({ duration: 230, curve: Curve.EaseOut, onFinish:() => {
      if (open || this.dragging || transition !== this.drawerNavigationEpoch) return;
      this.drawingDrawer = false;
      this.syncShellBars();
    } }, () => {
      this.progress = open ? 1 : 0;
    });
  }

  onBackPress(): boolean {
    if (this.desktopMenuId) { this.desktopMenuId = ''; return true; }
    if (this.deleting) return true;
    if (this.searchOpen) { this.leaveSearch(); return true; }
    if (this.filesOpen) { this.closeFiles(); return true; }
    if (this.drawerOpen || this.progress > 0) {
      this.settle(false);
      return true;
    }
    if (this.devicesOpen) { this.devicesOpen = false; return true; }
    if (this.historyOpen) { this.leaveSessionHistory(); return true; }
    if (this.historyDetail) { this.historyDetail = false; this.historyOpen = true; return true; }
    if (this.searchDetail) { this.returnToSearch(); return true; }
    if (this.homeCloud.length) {
      if (!this.cloudBack?.()) this.closeHomeCloud();
      return true;
    }
    if (this.currentId) { this.selectSession(''); return true; }
    return false;
  }

  @State accountLabel: string = '';
  @State gift?:Gift = undefined;
  @State giftLoadFailed:boolean = false;
  @StorageLink('homeGiftDismissals') homeGiftDismissals:string[] = [];

  private homeGiftOwner():string {
    const conn = businessFormsConnection();
    return conn && !this.loginRequired ? JSON.stringify([conn.origin,conn.owner]) : '';
  }

  private showsHomeRecommendations():boolean {
    return !this.keyboardVisible && !this.editing && !this.customHeader();
  }

  private refreshVisibleGift():void {
    const owner = this.homeGiftOwner();
    if (this.pageVisible && this.inForeground && (this.drawerOpen || (!this.currentId && !this.homeCloud.length &&
      this.showsHomeRecommendations() &&
      !this.homeGiftDismissals.includes(owner)))) this.refreshGift();
  }
  @State awardCredits:string = '';
  @State awardFailed:boolean = false;
  private openingGiftLogin:boolean = false;
  @State awardDays:number = 0;
  @State giftLogin:boolean = false;
  private awardTimer:number = -1;
  private loginForGift(entry:string):void {
    if (this.openingGiftLogin || !this.pageVisible || (entry === 'drawer' ? !this.drawerOpen : this.drawerOpen || !!this.currentId || !!this.homeCloud.length)) return;
    if (localPreview) { this.openLogin(); return; }
    analytics.record('check_in_action',{'operation':'login','entry':entry});
    this.openingGiftLogin = true;
    router.pushUrl({url:'pages/LoginMethod'}).catch(() => {
      this.openingGiftLogin = false;
      if (this.pageVisible) this.showAward('',0);
    });
  }
  private showAward(credits:string,days:number):void {
    playTapFeedback(credits ? 'success' : 'warning');
    this.awardFailed = !credits;
    clearTimeout(this.awardTimer); this.awardCredits = credits; this.awardDays = days;
    this.awardTimer = setTimeout(() => { this.awardCredits = ''; this.awardFailed = false; },
      this.pickerLargeText() ? 4000 : credits ? 2600 : 2000);
  }
  @State giftBusy:boolean = false;
  @State giftClaiming:boolean = false;
  private giftEpoch:number = 0;
  private giftTimer:number = -1;
  private giftOwner?:InputConnection;
  private giftKey:string = '';
  private giftScope:string = '';
  private async refreshGift():Promise<void> {
    const conn = businessFormsConnection();
    if (conn !== this.giftOwner && !(this.giftOwner && currentGiftLogin(this.giftOwner))) {
      this.giftLoadFailed = false;
      this.giftEpoch++; this.giftClaiming = false; this.giftBusy = false; this.gift = undefined;
      this.giftLogin = false; this.awardCredits = ''; this.awardFailed = false; this.giftOwner = conn; this.giftKey = ''; this.giftScope = '';
    }
    if (!conn || workspaceTeamId(conn.owner) || this.giftBusy || !this.pageVisible) { return; }
    const epoch = this.giftEpoch;
    const current = ():boolean => this.pageVisible && epoch === this.giftEpoch && !!currentGiftLogin(conn);
    this.giftBusy = true;
    try {
      const next = await readGift(giftRequest(conn,current));
      if (current()) {
        const scope = next ? JSON.stringify([next.code,next.revision,next.day]) : '';
        if (this.giftScope !== scope || next?.claimed) { this.giftKey = ''; }
        this.giftScope = scope; this.gift = next; this.giftLogin = !!next && !next.authenticated;
        this.giftLoadFailed = false;
      }
    } catch (e) {
      if (current()) {
        if (!this.gift?.claimed) this.gift = undefined;
        this.giftLogin = e instanceof GiftError && [401,40100,40101,51102].includes(e.code);
        this.giftLoadFailed = !this.giftLogin;
      }
    }
    finally { if (current()) { this.giftBusy = false; } }
  }
  private async receiveGift(entry:string = 'drawer'):Promise<void> {
    const conn = businessFormsConnection();
    if (workspaceTeamId(this.businessAccount?.owner)) return;
    if (!this.giftOwner || !currentGiftLogin(this.giftOwner)) { await this.refreshGift(); return; }
    if (this.giftLoadFailed) { this.showAward('',0); await this.refreshGift(); return; }
    if (!conn || !this.gift?.authenticated) { this.loginForGift(entry); return; }
    if (!this.gift.claimable || this.giftBusy) { return; }
    const previous = this.gift;
    const epoch = this.giftEpoch;
    const current = ():boolean => this.pageVisible && epoch === this.giftEpoch && !!currentGiftLogin(conn);
    const claim = analytics.begin('check_in_action',{'operation':'claim','entry':entry});
    this.giftBusy = true; this.giftClaiming = true;
    if (!this.giftKey) { this.giftKey = util.generateRandomUUID(); }
    try {
      const award = await claimGift(previous,this.giftKey,giftRequest(conn,current));
      if (!current()) { return; }
      claim.success();
      this.gift = award.next; this.giftKey = '';
      this.showAward(award.credits,award.days);
      return;
    } catch (e) {
      if (!current()) { return; }
      const code = e instanceof GiftError ? e.code : 0;
      const login = [401,40100,40101,51102].includes(code);
      claim.finish(login ? 'login_required' : code === 51104 ? 'already_claimed' : [51100,51101].includes(code) ? 'unavailable' : 'failed');
      if (login) { this.gift = undefined; this.giftKey = ''; this.giftLogin = true; this.loginForGift(entry); return; }
      else {
        if ([51100,51101,51104,51106].includes(code)) { this.gift = undefined; this.giftKey = ''; }
        if (code === 51104) { this.showAward(previous.reward,0); }
        else if (![51100,51101].includes(code)) { this.showAward('',0); }
      }
    } finally { if (current()) { this.giftBusy = false; this.giftClaiming = false; } }
    if (current()) { await this.refreshGift(); }
  }
  @StorageProp('remoteConnectionError') remoteConnectionError:string = '';
  @StorageProp('businessConnection') @Watch('businessReady') businessAccount?:InputConnection = undefined;
  @StorageProp('remoteInputConnection') @Watch('desktopReady') remoteAccount?:InputConnection = undefined;
  private businessReady():void {
    if (!localPreview) {
      feedbackDiagnostics.configure(this.host().cacheDir,this.businessAccount);
      feedbackDiagnostics.record(this.businessAccount,'auth_ready');
    }
    const connection = businessFormsConnection();
    if (this.homeCloud.some(task => task.origin !== connection?.origin || task.owner !== connection?.owner)) this.closeHomeCloud();
    if (!this.pageVisible) return;
    this.discoverLocation();
    this.refreshVisibleGift();
    this.recoverHome();
  }
  private desktopReady():void {
    const connection = AppStorage.get<InputConnection>('remoteInputConnection');
    this.stopBackground();
    if (!connection || this.historyScope !== JSON.stringify([connection.origin,connection.owner])) {
      this.readProof = undefined;
      this.refreshUnread();
    }
    this.cancelLive();
    if (this.snapshotUnverified) this.messageReadFailed = false;
    this.clearSnapshotRetry();
    this.startRealtime();
    if (!this.pageVisible) return;
    this.syncHistory();
    if (desktopConnection()) {
      this.refreshCatalog(); this.scheduleLive();
      if (!this.currentId) this.recoverHome();
      else if (this.pendingText && !this.sendingText) this.queueTextCheck();
    }
  }
  onPageShow(): void {
    this.stores.show(this.host(),(cache,drafts) => {
      this.snapshotStore = cache;
      this.draftStore = drafts;
      this.storesReady = true;
      this.resumePage();
    });
  }
  private resumePage():void {
    this.openingGiftLogin = false;
    analytics.page(this.devicesOpen ? 'devices' : this.searchOpen ? 'search' : this.historyOpen ? 'history' :
      this.homeCloud.length ? 'cloud_conversation' : this.currentId ? 'conversation' : 'new_task');

    if (AppStorage.get<boolean>('showAboutAfterSwitch')) {
      AppStorage.setOrCreate('showAboutAfterSwitch',false);
      router.pushUrl({url:'pages/Profile',params:{showAbout:true,account:localPreview ? '本地调试账号' : this.accountLabel}});
    }
    this.host().getApplicationContext().eventHub.emit('lobsterIndexVisible');
    this.pageVisible = true; this.syncShellBars(); this.startRealtime(); this.syncPickerMonitor(); this.discoverLocation(); this.restoreAgentPicker();
    clearInterval(this.giftTimer); this.refreshVisibleGift();
    this.giftTimer = setInterval(() => this.refreshVisibleGift(),60000);
    const resume = this.displayedGeneration === cacheGeneration() ? this.resumeTarget : undefined;
    this.resumeTarget = undefined;
    if (this.displayedGeneration !== cacheGeneration()) {
      this.displayedGeneration = cacheGeneration(); this.historyEpoch++; this.clearManifests();
      this.cancelLive(); this.clearSnapshotRetry(); this.liveControl = undefined; this.liveSequence = ''; this.liveViewVersion = undefined; this.partialHistory = undefined; this.historyRoute = undefined; this.liveStale = false;
      this.readingMessages = false; this.messageReadFailed = false; this.beforeMessage = ''; this.olderCursors.clear();
      this.sessions = this.sessions.map((s:LocalConversation):LocalConversation => {
        if (!this.remoteIds.has(s.id)) { return s; }
        return {id:s.id,controlVersion:s.controlVersion,deletionGuard:s.deletionGuard,title:s.title,isForked:s.isForked,deviceId:s.deviceId,deviceName:s.deviceName,preview:s.preview,deviceHostName:s.deviceHostName,statusLabel:s.statusLabel,agentIcon:s.agentIcon,runFinishedAt:s.runFinishedAt,runStatusVersion:s.runStatusVersion,agentVersion:s.agentVersion,agentState:s.agentState,agentKind:s.agentKind,runId:s.runId,agentId:s.agentId,agentName:s.agentName,
          updatedAt:s.updatedAt,runStatus:s.runStatus,messages:[],tools:[]};
      });
    }
    if (this.remoteIds.has(this.currentId) && !this.readingMessages) {
      this.refreshCatalog();
      this.restoreHistory(this.currentId,'',this.activityPageLimit,resume);
    }
    const destination = AppStorage.get<ScheduleDestination>('scheduleDestination');
    if (destination) AppStorage.delete('scheduleDestination');
    const connection = scheduleConnection();
    const selected = this.currentId;
    this.syncHistory().then(() => {
      if (!destination || !connection || scheduleConnection() !== connection || !this.pageVisible || this.currentId !== selected ||
        destination.owner !== connection.owner || destination.origin !== connection.origin) return;
      if (this.remoteIds.has(destination.session) && this.sessions.some(s => s.id === destination.session && s.deviceId === destination.device)) {
        this.selectSession(destination.session);
      } else {
        this.getUIContext().getPromptAction().showToast({message:this.language === 'en' ? 'Conversation is syncing. Check your computer history.' : '会话同步中，请稍后查看电脑历史。'});
      }
    });
    this.recoverHome();
    if (localPreview) { this.accountLabel = '本地调试账号'; this.setDraftOwner('preview:local'); return; }
    const request = ++this.draftAccountRequest;
    accountService.currentAccountId?.().then((id: string) => {
      if (request === this.draftAccountRequest) { this.setDraftOwner(id ? 'account:' + id : ''); }
    }).catch(() => { if (request === this.draftAccountRequest) { this.setDraftOwner(''); } });
    accountService.currentAccount?.().then((label: string) => { this.accountLabel = label; })
      .catch(() => { this.accountLabel = ''; });
  }

  private openLogin(): void {
    if (localPreview) { this.getUIContext().getPromptAction().showToast({ message: '本地调试模式，尚未连接账号服务' }); return; }
    if (this.accountLabel) { return; }
    this.settle(false);
    router.pushUrl({ url: 'pages/LoginMethod' });
  }

  @State private titleSlotWidth:number = 248;

  @StorageProp('mandatoryLogin') loginRequired:boolean = false;
  private canPromptForUpdate():boolean {
    return this.pageVisible && this.inForeground && !this.loginRequired && !this.currentId && !this.homeCloud.length &&
      !this.drawerOpen && this.progress === 0 && !this.showCases && !this.locationOpen && !this.createModelOpen &&
      !this.agentSheet && !this.deleting && !this.sendingText && !this.pendingText && !this.cloudCreating;
  }
  @Builder
  homeNavigation() {
    Row() {
      if (this.searchDetail || this.historyDetail) {
        Button({type:ButtonType.Circle,stateEffect:false}) { glassBackFace() }
          .padding(0).id(this.historyDetail ? 'detail-back-history' : 'detail-back-search').width(48).height(48).accessibilityText(this.tr('返回'))
          .backgroundColor(Color.Transparent).onClick(() => {
            if (this.historyDetail) { this.historyOpen = true; this.historyDetail = false; } else { this.returnToSearch(); }
          })
      } else {
        Button({ type: ButtonType.Circle, stateEffect: false }) {
          drawerMenuFace()
        }.width(48).height(48).padding(0).backgroundColor(Color.Transparent)
          .id('session-drawer').accessibilityText(this.tr('打开菜单')).onClick(() => this.toggleDrawer(true))
      }
      if (this.currentId) {
        Row() {
          if (this.current()) {
            ConversationTitle({slotWidth:this.titleSlotWidth,
              headerAvatar:conversationAvatar(this.current()!,this.agentDirectories.get(this.current()!.deviceId || '')),session:this.current()!,stopping:!!this.liveControl &&
              (this.liveControl.status === 'cancelling' || ['queued','running'].includes(this.liveControl.status) && this.stopRecords.has(this.stopKey(this.liveControl))),
              interrupted:this.liveStale || this.messageReadFailed ||
              this.findDesktop(this.current()!.deviceId || '')?.connectionStatus === 'offline'})
          }
        }.layoutWeight(1).justifyContent(FlexAlign.Center)
          .onAreaChange((_,area) => { this.titleSlotWidth = Math.min(248,Number(area.width)); })
        ConversationMoreButton({target:this.currentId,onOpenChange:(open:boolean) => { this.detailMenuVisible = open; },filesAllowed:!!this.current() && this.awaitingCreatedSnapshot!==this.currentId,
          deleteAllowed:!this.deletionReason(this.current()),openFiles:(id:string) => {
            if (id===this.currentId && this.awaitingCreatedSnapshot!==id) this.openFiles();
          },remove:(id:string) => {
            const item = this.current();
            if (item?.id===id) this.confirmDelete(item);
          }})
      }
    }.width(this.historyDetail || this.searchDetail ? 'calc(100% + 8vp)' : '100%').height(navigationHeight)
      .bindSheet(this.filesOpen, this.fileSheet(), {
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        height:Math.min(680,Math.max(120,(this.visibleHeight-54)*0.68)),
        width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM, showClose:false, dragBar:false, backgroundColor:$r('app.color.drawer_canvas'), maskColor:$r('app.color.modal_scrim'),onWillAppear:() => this.filesBars.sheet(this.host(),$r('app.color.drawer_canvas')),
        shouldDismiss:(sheet:SheetDismiss) => { this.closeFiles(); sheet.dismiss(); },
        onWillDisappear:() => this.filesBars.hide(),onDisappear:() => { if (!this.filesOpen) this.fileSheets = []; }})
  }

  private showPartialStatus():boolean {
    return this.pickerOnline && !!this.partialHistory && !this.snapshotError && !this.detailPlaceholder();
  }
  @Builder
  home() {
    Column() {
      if (!this.currentId) {
        this.homeNavigation()
        HomePromotions({active:this.canPromptForUpdate() && !this.keyboardVisible && !this.outgoingTurn,
          showBanner:this.showsHomeRecommendations()})
      }
      if (!this.currentId && this.desktopLock() && this.desktopState()) {
        HomeDesktopStatusBanner({status:this.desktopState()!,cloud:!!this.locationAccess,
          other:this.catalog.items.some(d => d.deviceId !== this.selectedDesktop && canCreate(d)),highlighted:this.statusHighlighted,
          retrying:this.statusRetryDevice !== undefined,choose:() => this.openLocation(),connect:() => this.openDevices(),retry:() => this.retryHomeDesktop()})
      }
      if (this.currentId || !this.cloudLocation && this.outgoingTurn?.session === '' && this.outgoingTurn?.device === this.selectedDesktop) {
        Stack({alignContent:Alignment.Top}) {
          Column() {
            if (this.showPartialStatus()) {
              Text(this.tr('正在同步会话…')).margin({top:this.currentId ? navigationHeight : 0}).id('session-partial-status').fontSize(14).fontColor($r('app.color.secondary'))
            }
            ForEach([this.currentId], (session: string) => {
              ConversationTimeline({ optimisticCreate:!session || this.awaitingCreatedSnapshot === session,
                navigationInset:this.currentId && !this.showPartialStatus() ? navigationHeight : 0,
                onScrollTouch:active => { this.replyScrolling = active; }, manifests:this.manifestRows,resolveFile:(file:Artifact) => this.resolveArtifact(file,session),readReference:(message:ConversationMessage) => this.expandReference(session,message),onOverlay:(open:boolean) => {
                if (open) this.overlaySession = session;
                else if (this.overlaySession === session) this.overlaySession = '';
              },modelChanges:this.detailChanges.notices,title:this.current()?.title || this.tr('对话分享'),earlier:!!this.beforeMessage,partial:this.readingMessages || this.messageReadFailed || !!this.partialHistory,
                readSerial:this.visibleRead(session),
                onDisplayed:(serial:number,messages:ConversationMessage[],loaded:LoadedBlock) => this.acknowledgeRead(session,serial,messages,loaded),
                readOffline:!this.pickerOnline && this.remoteIds.has(session),
                thumbnailsEnabled:this.remoteIds.has(session) ? this.artifactSessionReady(session) && this.pickerOnline : localPreview,
                readPlaceholder:this.detailPlaceholder(),recheck:()=>this.recheckDetail(session),
                controlNotice:this.detailControlState(),refreshingDevice:this.catalogBusy,
                refreshDevice:()=>{ if (this.currentId===session && !this.catalogBusy) this.refreshCatalog(); },
                desktopRun:this.remoteIds.has(session) ? {
                  id:this.current()?.runId,status:this.current()?.runStatus,
                  label:this.liveControl?.run === this.current()?.runId ? this.liveControl?.runLabel ?? this.current()?.statusLabel : this.current()?.statusLabel,
                  failure:this.liveControl?.run === this.current()?.runId ? this.liveControl?.runErrorMessage : undefined,
                  offline:this.findDesktop(this.current()?.deviceId || '')?.connectionStatus === 'offline',
                  interrupted:this.liveStale || this.messageReadFailed || ['error','stale'].includes(this.liveControl?.syncStatus || ''),
                  projectionPending:!!this.partialHistory,verifying:this.snapshotUnverified,
                  awaitingInput:this.sendingText || !!this.pendingText || this.awaitingCreatedSnapshot === session ||
                    this.outgoingTurn?.session === session && !!this.outgoingTurn.previousRun && this.outgoingTurn.previousRun === this.current()?.runId
                } : undefined,
                readError:this.snapshotError || (this.messageReadFailed ? '加载失败，点击重试' : ''),
                historyEnabled:!!this.liveControl && !this.snapshotUnverified && !this.partialHistory && !this.snapshotError,
                loadEarlier:() => this.loadEarlier(session),readBusy:this.readingMessages,retryRead:() => this.retrySnapshot(session),
                stopPhase:this.stopPhase(),allowStopRetry:this.pickerOnline && this.stopAllowed(),
                retryStop:() => { if (session === this.currentId && this.pickerOnline && this.stopPhase() === 'retry') this.stopRemote(); },
                stoppedRun:this.stoppedFooterRun(),finishedAt:this.current()?.runFinishedAt || '',
                creditsEnabled:desktopCreditsEnabled(this.deletionCaps,this.findDesktop(this.current()?.deviceId || '')),
                waitingRun:!this.liveStale && !this.messageReadFailed && !this.sendingText && !this.pendingText &&
                  ['starting','queued','running'].includes(this.current()?.runStatus || '') ? this.current()?.runId || '' : '',
                activeRun:['starting','queued','running','waiting_approval','waiting_local','reconciling','cancelling'].includes(this.current()?.runStatus || '') ? this.current()?.runId || '*' : '',
                loadInput:(message:string, block:ToolBlock) => this.loadInput(session,message,block),
                loader: (f: Artifact, progress: (n: number) => void) => this.loadArtifact(f,progress,session),
                tools: this.current()?.tools ?? [], sessionId: session, messages: this.desktopDisplayMessages() }).layoutWeight(1)
            }, (session: string) => session)
          }.width('100%').height('100%')
          if (this.currentId) {
            navigationBackdrop()
            this.homeNavigation()
          }
        }.width('100%').layoutWeight(1)
      } else {
      Scroll() {
        Column({ space: this.homeViewportHeight < 460 ? 20 : 28 }) {
          if (this.customHeader()) {
            HomeAgentHeader({agent:this.customHeader()!,viewportHeight:this.homeViewportHeight,fontScale:this.caseFontScale,warning:this.agentBlocked(),refreshing:this.checkingAgent,
              switchable:this.canSwitchAgent(),refresh:() => this.checkAgent(),pick:() => this.showAgentPicker()})
          } else {
            Text(this.tr('我能为你做什么？')).id('home-greeting').fontFamily('HomeHeading').fontSize(27).fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.ink')).lineHeight('34fp').letterSpacing(-0.3).textAlign(TextAlign.Center)
          }
          if (this.showsHomeRecommendations()) {
            Column({space:12}) {
              GridRow({ columns: { xs: largeCaseText(this.caseFontScale) ? 1 : 2, sm: largeCaseText(this.caseFontScale) ? 1 : 4 }, breakpoints: { value: ['680vp'], reference: BreakpointsReference.ComponentSize }, gutter: 12 }) {
                ForEach(capabilities, (item: HomeCapability, index: number) => {
                  GridCol() { this.card(item, index) }
                }, (item: HomeCapability) => item.title)
              }.width('100%')
              if (!workspaceTeamId(this.businessAccount?.owner) && showsHomeGift(this.gift,this.giftLoadFailed,this.giftLogin,this.homeGiftOwner(),this.homeGiftDismissals)) {
                HomeGiftBanner({
                  title:this.tr('每日积分礼'),action:this.tr(this.giftClaiming ? '领取中…' : '立即领取'),closeLabel:this.tr('关闭'),
                  large:largeCaseText(this.caseFontScale),loading:this.giftClaiming || (this.giftBusy && !this.gift),
                  available:!this.giftBusy && (this.giftLogin || this.giftLoadFailed || this.gift?.claimable === true),
                  claim:() => { this.receiveGift('home'); },
                  dismiss:() => { this.homeGiftDismissals.push(this.homeGiftOwner()); }
                })
              }
            }.width('100%').onAppear(() => this.refreshVisibleGift())
          }
        }.constraintSize({ maxWidth: 688 }).width('100%').padding({ top: this.customHeader() ? 0 : 20, bottom: this.customHeader() ? 0 : 20 })
      }.layoutWeight(1).width('100%').align(Alignment.Center).scrollBar(BarState.Off)
        .onAreaChange((_,area:Area) => { this.homeViewportHeight = Number(area.height); })
      }
      if (this.liveControl && this.remoteIds.has(this.currentId) && this.pageVisible) {
        ForEach([this.historyScope+'|'+this.currentId],(key:string) => {
          ConversationDecisions({session:this.currentId,networkAvailable:this.pickerOnline,contextVersion:this.liveSequence,conversation:() => this.current(),deviceId:this.liveControl!.device,device:this.findDesktop(this.liveControl!.device),
            canStopExpired:this.canStopTarget(this.liveControl!.run),
            stopping:this.liveControl!.status === 'cancelling' || this.stopRecords.has(this.stopKey(this.liveControl!)),
            stopExpired:(run:string) => { if (key === this.historyScope+'|'+this.currentId) this.stopRemote(run); },
            run:this.liveControl!.run,status:this.liveControl!.status,baseline:!this.snapshotUnverified && !this.liveStale && !this.messageReadFailed && !this.catalogBusy && !this.catalogError,
            maxPanelHeight:Math.max(96,Math.min(360,this.visibleHeight*0.4)),
            approvalHeight:Math.max(96,this.visibleHeight-(this.questionReplyFocused ? 0 : this.composerHeight)-112),
            onReplyFocus:(focused:boolean) => { this.questionReplyFocused = focused; }})
        },(key:string) => key)
      }
      if (this.inputSyncing && this.currentId && !this.desktopLock()) {
        Row({space:8}) {
          if (this.inputSyncPaused) {
            Text(this.tr('会话暂未同步，可尝试发送')).fontSize(13).fontColor($r('app.color.secondary')).layoutWeight(1)
            Text(this.tr('重新同步')).fontSize(13).fontColor($r('app.color.secondary'))
              .id('conversation.inputConflict.retry').onClick(() => this.retryInputSync(0))
          } else {
            ActivityIndicator()
            Text(this.tr(this.resendPending ? '正在同步，完成后发送…' : '会话正在同步，可继续发送'))
              .fontSize(13).fontColor($r('app.color.secondary')).id('conversation.inputConflict.syncing')
          }
        }.width('100%').padding({left:20,right:20,bottom:4})
      } else if (this.sendingText || this.pendingText) {
        Row({space:8}) {
          Text(this.tr(this.textStatus || (this.sendingText && !this.pendingText ? '正在准备输入' : '正在确认发送结果'))).fontSize(13)
          if (this.pendingText && !this.sendingText) { Button(this.tr('查询状态'),{type:ButtonType.Normal,stateEffect:false}).id('desktop-command-check').fontSize(14).fontWeight(500)
            .fontColor($r('app.color.history_active')).backgroundColor(Color.Transparent).constraintSize({minHeight:44}).onClick(() => { this.submitText(true); }) }
        }.width('100%').justifyContent(FlexAlign.Center)
          .padding({top:this.sendingText ? ConversationMessageSpacing.loadingTop : ConversationMessageSpacing.noticeVertical,
            bottom:this.sendingText ? ConversationMessageSpacing.loadingBottom : ConversationMessageSpacing.noticeVertical})
      }
      if (!this.currentId && this.cloudLocation) {
        if (this.homeRejection) { CloudRunNotice({notice:this.homeRejection}) }
        HomeComposer({voiceEnabled:!this.cloudCreating,allowUpdatePrompt:this.canPromptForUpdate(),cloudLocation:true,deviceLabel:this.tr('云端运行'),openDevices:() => this.openLocation(),cloudModelLabel:
          this.cloudOptions?.model?.displayName || this.tr(this.locationLoading ? '正在加载模型' : this.cloudOptions?.mode?.models?.length ? '选择模型' : '模型暂不可用'),cloudModelRef:this.cloudOptions?.model?.modelRef || '',cloudModelEnabled:!this.cloudCreating,
          onCloudModel:() => { this.createModelOpen = true; },generation:this.editorGeneration,visibleHeight:this.visibleHeight,
          draft:$cloudDraft,editing:$editing,attachments:$cloudAttachments,
          attachmentEnabled:!!this.locationAccess?.fileUpload && !!this.cloudOptions?.mode?.inputPolicy?.maxInputFiles && !this.cloudCreating,
          attachmentLimit:this.cloudOptions?.mode?.inputPolicy?.maxInputFiles || 0,
          checkAttachments:(items:HomeAttachment[]) => this.checkHomeCloudFiles(items),onAttachmentRemoved:() => this.discardHomeUploads(),
          allowSend:!!this.cloudOptions?.mode?.models?.length && cloudPermitted(this.locationAccess?.admission) &&
            (!this.cloudOptions?.mode?.availability || cloudPermitted(this.cloudOptions.mode.availability)) &&
            !this.locationLoading && !this.locationError && !this.cloudCreating,onSend:(dictated:boolean) => this.sendCloudHome(dictated)})
          .bindSheet($$this.createModelOpen,this.creationModelSheet(),{
            borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
            backgroundColor:$r('app.color.surface'),maskColor:$r('app.color.modal_scrim'),onWillAppear:() => this.createModelBars.sheet(this.host(),$r('app.color.surface')),onWillDisappear:() => this.createModelBars.hide(),width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:SheetSize.LARGE,dragBar:false,showClose:false})
      } else {
      if (this.offlineDetail()) {
        DesktopOfflineStatus({name:this.current()?.deviceName || this.findDesktop(this.current()?.deviceId || '')?.name || '',
          drafted:!!this.draft || !!this.attachments.length,unavailable:this.detailPlaceholder()?.kind==='offline',
          busy:this.statusRetryDevice!==undefined,retry:()=>this.retryDetailDevice(this.currentId)})
      } else if (this.detailInputNotice()) {
        Row({space:6}) {
          Image($r('app.media.notice_info_circle')).width(14).height(14).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.tr(this.detailInputNotice())).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')).layoutWeight(1)
        }.id('detail-input-notice').width('100%').padding({top:7,bottom:7}).accessibilityGroup(true)
          .onClick(() => this.refreshDetailInput())
      }
      HomeComposer({voiceEnabled:!this.sendingText && (this.currentId ? !this.desktopEditorLocked() : !this.desktopLock() && !this.agentBlocked()),allowUpdatePrompt:this.canPromptForUpdate(),targetConnectionStatus:this.findDesktop(this.selectedDesktop)?.connectionStatus || '',
        permissionLabel:this.permissionLabel(),permissionPreset:this.currentId ? this.liveControl?.permissionPreset || '' : this.initialPermission || this.desktopPermission(),
        changingPermission:!!this.currentId && this.permissionBusy === this.currentId,onPermission:() => {
          if (!this.currentId && this.permissionLabel() && !this.sendingText) {
            this.permissionTarget = {session:'',device:this.selectedDesktop,run:'',status:'',permissionPreset:this.initialPermission};
            this.permissionOpen = true;
          } else if (this.currentId && this.liveControl && this.permissionLabel()) {
            this.permissionTarget = this.liveControl;
            this.permissionOpen = true;
          }
        },
        agent:this.composerAgentInfo(),desktopDrafts:this.desktopDrafts,checkDetailAttachments:() => this.checkDetailAttachments(),
        submittedAttachmentIds:this.submittedAttachmentIds(),
        inputLocked:this.desktopEditorLocked(),placeholder:this.desktopPlaceholder(),
        onReadBlocked:(blocked:boolean) => { this.composerReadBlocked = blocked; },
        onLockedTap:() => this.explainDesktopLock(),remoteDetail:!!this.currentId && this.remoteIds.has(this.currentId),detailChip:!this.desktopEditorLocked() && this.detailPickerAvailable(),
        detailLabel:this.detailChipLabel(),detailCustom:this.detailIdentity(this.detailChoice)?.source === 'custom',modelOptions:this.currentId ? this.detailModels : this.desktopLock() ? [] : this.homeModels,modelChoice:this.currentId ? this.detailChoice : this.homeModel,
        inheritedRef:this.currentId ? this.sessionDefault()?.modelRef || '' : this.activeAgent()?.defaultInput?.modelRef || '',
        inheritedVersion:this.currentId ? this.sessionDefault()?.version || '' : this.activeAgent()?.defaultInput?.modelVersion || '',
        inheritedThinking:this.currentId ? this.liveControl?.modelThinking || '' : this.activeAgent()?.defaultInput?.thinkingLevel || '',
        cachedModelForSwitch:(value:ModelChoice) => this.cachedModelForSwitch(value),
        onModel:(v:ModelChoice) => { if (this.currentId) { this.chooseDetail(v); } else { this.storeHomeModel(v); } },openAgent:() => this.showAgentPicker(),generation:this.editorGeneration, deviceLabel:this.current()?.deviceName || this.selectedDesktopName() || '', openDevices:() => this.openLocation(), generating:this.remoteIds.has(this.currentId) ? this.showRemoteStop() : this.streaming(),stopEnabled:!this.remoteIds.has(this.currentId) || this.stopAllowed(), onStop: () => { this.stopReply(); }, allowSend:this.remoteIds.has(this.currentId) ? this.remoteTextEnabled() : !this.currentId && this.selectedDesktop && this.historyScope ? this.homeRemoteEnabled() : localPreview && !this.desktopLock() && !this.streaming() && !this.sessionReadOnly() && (!!this.currentId || !this.agentCatalog || this.agentCatalog.syncStatus !== 'ready' || !!this.activeAgent() && usableAgent(this.activeAgent()!)), onSend: (dictated:boolean) => { if (this.remoteIds.has(this.currentId) || !this.currentId && this.selectedDesktop && this.historyScope) { this.submitText(false,false,dictated); } else { this.sendLocal(); } }, visibleHeight: this.visibleHeight, draft: $draft, editing: $editing, attachments: $attachments, openLogin: () => { this.openLogin(); } })
        .visibility(this.hideDesktopComposer() ? Visibility.None : Visibility.Visible)
        .onAreaChange((_,area) => { if (Number(area.height)>0) this.composerHeight = Number(area.height); })
        .bindSheet($$this.agentSheet,this.agentPicker(),{
          borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
          backgroundColor:$r('app.color.surface'),maskColor:$r('app.color.modal_scrim'),onWillAppear:() => this.agentBars.sheet(this.host(),$r('app.color.surface')),onWillDisappear:() => this.agentBars.hide(),showClose:false,height:SheetSize.LARGE,dragBar:false,width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM})
      // ArkUI replaces an earlier bindSheet on the same node. Keep the agent picker independent.
      Blank().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.permissionOpen,this.permissionSheet(),{
          borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
          preferType:SheetType.BOTTOM,backgroundColor:$r('app.color.session_modal_surface'),
          maskColor:$r('app.color.home_model_sheet_scrim'),onWillAppear:() => this.permissionBars.sheet(this.host(),$r('app.color.session_modal_surface'),$r('app.color.home_model_sheet_scrim')),
          onWillDisappear:() => this.permissionBars.hide(),onDisappear:() => { this.permissionTarget = undefined; },
          showClose:false,height:SheetSize.FIT_CONTENT,dragBar:false,width:Math.min(this.overlayWindowWidth,640)})
      if (this.currentId && !this.keyboardVisible && !this.hideDesktopComposer()) {
        conversationDisclaimer(this.language,12)
      }
      }
    }.id('home-reading-column').padding({
      left: ConversationMessageSpacing.desktopSideInset, right: ConversationMessageSpacing.desktopSideInset,
      bottom: this.currentId && !this.keyboardVisible && !this.hideDesktopComposer() ? 0 : 12
    })
      .width('100%').constraintSize({maxWidth:conversationPageMaxWidth}).height('100%')
      .bindSheet($$this.locationOpen,this.locationSheet(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        backgroundColor:$r('app.color.profile_canvas'),maskColor:$r('app.color.profile_sheet_scrim'),onWillAppear:() => this.locationBars.sheet(this.host(),$r('app.color.profile_canvas'),$r('app.color.profile_sheet_scrim')),onWillDisappear:() => this.locationBars.hide(),width:caseSheetWidth(this.overlayWindowWidth),preferType:SheetType.BOTTOM,radius:{topLeft:36,topRight:36},height:this.locationCanHalfExpand() ? '50%' : SheetSize.LARGE,detents:this.locationCanHalfExpand() ? ['50%',SheetSize.LARGE] : [SheetSize.LARGE],dragBar:true,showClose:false})
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column() {
        SessionDrawer({ server:this.deletionCaps,
          onSchedules:() => {
            if (!scheduleConnection()) return;
            this.settle(false);
            router.pushUrl({url:'pages/DesktopSchedules'});
          },desktopWindow:(device:string,agent:string,limit:number) => this.drawerCatalogChanged(device,agent,limit),
          directories:this.agentDirectories,onDirectory:(device:string,catalog:AgentDirectory) => this.acceptAgentDirectory(device,catalog),agentHome:(device:string,id:string,fresh:boolean,current:()=>boolean) => this.openDrawerAgent(device,id,fresh,current),
          allHome:() => {
            const main = this.agentCatalog?.items.find(a => a.agentId===this.agentCatalog?.defaultAgentId);
            if (main) this.selectAgent(main);
            this.selectSession('');
          },homeDevice:this.selectedDesktop,devices:this.catalog.items,desktopBusy:this.syncingHistory,desktopFailed:this.historySyncFailed,desktopMore:this.catalogMore,desktopCount:this.catalogCount,loadMoreDesktop:() => this.loadMoreHistory(),retryDesktop:() => this.syncHistory(true),onCloudOpen:(task:CloudTaskParams) => this.openHomeCloud(task), unreadDone:this.unreadDone,unreadFailed:this.unreadFailed,giftAvailable:!workspaceTeamId(this.businessAccount?.owner) && (this.giftLogin || this.gift?.claimable === true),giftBusy:this.giftBusy,giftClaiming:this.giftClaiming,onGift:() => this.receiveGift(),devicesSelected:this.devicesOpen, deleteReason:(item:LocalConversation) => this.deletionReason(item),onDelete:(item:LocalConversation) => this.confirmDelete(item),selectedCloudId:this.devicesOpen || this.searchOpen ? '' : this.homeCloud[0]?.id || '',selectedId:this.devicesOpen || this.searchOpen || this.homeCloud.length ? '' : this.currentId, active:this.drawerOpen, onDevices:() => this.openDevices(),
          onSearch:() => { analytics.page('search','drawer'); this.searchEntry++; this.searchFromDevices = this.devicesOpen; this.devicesOpen = false; this.searchOrigin = this.currentId; this.settle(false); this.searchOpen = true; this.searchDetail = false; }, accountLabel: this.accountLabel,
          sessions: this.sessions, onSelect: (id: string) => { this.selectSession(id); },
          onNewTask: () => { this.selectSession('',true); },
          onAccount: () => {
            if (!this.accountLabel) { this.openLogin(); return; }
            this.settle(false);
            const showUsage = !workspaceTeamId(this.businessAccount?.owner);
            analytics.page(showUsage ? 'usage' : 'profile','drawer_account');
            router.pushUrl({url:'pages/Profile',params:{account:this.accountLabel,showUsage}});
          }, onSettings:() => {
            analytics.page('profile','drawer');
            this.settle(false);
            router.pushUrl({url:'pages/Profile',params:{account:this.accountLabel}});
          }, onLogin: () => { this.openLogin(); }
        })
      }.width(this.drawerWidth).height('100%')
      .translate({ x: (this.progress - 1) * this.drawerWidth * 0.22 })
      .enabled(this.drawerOpen).accessibilityLevel(this.drawerOpen ? 'auto' : 'no-hide-descendants')

      Stack({alignContent:Alignment.Start}) {
        this.revealShadow()
        Stack() {
          Column() {
            if (this.searchOpen || this.searchDetail) {
              ForEach([this.searchEntry],(entry:number) => {
                TaskSearch({hasDesktop:this.catalog.items.some(d => readable(d)) || !!this.historyScope || this.sessions.length > 0,sessions:this.sessions,readTasks:() => this.readSearchTasks(),back:() => this.leaveSearch(),
                  openTask:(row:LocalConversation) => this.openSearchTask(row)})
                  .visibility(this.searchOpen ? Visibility.Visible : Visibility.None)
              },(entry:number) => String(entry))
            }
            if (this.historyOpen || this.historyDetail) {
              SessionHistory({directory:this.agentDirectories.get(this.historyDevice),onDirectory:(device:string,catalog:AgentDirectory) => this.acceptAgentDirectory(device,catalog),capabilities:this.deletionCaps?.capabilities ?? [],unreadDone:this.unreadDone,unreadFailed:this.unreadFailed,syncing:this.syncingHistory,failed:this.historySyncFailed,more:this.catalogMore,serverCount:this.catalogCount,loadMore:() => this.loadMoreHistory(),reload:(retry:boolean) => this.syncHistory(retry),devices:this.catalog.items,device:$historyDevice,agent:$historyAgent,sessions:this.sessions,deleteReason:(item:LocalConversation) => this.deletionReason(item),onDelete:(item:LocalConversation) => this.confirmDelete(item),back:() => this.leaveSessionHistory(),open:(id: string) => {
                this.selectSession(id); this.historyDetail = true;
              }}).visibility(this.historyOpen ? Visibility.Visible : Visibility.None)
            }
            ForEach(this.homeCloud,(task:CloudTaskParams) => {
              CloudDetailContent({onScrollTouch:active => { this.replyScrolling = active; },task:task,hostVisible:this.pageVisible && !this.drawerOpen && !this.searchOpen && !this.searchDetail,
                onInitialInputConfirmed:(requestId:string) => this.confirmCloudInput(requestId),
                onMenu:() => this.toggleDrawer(true),onExit:() => this.closeHomeCloud(task),
                registerBack:(fn:()=>boolean) => { this.cloudBack = fn; }})
                .visibility(this.searchOpen || this.searchDetail ? Visibility.None : Visibility.Visible)
            },(task:CloudTaskParams) => this.cloudKey(task))
            if (this.devicesOpen) {
              DeviceSetup({managementId:$desktopMenuId,devices:this.catalog.items,used:this.catalog.used,maximum:this.catalog.maximum,presenceAvailable:this.catalog.presenceAvailable,
                selected:this.cloudLocation ? '' : this.selectedDesktop, loading:this.catalogBusy,loaded:this.catalogLoaded, error:this.accessError || this.catalogError || this.remoteConnectionError,
                retire:(d:Desktop) => this.confirmRetireDesktop(d),submitting:this.sendingText || this.cloudCreating,
                accessBusy:this.accessBusy,approvalPending:this.approvalPending,requestAccess:(d:Desktop) => this.requestDesktopAccess(d),
                use:(d: Desktop) => this.useDesktop(d),menu:() => this.toggleDrawer(true),check:() => {
                  this.accessError = '';
                  if (!desktopConnection() && !localPreview && accountService.syncConnections && this.accountLabel) {
                    accountService.syncConnections(true).catch(() => {});
                  } else this.refreshCatalog();
                }})
            } else if (!this.searchOpen && !this.historyOpen && (!this.homeCloud.length || this.searchDetail)) { this.home() }
          }.width('100%').height('100%')
            .enabled(!this.drawerOpen).accessibilityLevel(this.drawerOpen ? 'no-hide-descendants' : 'auto')
            .parallelGesture(TapGesture().onAction(event => {
              if (tapOutsideEditors(this.getUIContext(),event,['home-editor','home-full-editor','task-search-input','cloud-question-answer','desktop-question-answer'])) this.getUIContext().getFocusController().clearFocus();
            }))
          if (this.progress > 0 || this.drawerOpen) {
            Button({ type: ButtonType.Normal, stateEffect: false }) {}
              .width('100%').height('100%').backgroundColor($r('app.color.drawer_scrim'))
              .expandSafeArea([SafeAreaType.SYSTEM,SafeAreaType.CUTOUT],[SafeAreaEdge.TOP,SafeAreaEdge.BOTTOM])
              .border({width:0.5,color:$r('app.color.border'),radius:this.revealRadius()})
              .opacity(this.progress).accessibilityText('关闭菜单').onClick(() => this.toggleDrawer(false))
          }
        }.width('100%').height('100%').backgroundColor(this.pageCanvas())
          .borderRadius(this.revealRadius()).clip(true)
          .expandSafeArea([SafeAreaType.SYSTEM,SafeAreaType.CUTOUT],[SafeAreaEdge.TOP,SafeAreaEdge.BOTTOM])
      }.width('100%').height('100%')
        .translate({ x: this.progress * this.drawerWidth })
      if (this.deleting) {
        Stack() {
          Column({space:16}) {
            ActivityIndicator()
            Text(this.tr('任务正在删除')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
          }.id('session-delete-progress').padding(24).backgroundColor($r('app.color.session_modal_surface'))
            .borderRadius(16).border({width:1,color:$r('app.color.session_modal_border'),radius:16})
        }.width('100%').height('100%').backgroundColor($r('app.color.modal_scrim')).hitTestBehavior(HitTestMode.Block)
          .onAppear(() => this.deletingBars.dialog(this.host())).onDisAppear(() => this.deletingBars.hide())
      }
      if (this.awardCredits || this.awardFailed) {
        Stack() {
          if (this.awardFailed) {
            Row({space:8}) {
              Image($r('app.media.profile_about_circle')).width(16).height(16).colorFilter(iconTint($r('app.color.secondary')))
              Text(this.tr('领取失败，请重试')).fontSize(16).fontWeight(600).fontColor($r('app.color.ink')).flexShrink(1)
            }.constraintSize({maxWidth:280}).padding({left:16,right:16,top:12,bottom:12})
              .backgroundColor($r('app.color.surface')).border({width:0.75,radius:16,color:$r('app.color.border')})
              .shadow({radius:12,color:'#22000000'}).accessibilityGroup(true)
          } else {
            Column({space:8}) {
              if (!this.pickerLargeText()) {
                Stack() {
                  Image($r('app.media.daily_check_in_gift')).width(32).height(32)
                  Image($r('app.media.gift_sparkle_1')).width(11).height(11).offset({x:24,y:-19})
                  Image($r('app.media.gift_sparkle_2')).width(8.5).height(8.5).offset({x:-24,y:15})
                }.width(52).height(52).backgroundColor('#22EF985D').border({width:0.75,radius:26,color:$r('app.color.gift_circle_border')})
              }
              Text(this.tr('+%@积分').replace('%@',this.awardCredits)).textAlign(TextAlign.Center)
                .fontSize(24).fontWeight(FontWeight.Bold).fontColor($r('app.color.gift_reward'))
              Text(this.tr('奖励到账啦')).fontSize(16).fontWeight(600).fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
              if (this.awardDays) {
                Text(this.tr('有效期%@天').replace('%@',String(this.awardDays))).fontSize(13).fontColor($r('app.color.secondary'))
              }
            }.constraintSize({minWidth:210,maxWidth:this.pickerLargeText() ? 286 : 256}).padding({left:24,right:24,top:20,bottom:20})
              .backgroundColor($r('app.color.surface')).border({width:0.75,radius:24,color:$r('app.color.border')})
              .shadow({radius:12,color:'#22000000'}).accessibilityGroup(true)
          }
        }.width('100%').height('100%').hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').clip(true).backgroundColor($r('app.color.drawer_canvas'))
    .enabled(this.storesReady)
    .expandSafeArea([SafeAreaType.SYSTEM,SafeAreaType.CUTOUT],[SafeAreaEdge.TOP,SafeAreaEdge.BOTTOM])
    .onAreaChange((_old: Area, area: Area) => {
      this.visibleHeight = parseFloat(String(area.height));
      this.drawerWidth = Math.min(340, Number(area.width) * 0.78);
    })
    .onGestureJudgeBegin((info:GestureInfo,event:BaseGestureEvent) => this.judgeDrawerPan(info,event))
    // ArkWeb claims pans even on plain reply text. Let scrollable regions opt out at touch down.
    .parallelGesture(PanGesture({ direction: PanDirection.Horizontal, distance: 10 }).tag('chat-drawer')
      .onActionStart((event:GestureEvent) => this.beginDrawerPan(event))
      .onActionUpdate((event: GestureEvent) => {
        if (this.dragging) {
          this.progress = Math.max(0, Math.min(1, (this.drawerOpen ? 1 : 0) + event.offsetX / this.drawerWidth));
        }
      })
      .onActionEnd((event: GestureEvent) => {
        if (this.dragging) {
          this.toggleDrawer(shouldOpenDrawer(this.drawerWidth, this.drawerOpen, event.offsetX, event.velocityX));
        }
      })
      .onActionCancel(() => { if (this.dragging) { this.settle(this.drawerOpen); } }))
    // The inset sheet paints its own bottom. Its exposed sides need the same
    // underlying canvas as the rest of the native mask.
    .bindSheet($$this.showCases, this.caseSheet(), {
      borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
      maskColor:$r('app.color.profile_sheet_scrim'),onWillAppear:() => this.casesBars.sheet(this.host(),$r('app.color.home_canvas'),$r('app.color.profile_sheet_scrim')),
      width:caseSheetWidth(this.overlayWindowWidth),preferType:SheetType.BOTTOM,radius:{topLeft:36,topRight:36},
      height:caseLargeOnly(this.overlayLandscape,this.caseFontScale) ? SheetSize.LARGE : '70%',
      detents:caseLargeOnly(this.overlayLandscape,this.caseFontScale) ? [SheetSize.LARGE] : ['70%',SheetSize.LARGE],
      backgroundColor:$r('app.color.profile_canvas'),showClose:false,onWillDisappear:() => this.casesBars.hide(),
      onDisappear:() => { if (this.focusAfterCase) { this.focusAfterCase = false; focusControl.requestFocus('home-editor'); } } })
  }
}
