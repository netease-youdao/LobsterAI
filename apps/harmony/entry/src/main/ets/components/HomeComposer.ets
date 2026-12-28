import { ActivityIndicator } from './ActivityIndicator';
import { glassPanel, glassMenu } from './GlassSurface';
import { analytics, AnalyticsOperation } from '../model/AppAnalytics';
import { AttachmentMenuLayout, MenuViewport, attachmentMenuLayout } from '../model/AttachmentMenuLayout';
import { ComposerAgent } from '../model/DrawerAgents';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { SystemBarLayer } from '../model/AppTheme';
import { FrameCallback, window } from '@kit.ArkUI';
import { text } from '@kit.ArkGraphics2D';
import { iconTint } from './IconTint';
import { playTapFeedback } from './CopyFeedback';
import { BusinessError, systemDateTime } from '@kit.BasicServicesKit';
import { AgentAvatar } from './AgentAvatar';
import { AppUpdatePrompt } from './AppUpdatePrompt';
import { ModelBrandIcon } from './ModelBrandIcon';
import { interfaceText } from '../model/InterfaceText';
import { DesktopModelList } from './DesktopModelList';
import { ModelThinkingSheet, modelThinkingHeight } from './ModelThinkingSheet';
import { NoticeDialog } from './NoticeDialog';
import { CompactConfirmationDialog } from './CompactConfirmationDialog';
import { preferences } from '@kit.ArkData';
import { SheetIconButton, sheetHandle } from './SheetIconButton';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { SettingsModel } from '../model/AgentSettings';
import { ModelChoice } from '../model/RemoteContinue';
import { composerCanSubmit, editorHeightLimit, insertEditorNewline, minimumEditorHeight } from '../model/ComposerPolicy';
import { picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { DRAFT_TOO_LARGE, RemoteDraftFiles } from '../model/RemoteDraftFiles';
import { CameraDraft, takeCameraPhoto } from '../model/CameraDraft';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { hasMicrophoneAccess, requestMicrophoneAccess, VoiceCapture, voiceNetworkAvailable } from '../model/VoiceCapture';
import { mergeTranscript, noSpeech, voiceServiceError } from '../model/VoiceInput';
import { InputConnection } from '../model/RemoteInputFile';
import { common } from '@kit.AbilityKit';

import { AttachmentImport, fitSelection, readSelection } from '../model/HomeAttachmentPolicy';
import { HomeAttachment, readHomeAttachment, attachmentIcon } from '../model/HomeAttachment';

const microphoneDenied = '未获得麦克风权限，请在系统设置中允许 LobsterAI 使用麦克风。';
const skipSwitchKey = 'lobsterai.skip-model-switch-confirm';

interface EditorTouchLayout { epoch:number; height:number; showResize:boolean }

class AfterDraftLayout extends FrameCallback {
  private restoreCaret: () => void;
  constructor(restoreCaret: () => void) { super(); this.restoreCaret = restoreCaret; }
  onIdle(): void { this.restoreCaret(); }
}

@Builder
export function conversationDisclaimer(language:string, top:number) {
  Text(interfaceText('内容由 AI 生成，仅供参考',language)).width('100%').textAlign(TextAlign.Center).maxLines(1)
    .fontSize(11).lineHeight('14fp').fontColor($r('app.color.secondary')).padding({top:top})
}

@Component
export struct HomeComposer {
  @Prop allowUpdatePrompt:boolean = false;
  @StorageProp('availableAppVersion') availableVersion:string = '';
  @StorageProp('dismissedAppVersion') dismissedVersion:string = '';
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(source:string):string { return interfaceText(source,this.language); }

  @Prop @Watch('changeEditor') generation: number = 0;
  private changeEditor(): void {
    this.editorEpoch++;
    this.touchLayout = undefined;
    this.dictated = false;
    if (this.fullscreen) this.blurEditor();
    this.editing = false;
    this.parametersOpen = false; this.modelSheet = false;
    this.voiceDialog?.close();
    this.attachmentNotice?.close();
    this.cancelVoice();
    this.cancelPicker();
    this.voicePreview = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.closeAttachmentMenu();
    this.expandedGeneration = -1;
    this.fullscreen = false;
  }
  @State editorEpoch: number = 0;
  @State private touchLayout?:EditorTouchLayout = undefined;
  @Link @Watch('draftChanged') draft: string;
  @Prop placeholder: string = '分配一个任务或提问任何问题';
  @Prop @Watch('inputAvailabilityChanged') inputLocked: boolean = false;
  onLockedTap: () => void = () => {};
  @Prop permissionLabel:string = '';
  @Prop permissionPreset:string = '';
  @Prop changingPermission:boolean = false;
  onPermission:() => void = () => {};
  @Prop @Watch('inputAvailabilityChanged') voiceEnabled: boolean = true;
  @State voicePreview: boolean = false;

  private dictated:boolean = false;
  private draftChanged(): void {
    this.dictated = false;
    if (!this.draft.length) this.voicePreview = false;
    if ((this.voice || this.permissionPending) && this.draft !== this.baseDraft) this.cancelVoice();
  }

  private editDraft(value:string):void {
    const wasDictated = this.dictated;
    this.draft = value;
    this.dictated = wasDictated && value.length>0;
  }

  private inputAvailabilityChanged(): void {
    if (!this.voiceEnabled || this.inputLocked || this.generating) this.cancelVoice();
    if (this.inputLocked) {
      this.cancelPicker();
      this.closeAttachmentMenu();
      this.expandedGeneration = -1;
      this.blurEditor();
      this.fullscreen = false;
    }
  }
  @Link editing: boolean;
  @Link attachments: HomeAttachment[];
  @Prop submittedAttachmentIds: string[] = [];

  desktopDrafts?:RemoteDraftFiles;
  @Prop visibleHeight: number = 720;
  @Prop agent:ComposerAgent = {label:'',icon:'',main:true};
  @Prop targetConnectionStatus:string = '';
  @Prop @Watch('reconcileModelSheet') modelOptions:SettingsModel[] = [];
  @Prop modelChoice:ModelChoice = {ref:'',version:'',thinking:''};
  @Prop inheritedRef:string = '';
  @Prop inheritedVersion:string = '';
  onModel:(value:ModelChoice)=>void = () => {};
  cachedModelForSwitch:(value:ModelChoice)=>string = () => '';
  private switchDialog?:CustomDialogController;
  @Prop inheritedThinking:string = '';
  @State @Watch('modelSheetChanged') modelSheet:boolean = false;
  @State @Watch('syncComposerBars') parametersOpen:boolean = false;
  @State parameterModel?:SettingsModel = undefined;
  private model(value:ModelChoice):SettingsModel | undefined {
    return this.modelOptions.find(m => m.modelRef === (value.ref || this.inheritedRef) &&
      m.version === (value.ref ? value.version : this.inheritedVersion) && m.available);
  }
  private currentLevel(m:SettingsModel):string {
    const selected = this.model(this.modelChoice);
    const saved = this.modelChoice.ref ? this.modelChoice.thinking : this.inheritedThinking;
    return selected?.modelRef === m.modelRef && selected.version === m.version && m.thinking?.options.includes(saved) ? saved : '';
  }
  private modelSheetChanged():void {
    if (!this.modelSheet) {
      this.switchDialog?.close();
      this.switchDialog = undefined;
      this.parametersOpen = false;
      this.parameterModel = undefined;
    }
    this.syncComposerBars();
  }
  private reconcileModelSheet():void {
    if (!this.modelSheet) return;
    if (this.remoteDetail ? !this.detailChip : !this.modelOptions.length) {
      this.modelSheet = false;
      return;
    }
    if (!this.parametersOpen) return;
    const previous = this.parameterModel;
    const next = this.modelOptions.find(row => row.available && row.modelRef === previous?.modelRef && row.version === previous.version);
    if (!next || !next.thinking?.options.length) this.parametersOpen = false;
    this.parameterModel = next;
  }
  private skipModelSwitchConfirmation():boolean {
    try {
      const store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_models'});
      return store.getSync(skipSwitchKey,false) === true;
    } catch { return false; }
  }
  private commitModel(m:SettingsModel,level:string,confirmedSkip?:boolean):void {
    const current = this.modelOptions.find(row => row.available && row.modelRef === m.modelRef &&
      row.version === m.version && row.source === m.source);
    if (!this.modelSheet || !current || (level && !current.thinking?.options.includes(level))) return;
    const value:ModelChoice = {ref:m.modelRef,version:m.version,thinking:level};
    if (this.remoteDetail && confirmedSkip === undefined) {
      const cached = this.cachedModelForSwitch(value);
      if (cached && !this.skipModelSwitchConfirmation()) {
        this.confirmModelSwitch(cached,current,level);
        return;
      }
    }
    if (confirmedSkip) {
      try {
        const store = preferences.getPreferencesSync(this.getUIContext().getHostContext()!,{name:'home_models'});
        store.putSync(skipSwitchKey,true);
        store.flush().catch(() => {});
      } catch { /* The selection can still be applied if preferences are unavailable. */ }
    }
    analytics.record('model_selected',{page:this.remoteDetail ? 'conversation' : 'new_task',
      model_source:['subscription','custom'].includes(m.source) ? m.source : 'unknown',selection_mode:'selected'});
    this.onModel(value);
    this.parametersOpen = false; this.modelSheet = false;
  }
  private confirmModelSwitch(cached:string,model:SettingsModel,level:string):void {
    if (this.switchDialog) return;
    this.parametersOpen = false;
    const generation = this.generation;
    const dialogBars = new SystemBarLayer();
    const message = this.tr('此会话已为 %1$s 缓存。切换到 %2$s 后，LobsterAI 会在您发送下一条消息时重新读取整个会话，这会消耗更多用量。')
      .replace(/%[12]\$s/g,(key:string) => key === '%1$s' ? cached : model.displayName || this.tr('未命名模型'));
    this.switchDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      onDidDisappear:() => { this.switchDialog = undefined; },
      builder:CompactConfirmationDialog({bars:dialogBars,title:this.tr('切换模型？'),message:message,
        checkboxLabel:this.tr('不再询问'),cancelLabel:this.tr('取消'),confirmLabel:this.tr('切换模型'),
        cancelId:'model-switch-cancel',confirmId:'model-switch-confirm',
        cancelAction:() => { this.modelSheet = false; },
        confirmAction:(checked:boolean) => {
          if (this.generation === generation && this.remoteDetail) this.commitModel(model,level,checked);
        }}),
      cancel:() => { this.modelSheet = false; },
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:false,width:'100%',
      maskColor:$r('app.color.modal_scrim')
    });
    this.switchDialog.open();
  }
  @Builder
  parameters() {
    if (this.parameterModel) {
      ForEach([this.parameterModel], (model:SettingsModel) => {
        ModelThinkingSheet({model:model,initial:this.currentLevel(model),
          close:() => { this.parametersOpen = false; },commit:(level:string) => {
            if (this.parametersOpen && this.parameterModel?.modelRef === model.modelRef && this.parameterModel.version === model.version) {
              this.commitModel(model,level);
            }
          }})
      }, (model:SettingsModel) => JSON.stringify([model.modelRef,model.version,model.thinking?.options]))
    }
  }
  @Builder
  modelPicker() {
    Column() {
      sheetHandle(14)
      Stack() {
        Text(this.tr('模型')).fontSize(17).fontWeight(600).textAlign(TextAlign.Center)
        Row() { SheetIconButton({label:this.tr('关闭'),controlId:'model-close',action:() => { this.modelSheet = false; }}) }
          .width('100%').padding({left:8,right:8})
      }.width('100%').height(48).id('home-model-heading')
        .parallelGesture(TapGesture().onAction(event => {
          if (tapOutsideEditors(this.getUIContext(),event,['model-close'])) this.getUIContext().getFocusController().clearFocus();
        }))
      DesktopModelList({models:this.modelOptions,initialSource:this.model(this.modelChoice)?.source || 'subscription',
        activeKey:JSON.stringify([this.model(this.modelChoice)?.modelRef,this.model(this.modelChoice)?.version]),
        aliasLabel:!this.remoteDetail && !!this.modelChoice.ref && !!this.model({ref:'',version:'',thinking:''}) ? '跟随 Agent 默认配置' : '',
        missingAlias:!this.remoteDetail && !this.model({ref:'',version:'',thinking:''}),
        inherit:() => {
          if (this.model({ref:'',version:'',thinking:''})) {
            analytics.record('model_selected',{page:'new_task',model_source:'unknown',selection_mode:'inherit'});
            this.onModel({ref:'',version:'',thinking:''}); this.modelSheet = false;
          }
        },
        select:(m:SettingsModel) => {
          const initial = this.currentLevel(m) || m.thinking?.default || '';
          this.commitModel(m,m.thinking?.options.includes(initial) ? initial : m.thinking?.options[0] || '');
        },configure:(m:SettingsModel) => { this.parameterModel = m; this.parametersOpen = true; },
        close:() => { this.modelSheet = false; }}).layoutWeight(1)
    }.width('100%').height('100%').backgroundColor($r('app.color.session_modal_surface'))
      .bindSheet($$this.parametersOpen,this.parameters(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        maskColor:$r('app.color.home_model_sheet_scrim'),backgroundColor:$r('app.color.session_modal_surface'),showClose:false,width:Math.min(this.overlayWindowWidth,640),
        preferType:SheetType.BOTTOM,height:modelThinkingHeight(this.parameterModel,false),dragBar:false})
  }
  openAgent:() => void = () => {};
  @Prop cloudLocation:boolean = false;
  @Prop cloudDetail:boolean = false;
  @Prop remoteDetail:boolean = false;
  @Prop @Watch('reconcileModelSheet') detailChip:boolean = false;
  @Prop detailLabel:string = '';
  @Prop detailCustom:boolean = false;
  onAttachmentRemoved?:()=>void;
  checkAttachments?:(items:HomeAttachment[])=>Promise<void>;
  checkDetailAttachments?:()=>string;
  @Prop @Watch('attachmentsAvailabilityChanged') attachmentLimit:number = 0;
  @Prop @Watch('attachmentsAvailabilityChanged') attachmentEnabled:boolean = true;
  private attachmentsAvailabilityChanged(): void {
    if (!this.attachmentEnabled) {
      this.cancelPicker();
      this.closeAttachmentMenu();
    } else if ((this.cloudLocation || this.cloudDetail) && this.attachments.length >= this.attachmentLimit) {
      this.closeAttachmentMenu();
    }
  }
  @Prop cloudModelRef:string = '';
  @Prop cloudModelLabel:string = '';
  @Prop cloudModelEnabled:boolean = false;
  onCloudModel:() => void = () => {};
  @Prop deviceLabel: string = '';
  @Prop allowSend: boolean = false;
  @Prop stopEnabled:boolean = true;
  @Prop @Watch('inputAvailabilityChanged') generating: boolean = false;
  onStop: () => void = () => {};
  onSend: (dictated:boolean) => void = () => {};
  private canSend(): boolean {
    return !this.inputLocked && !this.permissionPending && !this.voicePhase && composerCanSubmit(this.allowSend, this.generating, this.picking,
      this.draft, this.draftAttachments().length);
  }
  openDevices: () => void = () => {};
  openLogin?: () => void;
  @State @Watch('syncComposerBars') fullscreen: boolean = false;
  @State editorWidth: number = 320;
  @State @Watch('syncReadBarrier') picking: boolean = false;
  private importDialog?: CustomDialogController;
  private importJob?:AttachmentImport;
  private importSequence: number = 0;
  private editorController: TextAreaController = new TextAreaController();
  private fullController: TextAreaController = new TextAreaController();
  private expandedGeneration: number = -1;
  private openingStart: number = 0;
  private openingEnd: number = 0;
  @State expandedTop: number = 48;
  private selectionStart: number = 0;
  private selectionEnd: number = 0;
  onReadBlocked?:(blocked:boolean)=>void;
  private syncReadBarrier():void {
    this.onReadBlocked?.(this.mounted && (this.attachmentMenuOpen || this.attachmentNoticeOpen || this.permissionPending || !!this.voicePhase ||
      this.picking || this.modelSheet || this.parametersOpen || this.fullscreen));
  }
  @State @Watch('syncReadBarrier') attachmentMenuOpen: boolean = false;
  private attachmentDialog?:CustomDialogController;
  private openAttachmentMenu():void {
    if (!this.mounted || this.attachmentDialog || this.picking || this.inputLocked || !this.attachmentEnabled) return;
    if ((this.cloudLocation || this.cloudDetail) && this.attachments.length >= this.attachmentLimit) {
      this.toast('附件数量或大小超过限制');
      return;
    }
    this.blurEditor();
    if (this.remoteDetail && this.detailAttachmentBlocked()) return;
    playTapFeedback();
    const dialog:CustomDialogController = new CustomDialogController({
      builder:AttachmentMenu({
        dismiss:() => { if (this.attachmentDialog === dialog) this.closeAttachmentMenu(); },
        choose:(kind:string) => {
          if (this.attachmentDialog !== dialog || !this.mounted) return;
          this.closeAttachmentMenu();
          this.selectMedia(kind);
        }
      }),
      // Use the window, not the moving editor, while the keyboard is closing.
      customStyle:true,alignment:DialogAlignment.Center,keyboardAvoidMode:KeyboardAvoidMode.NONE,
      maskColor:Color.Transparent,autoCancel:true,openAnimation:{duration:0},closeAnimation:{duration:0},
      onWillDisappear:() => {
        if (this.attachmentDialog !== dialog) return;
        this.attachmentDialog = undefined;
        this.attachmentMenuOpen = false;
      }
    });
    this.attachmentDialog = dialog;
    this.attachmentMenuOpen = true;
    dialog.open();
  }

  private maximumHeight(): number {
    return Math.max(this.minimumHeight(), editorHeightLimit(this.visibleHeight, this.draftAttachments().length > 0));
  }

  private minimumHeight(): number {
    const ui = this.getUIContext();
    return minimumEditorHeight(ui.px2vp(ui.fp2px(23)), !this.cloudDetail && !this.remoteDetail);
  }

  private draftHeight(): number {
    if (!this.draft || (!this.editing && !this.voicePreview)) { return this.minimumHeight(); }
    const size = this.getUIContext().getMeasureUtils().measureTextSize({
      textContent: this.draft, fontSize: '16fp', lineHeight: '23fp',
      constraintWidth: Math.max(1, this.editorWidth - 32) + 'vp'
    });
    const padding = this.cloudDetail || this.remoteDetail ? 24 : 21;
    return Math.max(this.minimumHeight(), this.getUIContext().px2vp(parseFloat(String(size.height))) + padding);
  }

  private sendDraft(): void {
    if (!this.canSend()) { return; }
    playTapFeedback('primary');
    this.editorEpoch++;
    this.expandedGeneration = -1;
    this.blurEditor();
    this.fullscreen = false;
    this.onSend(this.dictated);
  }

  private blurEditor(): void {
    this.touchLayout = undefined;
    (this.fullscreen ? this.fullController : this.editorController).stopEditing();
    this.getUIContext().getFocusController().clearFocus();
    this.editing = false;
  }

  private voice?:VoiceCapture;
  private baseDraft:string = '';
  private voiceConn?:InputConnection;
  private recordingTimer:number = -1;
  private recognitionTimer: number = -1;
  private restoreVoiceFocus:boolean = false;
  private voiceEpoch:number = 0;
  @State @Watch('syncReadBarrier') private permissionPending:boolean = false;
  @State @Watch('syncReadBarrier') voicePhase:string = '';
  private levels:number[] = [];
  private wave:CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  @State seconds:number = 0;
  private voiceDialog?: CustomDialogController;
  private attachmentNotice?: CustomDialogController;
  @State @Watch('syncReadBarrier') attachmentNoticeOpen:boolean = false;
  private dismissVoice = ():void => {
    this.closeAttachmentMenu();
    this.voiceDialog?.close();
    this.voiceDialog = undefined;
    this.cancelVoice();
  };
  private closeAttachmentMenu():void {
    const dialog = this.attachmentDialog;
    this.attachmentDialog = undefined;
    this.attachmentMenuOpen = false;
    dialog?.close();
  }
  private onAppBackground = ():void => { this.touchLayout = undefined; this.dismissVoice(); };
  private appContext():common.ApplicationContext {
    return (this.getUIContext().getHostContext() as common.UIAbilityContext).getApplicationContext();
  }
  private modelBars:SystemBarLayer = new SystemBarLayer();
  private parameterBars:SystemBarLayer = new SystemBarLayer();
  private editorBars:SystemBarLayer = new SystemBarLayer();
  private mounted: boolean = false;
  private syncComposerBars():void {
    if (!this.mounted) return;
    this.syncReadBarrier();
    const host = this.getUIContext().getHostContext() as common.UIAbilityContext;
    if (!host) return;
    if (this.modelSheet) this.modelBars.sheet(host,$r('app.color.session_modal_surface'),$r('app.color.home_model_sheet_scrim')); else this.modelBars.hide();
    if (this.modelSheet && this.parametersOpen) this.parameterBars.sheet(host,$r('app.color.session_modal_surface'),$r('app.color.home_model_sheet_scrim')); else this.parameterBars.hide();
    // The expanded Android editor draws its panel inside both system bar insets.
    if (this.fullscreen) this.editorBars.dialog(host); else this.editorBars.hide();
  }
  aboutToAppear():void {
    this.mounted = true;
    this.syncComposerBars();
    this.appContext().eventHub.on('lobsterBackground',this.onAppBackground);
    this.appContext().eventHub.on('lobsterIndexHidden',this.dismissVoice);
    this.appContext().eventHub.on('lobsterVoiceDismiss',this.dismissVoice);
  }
  aboutToDisappear():void {
    this.mounted = false;
    this.switchDialog?.close();
    this.onReadBlocked?.(false);
    this.closeAttachmentMenu();
    this.editorBars.hide(); this.parameterBars.hide(); this.modelBars.hide();
    this.cancelPicker();
    this.voiceDialog?.close();
    this.attachmentNotice?.close();
    this.expandedGeneration = -1;
    this.appContext().eventHub.off('lobsterBackground',this.onAppBackground);
    this.appContext().eventHub.off('lobsterIndexHidden',this.dismissVoice);
    this.appContext().eventHub.off('lobsterVoiceDismiss',this.dismissVoice);
    this.cancelVoice();
  }
  private recording?:AnalyticsOperation;
  private recordingStarted:number = 0;
  private cancelVoice():void {
    this.recording?.finish('cancelled');
    this.recording = undefined;
    this.voiceEpoch++;
    clearInterval(this.recordingTimer);
    this.recordingTimer = -1;
    clearTimeout(this.recognitionTimer);
    this.recognitionTimer = -1;
    this.permissionPending = false;
    this.voiceConn = undefined;
    const capture = this.voice;
    this.voice = undefined;
    this.restoreVoiceFocus = false;
    // TaskComposerField keeps a non-empty draft readable when transcription ends,
    // including a failed/cancelled result. Do not reopen the keyboard in that case.
    if (this.voicePhase === 'recognizing' && this.draft && this.baseDraft === this.draft) this.voicePreview = true;
    this.baseDraft = '';
    this.voicePhase = '';
    capture?.cancel();
  }
  private cancelDictation():void {
    if (!this.voicePhase) return;
    if (this.voicePhase === 'recording') this.recording?.record('release','cancel');
    playTapFeedback();
    this.cancelVoice();
  }
  private voiceAllowed():boolean {
    return this.mounted && !this.fullscreen && !this.generating && this.voiceEnabled && !this.inputLocked && !this.picking;
  }
  private currentVoiceConnection(source:InputConnection):InputConnection | undefined {
    const current = businessFormsConnection();
    return current && sameBusinessLogin(source,current) ? current : undefined;
  }
  private async toggleVoice():Promise<void> {
    if (this.permissionPending || this.voicePhase || !this.voiceAllowed()) return;
    const preparation = analytics.begin('voice_input',{operation:'request_dictation'});
    const conn = businessFormsConnection();
    if (!conn) {
      preparation.finish('blocked','login_required');
      if (this.openLogin) this.openLogin();
      else this.voiceFailure('请先登录，再使用语音输入。');
      return;
    }
    this.baseDraft = this.draft;
    this.permissionPending = true;
    this.restoreVoiceFocus = this.editing;
    const epoch = this.voiceEpoch;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const granted = await requestMicrophoneAccess(ctx);
      const current = this.currentVoiceConnection(conn);
      if (epoch !== this.voiceEpoch || !current || !this.voiceAllowed() || this.draft !== this.baseDraft) {
        preparation.finish('cancelled'); return;
      }
      if (!granted) {
        preparation.finish('failed','permission_denied');
        this.voiceFailure(microphoneDenied);
        return;
      }
      if (!voiceNetworkAvailable(current)) {
        preparation.finish('blocked','network_offline');
        this.voiceFailure(voiceServiceError); return;
      }
      preparation.finish('started');
      await this.startVoice(current, ctx);
    } catch (_) {
      preparation.finish('failed','permission_denied');
      if (epoch === this.voiceEpoch) this.voiceFailure(microphoneDenied);
    } finally {
      if (epoch === this.voiceEpoch) this.permissionPending = false;
    }
  }
  private toast(message:string):void { this.getUIContext().getPromptAction().showToast({message:this.tr(message)}); }
  private voiceFailure(message: string): void {
    if (message === noSpeech) {
      this.toast(message);
      return;
    }
    let body = this.tr(message);
    if (message === microphoneDenied) {
      body += '\n\n' + this.tr('用于语音输入，将你口述的内容通过在线语音识别转换为文字，供 AI 助手理解和处理。');
    }
    this.voiceDialog?.close();
    const dialogBars = new SystemBarLayer();
    this.voiceDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder: NoticeDialog({bars:dialogBars,controlId:'voice-error', title:this.tr('语音输入不可用'), message:body, confirmLabel:this.tr('知道了')}),
      alignment:DialogAlignment.Center, customStyle:true, autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.voiceDialog.open();
  }

  private async startVoice(conn:InputConnection, ctx:common.UIAbilityContext):Promise<void> {
    const capture = new VoiceCapture();
    this.recording = analytics.begin('voice_input',{operation:'record'});
    this.baseDraft = this.draft; this.voiceConn = conn; this.voice = capture;
    this.levels = []; this.seconds = 0;
    let atLimit = false;
    try {
      await capture.start(() => {
        atLimit = true;
        if (capture === this.voice && this.voicePhase === 'recording') this.endVoice('time_limit');
      },() => {
        if (capture === this.voice) { this.recording?.failure(); this.cancelVoice(); this.voiceFailure('录音已被系统中断，请重新录制。'); }
      },(level:number) => {
        if (capture !== this.voice) { return; }
        const previous = this.levels[this.levels.length-1] || 0;
        if (this.levels.length >= 72) this.levels.shift();
        this.levels.push(previous + (level-previous)*(level>previous ? 0.58 : 0.24));
        this.drawWave();
      });
      if (capture !== this.voice) return;
      if (!this.currentVoiceConnection(conn) || !this.voiceAllowed() || this.draft!==this.baseDraft) { this.cancelVoice(); return; }
      if (!hasMicrophoneAccess(ctx)) { this.cancelVoice(); this.voiceFailure(microphoneDenied); return; }
      this.editorEpoch++;
      this.blurEditor();
      this.voicePhase = 'recording';
      playTapFeedback('recording');
      // Some audio routes stop delivering PCM before signalling interruption.
      // Use elapsed time for the clock and the same 60s cap as the PCM buffer.
      const started = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
      this.recordingStarted = started;
      this.recordingTimer = setInterval(() => {
        if (capture!==this.voice || this.voicePhase!=='recording') return;
        if (!this.voiceAllowed() || !this.currentVoiceConnection(conn)) { this.cancelVoice(); return; }
        this.seconds = Math.min(60,Math.floor((systemDateTime.getUptime(systemDateTime.TimeType.STARTUP)-started)/1000));
        if (this.seconds>=60) this.endVoice('time_limit');
      },1000);
      if (atLimit) this.endVoice('time_limit');
    } catch (error) {
      if (capture === this.voice) {
        this.recording?.failure();
        this.cancelVoice();
        if (!hasMicrophoneAccess(ctx)) { this.voiceFailure(microphoneDenied); return; }
        this.voiceFailure(error instanceof Error && error.message === '录音启动失败，请稍后重试。' ?
          error.message : '当前无法获取麦克风输入，请检查音频设备后重试。');
      }
    }
  }
  private async endVoice(release:string = 'manual'):Promise<void> {
    const capture = this.voice;
    if (!capture || this.voicePhase !== 'recording') return;
    clearInterval(this.recordingTimer);
    this.recordingTimer = -1;
    const conn = this.voiceConn && this.currentVoiceConnection(this.voiceConn);
    if (!conn || !this.voiceAllowed() || this.baseDraft!==this.draft) { this.cancelVoice(); return; }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const granted = hasMicrophoneAccess(ctx);
    if (!granted || !voiceNetworkAvailable(conn)) {
      this.cancelVoice();
      this.voiceFailure(granted ? voiceServiceError : microphoneDenied);
      return;
    }
    const operation = this.recording;
    operation?.record('release',release);
    operation?.record('recording_end','success',{'recording_duration_ms':
      String(Math.max(0,Math.round(systemDateTime.getUptime(systemDateTime.TimeType.STARTUP)-this.recordingStarted)))});
    this.voicePhase = 'recognizing';
    playTapFeedback('primary');
    const recognitionUnavailable = ():void => {
      if (capture !== this.voice) return;
      operation?.finish('failed','network');
      this.cancelVoice();
      if (this.currentVoiceConnection(conn)) this.voiceFailure(voiceServiceError);
    };
    this.recognitionTimer = setTimeout(recognitionUnavailable,60000);
    capture.observeRecognitionNetwork(conn, recognitionUnavailable);
    const started = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    try {
      let text = '';
      let failure = '';
      try {
        text = await capture.recognize(conn, this.language, () => this.voice === capture && this.voiceAllowed() &&
          this.draft===this.baseDraft && !!this.currentVoiceConnection(conn));
      } catch (error) {
        failure = error instanceof Error && /^[一-龥]/.test(error.message) ? error.message : voiceServiceError;
      }
      if (capture!==this.voice) return;
      const delay = Math.max(0, 500 - (systemDateTime.getUptime(systemDateTime.TimeType.STARTUP) - started));
      if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
      if (capture !== this.voice || !this.currentVoiceConnection(conn) || !this.voiceAllowed() || this.draft!==this.baseDraft) { return; }
      if (failure) {
        if (failure === noSpeech) operation?.record('end','failed',{'has_transcript':'false','reason_code':'noSpeechDetected'});
        else operation?.failure();
        this.voiceFailure(failure); return;
      }
      const merged = mergeTranscript(this.baseDraft,this.draft,text);
      if (merged === undefined) {
        operation?.record('end','failed',{'has_transcript':'false','reason_code':'noSpeechDetected'});
        return;
      }
      operation?.success({'has_transcript':'true'});
      const restore = this.restoreVoiceFocus;
      this.cancelVoice();
      playTapFeedback('success');
      this.draft = merged;
      this.dictated = true;
      this.voicePreview = true;
      this.selectionStart = merged.length; this.selectionEnd = merged.length;
      if (restore) {
        const generation = this.generation;
        const epoch = this.voiceEpoch;
        this.getUIContext().postFrameCallback(new AfterDraftLayout(() => {
          if (generation === this.generation && epoch === this.voiceEpoch && this.draft === merged &&
            !this.voice && !this.permissionPending && this.voiceAllowed() && this.currentVoiceConnection(conn)) {
            this.focusEditor(false, merged.length, merged.length);
          }
        }));
      }
    } finally { if (capture === this.voice) { this.cancelVoice(); } }
  }
  private drawWave():void {
    const width = this.wave.width, height = this.wave.height;
    if (!width || !height) return;
    const count = Math.max(1,Math.floor((width+3)/5.5));
    const origin = Math.max(0,width-2.5-(count-1)*5.5);
    const color = this.getUIContext().getHostContext()!.resourceManager.getColorSync($r('app.color.ink').id);
    this.wave.clearRect(0,0,width,height);
    this.wave.strokeStyle = '#' + (color >>> 0).toString(16).padStart(8,'0').slice(-6);
    this.wave.lineWidth = 2.5;
    this.wave.lineCap = 'round';
    for (let i=0;i<count;i++) {
      const relative = i/Math.max(1,count-1);
      const value = this.levels[this.levels.length-count+i] || 0;
      const half = value>0.01 ? (2+19.5*value)/2 : 0;
      this.wave.globalAlpha = Math.min(relative/0.08,(1-relative)/0.04,1)*(value>0.01 ? 0.44+0.48*value : 0.24);
      const x = origin+i*5.5+1.25;
      this.wave.beginPath();
      this.wave.moveTo(x,height/2-half);
      this.wave.lineTo(x,height/2+half+0.01);
      this.wave.stroke();
    }
  }
  @Builder
  dictationBar() {
    Column() {
      if (this.draft.trim()) {
        Text(this.draft).id('voice-draft').width('100%').fontSize(16).lineHeight('23fp').fontColor($r('app.color.ink'))
          .padding({left:16,right:16,top:6,bottom:6}).maxLines(4).textOverflow({overflow:TextOverflow.Ellipsis})
      }
      Row({space:8}) {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Stack() {
            Row().width(32).height(32).borderRadius(16).backgroundColor($r('app.color.ink')).opacity(0.07)
            Image($r('app.media.close')).width(14).height(14).colorFilter(iconTint($r('app.color.ink')))
          }
        }.id('voice-cancel').width(40).height(44).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('取消录音')).onClick(() => this.cancelDictation())
        if (this.voicePhase === 'recording') {
          Canvas(this.wave).id('voice-meter').layoutWeight(1).height(28).onReady(() => this.drawWave())
            .accessibilityText(this.tr('正在收音'))
          Text(Math.floor(this.seconds/60)+':'+String(this.seconds%60).padStart(2,'0')).fontSize(13.5).fontWeight(500)
            .fontColor(this.seconds>=50 ? $r('app.color.login_error') : $r('app.color.secondary'))
        } else {
          Text(this.tr('正在识别…')).layoutWeight(1).textAlign(TextAlign.Center).fontSize(14.5).fontWeight(500).fontColor($r('app.color.secondary'))
        }
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Stack() {
            if (this.voicePhase === 'recording') {
              Image($r('app.media.device_check')).width(14).height(14).colorFilter(iconTint($r('app.color.surface')))
            } else { ActivityIndicator({diameter:15,onPrimary:true}) }
          }.width(32).height(32).borderRadius(16).backgroundColor($r('app.color.ink'))
        }.id('voice-finish').width(40).height(44).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr(this.voicePhase === 'recording' ? '完成录音' : '正在识别…'))
          .enabled(this.voicePhase === 'recording').onClick(() => this.endVoice())
      }.width('100%').constraintSize({minHeight:this.draft.trim() ? 44 : 52}).padding({left:8,right:8})
    }.width('100%')
  }

  @Builder
  icon(source: Resource, size: number) {
    Image(source).width(size).height(size).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.ink')))
  }

  private cancelPicker(): void {
    this.importSequence++;
    this.importJob?.cancel();
    this.importJob = undefined;
    this.picking = false;
    this.closeImportProgress();
  }

  private draftAttachments(): HomeAttachment[] {
    if (!this.remoteDetail || !this.submittedAttachmentIds.length) return this.attachments;
    return this.attachments.filter(item => !this.submittedAttachmentIds.includes(item.id));
  }

  private async selectMedia(kind: string): Promise<void> {
    if (this.picking || !this.attachmentEnabled || this.inputLocked) return;
    if (this.remoteDetail && this.detailAttachmentBlocked()) return;
    const cloud = this.cloudDetail || this.cloudLocation;
    const page = this.cloudDetail ? 'cloud_conversation' : this.remoteDetail ? 'conversation' : 'new_task';
    const source = kind === '相机' ? 'camera' : kind === '文件' ? 'file' : 'photo';
    analytics.record('file_action',{operation:'pick',page,resource_source:source});
    if (cloud && (!this.attachmentEnabled || this.attachments.length>=this.attachmentLimit)) {
      this.toast('附件数量或大小超过限制'); return;
    }
    if (kind === '相机' && this.draftAttachments().filter((a: HomeAttachment) => a.image).length >= 10) {
      this.cameraFailure('最多可添加 10 张图片');
      return;
    }
    const sequence = ++this.importSequence, generation = this.generation;
    const login = businessFormsConnection(), job = new AttachmentImport();
    const current = ():boolean => {
      const active = businessFormsConnection();
      return sequence === this.importSequence && generation === this.generation && job.active() &&
        this.attachmentEnabled && !this.inputLocked && cloud === (this.cloudDetail || this.cloudLocation) &&
        (login ? !!active && sameBusinessLogin(login,active) : !active);
    };
    this.importJob = job;
    this.picking = true;
    let uris: string[] = [];
    let capture:CameraDraft|undefined;
    let adding:AnalyticsOperation|undefined;
    const documents = kind === '文件' && !cloud ? this.desktopDrafts : undefined;
    let importingId = '';
    let progressTimer = -1;
    let tooLarge = false;
    try {
      if (kind === '文件') {
        uris = await new picker.DocumentViewPicker().select({ maxSelectNumber: 1 });
      } else if (kind === '照片与视频') {
        const result = await new photoAccessHelper.PhotoViewPicker().select({
          MIMEType: this.draftAttachments().filter(item => item.image).length >= 10 ?
            photoAccessHelper.PhotoViewMIMETypes.VIDEO_TYPE : photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE,
          maxSelectNumber: cloud ? Math.min(10,this.attachmentLimit-this.attachments.length) : 10
        });
        uris = result.photoUris;
      } else {
        capture = await takeCameraPhoto(this.getUIContext().getHostContext() as common.UIAbilityContext,current);
        if (capture) uris = [capture.uri];
      }
      if (!current() || !uris?.length) { return; }
      adding = analytics.begin('file_action',{operation:'add',page,resource_source:source});
      // The cloud policy can change while the system camera or file picker is open.
      if (kind !== '照片与视频' && cloud && this.attachments.length >= this.attachmentLimit) {
        this.toast('附件数量已达上限，超出的附件未添加。');
        return;
      }
      if (kind === '照片与视频') this.showImportProgress(sequence);
      if (documents) {
        importingId = util.generateRandomUUID();
        progressTimer = setTimeout(() => {
          if (current() && this.picking) this.showImportProgress(sequence,true);
        },350);
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const selection = await readSelection(uris, async (uri: string, active: () => boolean) => {
        if (documents) {
          try { return await documents.importDocument(importingId,uri,context.cacheDir,active); }
          catch (e) {
            tooLarge = e instanceof Error && e.message === DRAFT_TOO_LARGE;
            throw e as Error;
          }
        }
        // Cancellation can finish readSelection before the native file read returns.
        const release = capture?.retain();
        try { return await readHomeAttachment(uri, kind, !cloud, context, active); }
        finally { release?.(); }
      }, current,120000,job);
      if (!current()) return;
      const ids = this.attachments.map(item => item.id).join('/');
      const remaining = cloud ? Math.max(0, this.attachmentLimit - this.attachments.length) : 10;
      const batch = fitSelection(selection.items, remaining, this.draftAttachments().filter(item => item.image).length);
      if (batch.items.length && this.checkAttachments) {
        try {
          await job.wait(this.checkAttachments(this.attachments.concat(batch.items)));
        } catch (error) {
          if (current() && ids === this.attachments.map(item => item.id).join('/')) {
            const message = error instanceof Error && !(error as BusinessError).code && error.message ? error.message : '无法读取所选附件，请重新选择。';
            this.attachmentRejected(message);
          }
          return;
        }
        if (!current() || ids !== this.attachments.map(item => item.id).join('/')) return;
        if (cloud && this.attachments.length + batch.items.length > this.attachmentLimit) {
          this.attachmentRejected('附件数量或大小超过限制');
          return;
        }
      }
      if (batch.items.length) {
        this.attachments = this.attachments.concat(batch.items);
        importingId = '';
      }
      const messages: string[] = [];
      if (selection.failed && kind === '相机') messages.push('未获取到相机照片');
      else if (selection.failed && tooLarge) messages.push(DRAFT_TOO_LARGE);
      else if (selection.failed && (cloud || kind !== '照片与视频')) messages.push('无法读取所选附件，请重新选择。');
      else if (selection.failed) {
        messages.push(batch.items.length ? '部分内容未能导入，成功的内容已保留。请检查网络、读取权限及单个附件不超过 64 MB 后重试。' :
          '所选内容未能导入，请检查网络、读取权限及单个附件不超过 64 MB 后重试。');
      }
      if (batch.fileLimit) messages.push('附件数量已达上限，超出的附件未添加。');
      if (batch.imageLimit) messages.push('最多可添加 10 张图片');
      if (selection.truncated) messages.push('每次最多可选择 10 项，超出部分未添加。');
      adding.record('end',!batch.items.length ? 'failed' : messages.length ? 'partial' : 'success',
        {'attachment_count':String(batch.items.length)});
      adding = undefined;
      if (!messages.length) return;
      if (kind === '照片与视频') {
        this.showAttachmentNotice(this.remoteDetail ? '无法添加附件' : '无法添加部分附件',messages);
      } else if (batch.fileLimit) {
        this.toast('附件数量已达上限，超出的附件未添加。');
      } else if (kind === '相机') {
        this.cameraFailure(messages[0]);
      } else if (!cloud) {
        this.showAttachmentNotice('无法添加附件',messages);
      } else {
        this.attachmentRejected(messages[0]);
      }
    } catch (e) {
      if (current() && Number((e as BusinessError)?.code) !== 16000050) {
        const message = e instanceof Error ? e.message : '';
        if (kind === '照片与视频') this.showAttachmentNotice('无法打开相册',['请稍后重试或从文件入口选择。']);
        else if (kind === '相机') this.cameraFailure(['未获取到相机照片','无法准备相机照片，请稍后重试','当前设备没有可用的相机'].includes(message)
          ? message : '未获取到相机照片');
        else if (!cloud) this.showAttachmentNotice('无法添加附件',['无法读取所选附件，请重新选择。']);
        else this.attachmentRejected('无法读取所选附件，请重新选择。');
      }
    } finally {
      if (progressTimer !== -1) clearTimeout(progressTimer);
      if (importingId) documents?.discard(importingId);
      adding?.record('end',current() ? 'failed' : 'cancelled',{'attachment_count':'0'});
      capture?.release();
      if (sequence === this.importSequence) {
        this.importJob = undefined;
        this.closeImportProgress();
        this.picking = false;
      }
    }
  }

  private detailAttachmentBlocked():boolean {
    const reason = this.checkDetailAttachments?.();
    if (!reason) return false;
    if (reason === '若要发送任务，请在电脑端开启“允许手机连接此电脑”。') this.toast(reason);
    else this.showAttachmentNotice('无法添加附件',[reason]);
    return true;
  }

  private attachmentRejected(message:string):void {
    this.closeImportProgress();
    if (this.cloudLocation || this.remoteDetail) this.showAttachmentNotice('无法添加附件',[message]);
    else this.toast(message);
  }

  private cameraFailure(message:string):void {
    if (this.remoteDetail) {
      this.showAttachmentNotice(message === '最多可添加 10 张图片' ? '图片数量已达上限' : '无法打开相机',[message]);
    } else this.toast(message);
  }

  private removeDraftAttachment(id:string):void {
    if (!this.attachments.some(item => item.id === id)) return;
    this.onAttachmentRemoved?.();
    this.attachments = this.attachments.filter(item => item.id !== id);
    analytics.record('file_action',{operation:'remove',page:this.remoteDetail ? 'conversation' : 'new_task','attachment_count':'1'});
  }

  private showAttachmentNotice(title:string,messages:string[]):void {
    this.closeImportProgress();
    this.attachmentNotice?.close();
    const dialogBars = new SystemBarLayer();
    const notice:CustomDialogController = new CustomDialogController({
      onWillDisappear:() => { dialogBars.hide(); if (this.attachmentNotice === notice) this.attachmentNoticeOpen = false; },
      builder:NoticeDialog({bars:dialogBars,controlId:'attachment-notice',title:this.tr(title),
        message:messages.map((message:string) => this.tr(message)).join('\n'),confirmLabel:this.tr('知道了')}),
      alignment:DialogAlignment.Center,customStyle:true,autoCancel:true,
      maskColor:$r('app.color.modal_scrim')
    });
    this.attachmentNotice = notice;
    this.attachmentNoticeOpen = true;
    try { notice.open(); }
    catch (_) {
      dialogBars.hide();
      if (this.attachmentNotice !== notice) return;
      this.attachmentNotice = undefined;
      this.attachmentNoticeOpen = false;
      this.toast(messages[0] || title);
    }
  }

  @Builder
  resizeButton(full: boolean) {
    Button({ type: ButtonType.Circle, stateEffect: false }) {
      Stack() {
        Image(full ? $r('app.media.attachment_composer_collapse') : $r('app.media.attachment_composer_expand'))
          .width(18).height(18).colorFilter(iconTint($r('app.color.supporting_icon')))
      }.width(32).height(32).borderRadius(16).backgroundColor($r('app.color.context'))
    }.width(44).height(44).padding(0).backgroundColor(Color.Transparent)
      .id(full ? 'composer-collapse' : 'composer-expand')
      .accessibilityText(this.tr(full ? '缩小输入框' : '放大输入框'))
      .onClick(() => {
        playTapFeedback();
        if (!full) {
          this.expandedGeneration = this.generation;
          this.openingStart = this.selectionStart;
          this.openingEnd = this.selectionEnd;
        }
        this.fullscreen = !full;
      })
  }

  private draftMenu(items: TextMenuItem[]): TextMenuItem[] {
    const entries: TextMenuItem[] = [];
    const selected = this.selectionStart !== this.selectionEnd;
    if (!selected && this.draft.length > 0) {
      entries.push({ content: this.tr('选择'), id: TextMenuItemId.of('composer-select') });
    }
    const order = selected ? [TextMenuItemId.COPY, TextMenuItemId.CUT, TextMenuItemId.PASTE, TextMenuItemId.SELECT_ALL] :
      [TextMenuItemId.SELECT_ALL, TextMenuItemId.PASTE];
    for (const id of order) {
      const entry = items.find((item: TextMenuItem) => item.id.equals(id));
      if (entry) { entries.push(entry); }
    }
    entries.push({ content: this.tr('换行'), id: TextMenuItemId.of('newline') });
    return entries;
  }

  private selectDraftWord(controller: TextAreaController, cursor: number): void {
    if (!this.draft.length) { return; }
    const builder = new text.ParagraphBuilder({}, text.FontCollection.getGlobalInstance());
    builder.pushStyle({ locale: this.language });
    builder.addText(this.draft);
    const paragraph = builder.build();
    paragraph.layout(Math.max(1, this.editorWidth));
    const range = paragraph.getWordBoundary(Math.min(this.draft.length - 1, Math.max(0, cursor)));
    controller.setTextSelection(range.start, range.end);
  }

  @Builder
  editor(full: boolean) {
    ForEach([this.editorEpoch], (epoch: number) => {
      this.textEditor(full, epoch)
    }, (epoch: number) => String(epoch))
  }

  private editorCurrent(full: boolean, epoch: number): boolean {
    return full === this.fullscreen && epoch === this.editorEpoch && !this.inputLocked && !this.voicePhase;
  }

  private inlineHeight():number {
    if (this.touchLayout?.epoch === this.editorEpoch) return this.touchLayout.height;
    return Math.min(this.maximumHeight(),this.draftHeight());
  }
  private showResize():boolean {
    if (this.touchLayout?.epoch === this.editorEpoch) return this.touchLayout.showResize;
    return (this.editing || this.voicePreview) && this.draftHeight() >= this.maximumHeight();
  }
  private observeEditorTouch(full:boolean,epoch:number,event:TouchEvent):void {
    if (full || epoch !== this.editorEpoch) return;
    if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.touchLayout = undefined;
    } else if (event.type === TouchType.Down && this.touchLayout?.epoch !== epoch && this.editorCurrent(false,epoch)) {
      // Keep the text and its trailing space still until selection ends, even
      // if focus or the available keyboard area changes during a long press.
      this.touchLayout = {epoch,height:this.inlineHeight(),showResize:this.showResize()};
    }
  }

  @Builder
  textEditor(full: boolean, epoch: number) {
    TextArea({ placeholder:this.tr(this.placeholder), text: this.draft,
      controller: full ? this.fullController : this.editorController })
      .id(full ? 'home-full-editor' : 'home-editor').width('100%')
      .height(full ? '100%' : this.inlineHeight())
      .fontSize(16).lineHeight('23fp').fontColor($r('app.color.ink')).caretColor($r('app.color.coral'))
      .padding({ left: full ? 0 : 16, right: full ? 0 : this.showResize() ? 60 : 16,
        top: 12, bottom: full || this.cloudDetail || this.remoteDetail ? 12 : 9 }).borderRadius(0).backgroundColor(Color.Transparent)
      .enterKeyType(EnterKeyType.NEW_LINE)
      .onTouch((event:TouchEvent) => this.observeEditorTouch(full,epoch,event))
      .onTextSelectionChange((start: number, end: number) => { if (this.editorCurrent(full, epoch) && (full || this.expandedGeneration < 0)) { this.selectionStart = start; this.selectionEnd = end; } })
      .editMenuOptions({
        onCreateMenu: (items: TextMenuItem[]) => this.draftMenu(items),
        onMenuItemClick: (item: TextMenuItem, range: TextRange) => {
          if (!this.editorCurrent(full, epoch)) return true;
          const start = range.start ?? this.selectionStart;
          if (item.id.equals(TextMenuItemId.of('composer-select'))) {
            this.selectDraftWord(full ? this.fullController : this.editorController, start);
            return true;
          }
          if (!item.id.equals(TextMenuItemId.of('newline'))) { return false; }
          const end = range.end ?? this.selectionEnd;
          const caret = Math.min(this.draft.length, Math.max(0, Math.min(start, end))) + 1;
          const replacement = insertEditorNewline(this.draft, start, end);
          const generation = this.generation;
          this.editDraft(replacement);
          this.getUIContext().postFrameCallback(new AfterDraftLayout(() => {
            if (this.generation === generation && this.draft === replacement && this.editorCurrent(full, epoch)) {
              (full ? this.fullController : this.editorController).setTextSelection(caret, caret);
            }
          }));
          return true;
        }
      })
      .onChange((value: string) => {
        if (this.editorCurrent(full, epoch)) this.editDraft(value);
      })
      .onEditChange((active: boolean) => { if (this.editorCurrent(full, epoch)) { this.editing = active; } })
      .onFocus(() => { if (this.editorCurrent(full, epoch)) this.editing = true; })
      .onBlur(() => { if (this.editorCurrent(full, epoch)) this.editing = false; })
  }

  private focusEditor(full: boolean, start: number = this.selectionStart, end: number = this.selectionEnd): void {
    this.getUIContext().getFocusController().requestFocus(full ? 'home-full-editor' : 'home-editor');
    (full ? this.fullController : this.editorController).setTextSelection(start, end);
  }

  @Builder
  expandedEditor() {
    Column() {
      Blank().height(this.expandedTop).layoutWeight(0).width('100%').onClick(() => { this.fullscreen = false; })
      Column() {
        Row() { Blank(); this.resizeButton(true) }.width('100%').height(44)
        Column() { this.editor(true) }.layoutWeight(1).width('100%')
      }.id('composer-expanded-panel').layoutWeight(1).width('100%').padding(16)
      .backgroundColor($r('app.color.session_modal_surface')).border({ width: 1, color: $r('app.color.border'),
        radius: { topLeft: 24, topRight: 24 } })
    }.height('100%').width('100%').backgroundColor($r('app.color.modal_scrim'))
    .parallelGesture(TapGesture().onAction(event => {
      if (tapOutsideEditors(this.getUIContext(),event,['home-full-editor'])) this.blurEditor();
    }))
    .onAreaChange((_old: Area, area: Area) => {
      this.expandedTop = Math.max(0, 48 - Number(area.globalPosition.y));
    })
  }

  private closeImportProgress():void {
    const dialog = this.importDialog;
    this.importDialog = undefined;
    dialog?.close();
  }

  private showImportProgress(sequence:number,document:boolean = false):void {
    const cancel = ():void => {
      if (this.importDialog && sequence === this.importSequence) this.cancelPicker();
    };
    const dialogBars = new SystemBarLayer();
    this.importDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder: HomeImportProgress({bars:dialogBars,cancelImport:cancel,document:document}),
      alignment: DialogAlignment.Center, customStyle:true, autoCancel:true,
      maskColor:$r('app.color.modal_scrim'), cancel:() => {
        if (sequence !== this.importSequence || !this.importDialog) return;
        this.importDialog = undefined;
        this.cancelPicker();
      }
    });
    this.importDialog.open();
  }

  private dismissExpanded(action:DismissContentCoverAction):void {
    if (action.reason === DismissReason.PRESS_BACK && this.fullscreen) {
      const host = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let keyboardHeight = 0;
      try {
        keyboardHeight = host.windowStage.getMainWindowSync().getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height;
      } catch (_) {} // The window may already be detaching.
      if (keyboardHeight > 0) {
        this.blurEditor();
        return;
      }
    }
    action.dismiss();
  }

  build() {
    Column() {
      if (this.allowUpdatePrompt && this.availableVersion && this.availableVersion !== this.dismissedVersion &&
        !this.editing && !this.fullscreen && !this.voicePhase && !this.permissionPending && !this.picking &&
        !this.attachmentMenuOpen && !this.modelSheet && !this.parametersOpen) {
        AppUpdatePrompt({version:this.availableVersion})
      }
      if (!this.cloudDetail && !this.remoteDetail) {
      Row() {
        Row({ space: 6 }) {
          Stack({alignContent:Alignment.TopEnd}) {
            Image(this.cloudLocation ? $r('app.media.search_cloud') : $r('app.media.drawer_computer'))
              .width(this.cloudLocation ? 16.8 : 14.7).height(this.cloudLocation ? 16.8 : 14.7)
              .align(Alignment.Center).colorFilter(iconTint($r('app.color.supporting_icon')))
            if (!this.cloudLocation && this.targetConnectionStatus) {
              Stack() {
                Circle().width(7.5).height(7.5).foregroundColor($r('app.color.context'))
                Circle().width(6).height(6).foregroundColor(this.targetConnectionStatus === 'online' ? $r('app.color.cloud_online') : $r('app.color.secondary'))
              }.translate({x:2,y:-2})
            }
          }.width(16).height(16)
          Text(this.deviceLabel || this.tr('连接电脑')).fontSize(13).fontWeight(FontWeight.Medium)
          Image($r('app.media.down')).width(10.5).height(10.5).colorFilter(iconTint($r('app.color.profile_tertiary')))
        }.id('composer-location').height(38).padding({ left: 16, right: 10 })
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.tr('选择运行位置') + ' ' + (this.deviceLabel || this.tr('连接电脑')))
          .onClick(() => { this.blurEditor(); this.openDevices(); })
        if (this.agent.label) {
          Row({space:5}) {
            AgentAvatar({icon:this.agent.icon,main:this.agent.main,diameter:17})
            Text(this.agent.label).fontSize(13).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
            Image($r('app.media.down')).width(10.5).height(10.5).colorFilter(iconTint($r('app.color.profile_tertiary')))
          }.id('composer-agent').constraintSize({maxWidth:'50%'}).height(38)
            .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.tr('选择 Agent') + ' ' + this.agent.label)
            .onClick(() => { this.blurEditor(); this.openAgent(); })
        }
      }.width('100%')

      }
      Column() {
        if (this.draftAttachments().length > 0) {
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.draftAttachments(), (item: HomeAttachment) => {
                DraftAttachmentPreview({
                  item: item,
                  removeLabel: this.tr('删除%@').replace('%@', () => item.label),
                  onRemove: () => { playTapFeedback(); this.removeDraftAttachment(item.id); }
                })
              }, (item: HomeAttachment) => item.id)
            }.padding({ left: 16, right: 16, top: 4 })
          }.scrollable(ScrollDirection.Horizontal).align(Alignment.Start).width('100%').scrollBar(BarState.Off)
        }
        if (this.voicePhase) { this.dictationBar() } else {
          Stack({ alignContent: Alignment.TopEnd }) {
            if (this.inputLocked) {
              Text(this.tr(this.placeholder)).id('composer-input-lock').width('100%').constraintSize({minHeight:this.minimumHeight()})
                .padding({left:16,right:16,top:12,bottom:9}).fontSize(16).fontColor($r('app.color.secondary'))
                .onClick(() => this.onLockedTap())
            } else { this.editor(false) }
            if (!this.inputLocked && this.showResize()) { this.resizeButton(false) }
          }.width('100%').onAreaChange((_old: Area, area: Area) => { this.editorWidth = parseFloat(String(area.width)); })
          Row({ space: 4 }) {
            if (this.attachmentEnabled) {
            Button({ type: ButtonType.Circle, stateEffect: false }) { this.icon($r('app.media.add'), 24) }
              .width(44).height(44).padding(0).backgroundColor(Color.Transparent).id('composer-add-attachment').accessibilityText(this.tr('添加附件')).enabled(!this.picking && !this.inputLocked)
              .onClick(() => this.openAttachmentMenu())
            }
            if (this.remoteDetail ? this.detailChip : this.modelOptions.length > 0) {
              Row({space:5}) {
                ModelBrandIcon({name:this.model(this.modelChoice)?.displayName || this.detailLabel,
                  modelId:this.model(this.modelChoice)?.modelId || '',provider:this.model(this.modelChoice)?.providerLabel || '',diameter:15})
                Text(this.remoteDetail ? this.detailLabel : this.model(this.modelChoice)?.displayName || this.tr('选择模型')).fontSize(14).fontWeight(500).fontColor($r('app.color.ink')).maxLines(1)
                  .textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
                if (this.remoteDetail ? this.detailCustom : this.model(this.modelChoice)?.source === 'custom') {
                  Text(this.tr('自定义')).fontSize(10).fontWeight(600).fontColor($r('app.color.model_custom_text'))
                    .padding({left:5,right:5,top:2,bottom:2}).borderRadius(10).backgroundColor($r('app.color.model_custom_surface'))
                }
                this.icon($r('app.media.down'),11)
              }.id(this.remoteDetail ? 'detail-model-picker' : 'home-model-picker').height(40).constraintSize({maxWidth:'55%'}).flexShrink(this.permissionLabel ? 1 : 0).padding({left:6,right:6})
                .onClick(() => { playTapFeedback(); this.blurEditor(); this.modelSheet = true; })
                .bindSheet($$this.modelSheet,this.modelPicker(),{
                  borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
                  maskColor:$r('app.color.home_model_sheet_scrim'),backgroundColor:$r('app.color.session_modal_surface'),showClose:false,width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:'94%',dragBar:true})
            }
            if ((this.cloudDetail || this.cloudLocation) && this.cloudModelLabel) {
              Row({space:5}) {
                ModelBrandIcon({name:this.cloudModelLabel,modelId:this.cloudModelRef,diameter:15})
                Text(this.cloudModelLabel).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
                  .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
                if (this.cloudModelEnabled) { this.icon($r('app.media.down'),11) }
              }.height(40).constraintSize({maxWidth:'55%'}).padding({left:6,right:6}).id('cloud-composer-model')
                .enabled(this.cloudModelEnabled).onClick(() => { playTapFeedback(); this.blurEditor(); this.onCloudModel(); })
            }
            Blank()
            if (!this.cloudLocation && !this.cloudDetail && this.permissionLabel && !this.inputLocked) {
              Button({type:ButtonType.Circle}) {
                if (this.changingPermission) {
                  ActivityIndicator({diameter:16})
                } else {
                  Image(this.permissionPreset === 'read-only' ? $r('app.media.permission_eye') :
                    (this.permissionPreset === 'danger-full-access' ? $r('app.media.permission_shield_exclamation') :
                      $r('app.media.permission_shield_check'))).width(22).height(22)
                    .colorFilter(iconTint(this.permissionPreset === 'danger-full-access' ? $r('app.color.history_warning') : $r('app.color.ink')))
                }
              }.id('session-permission').width(40).height(44).padding(0).backgroundColor(Color.Transparent)
                .accessibilityText(this.tr('权限模式')+' · '+this.tr(this.permissionLabel))
                .enabled(!this.changingPermission && !this.picking && !this.voicePhase)
                .onClick(() => { playTapFeedback(); this.blurEditor(); this.onPermission(); })
            }
            if (!this.generating) {
            Button({ type: ButtonType.Circle, stateEffect: false }) {
              if (this.permissionPending) { ActivityIndicator({diameter:16}) }
              else { Row() { this.icon($r('app.media.mic'), 20) }.offset({x:this.permissionLabel ? -3 : 0}) }
            }
              .id('composer-voice').width(40).height(44).backgroundColor(Color.Transparent)
              .enabled(this.voiceEnabled && !this.inputLocked && !this.picking && !this.permissionPending && !this.voicePhase)
              .accessibilityText(this.tr('语音输入')).onClick(() => this.toggleVoice())
            }
            Button({ type: ButtonType.Circle, stateEffect: false }) {
              Stack() { if (this.generating) {
                Blank().width(10).height(10).backgroundColor($r('app.color.primary_action_text')).borderRadius(2.5)
              } else { Image(this.canSend() ? $r('app.media.send') : $r('app.media.send_disabled'))
                .width(16).height(16).scale({x:1.05,y:1.05}) } }
                .width(32).height(32).borderRadius(16).backgroundColor((this.generating ? this.stopEnabled : this.canSend()) ? $r('app.color.composer_send_background') : $r('app.color.disabled_send'))
            }.width(40).height(44).padding(0).backgroundColor(Color.Transparent)
            .id('composer-submit').accessibilityText(this.tr(this.generating ? (this.stopEnabled ? '停止当前任务' : '正在停止当前任务') : this.canSend() ? '发送' : '暂不可发送')).enabled(!this.voicePhase && (this.generating ? this.stopEnabled : this.canSend()))
            .onClick(() => { if (this.generating) { playTapFeedback('primary'); this.blurEditor(); this.onStop(); } else { this.sendDraft(); } })
          }.width('100%').height(this.cloudDetail ? 48 : 46).padding({ left: 6, right: this.cloudDetail ? 10 : 8 })
            .enabled(!this.permissionPending)
        }
      }.width('100%').padding({ top: 8, bottom: 8 }).borderRadius(24)
      .backgroundColor(this.cloudDetail || this.remoteDetail ? Color.Transparent : $r('app.color.surface'))
      .attributeModifier(this.cloudDetail || this.remoteDetail ? glassPanel : undefined)
    }.id('composer-touch-region').alignItems(HorizontalAlign.Start).width('100%').borderRadius(24)
    .backgroundColor(this.cloudDetail || this.remoteDetail ? Color.Transparent : $r('app.color.context'))
    .border({width:this.cloudDetail || this.remoteDetail ? 0 : 0.75,color:$r('app.color.glass_panel_edge'),radius:24})
    .bindContentCover($$this.fullscreen, this.expandedEditor(), { backgroundColor: Color.Transparent,
      onWillDismiss: (action:DismissContentCoverAction) => this.dismissExpanded(action),
      onAppear: () => {
        if (this.mounted && this.fullscreen && this.expandedGeneration === this.generation) {
          this.focusEditor(true, this.openingStart, this.openingEnd);
        }
      },
      onDisappear: () => {
        if (this.fullscreen) return;
        const restore = this.mounted && !this.inputLocked && this.expandedGeneration === this.generation;
        this.expandedGeneration = -1;
        if (restore) this.focusEditor(false);
      } })
  }
}

// Each keyed attachment owns its thumbnail state. A failed preview must leave
// the original image URI and upload type intact.
@Component
struct DraftAttachmentPreview {
  @Prop item:HomeAttachment;
  @State private failed:boolean = false;

  @Prop removeLabel:string = '';
  onRemove:() => void = () => {};

  @Builder
  removeButton(overImage:boolean) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      if (overImage) {
        Stack() {
          Circle().width(20).height(20).foregroundColor('#8C000000')
          Image($r('app.media.close')).width(14).height(14).colorFilter(iconTint(Color.White))
        }
      } else {
        Image($r('app.media.composer_attachment_remove')).width(16).height(16)
      }
    }.width(44).height(44).padding(overImage ? 5 : 0).backgroundColor(Color.Transparent)
      .align(overImage ? Alignment.TopEnd : Alignment.Center)
      .accessibilityText(this.removeLabel).onClick(this.onRemove)
  }

  build() {
    if (this.item.image && !this.failed) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Image(this.item.uri).width(64).height(64).objectFit(ImageFit.Cover).borderRadius(12)
          .backgroundColor($r('app.color.composer_attachment_surface')).accessibilityText(this.item.label)
          .onError(() => { this.failed = true; })
        this.removeButton(true)
      }
    } else {
      Row() {
        Image(attachmentIcon(this.item.fileName || this.item.label)).width(20).height(20).margin({right:8})
        Text(this.item.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).ellipsisMode(EllipsisMode.CENTER)
          .constraintSize({maxWidth:176})
        this.removeButton(false)
      }.constraintSize({minHeight:48}).padding({left:12}).borderRadius(12)
        .backgroundColor($r('app.color.composer_attachment_surface'))
    }
  }
}

@CustomDialog
struct HomeImportProgress {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  controller?: CustomDialogController;
  cancelImport: () => void = () => {};
  document:boolean = false;
  bars:SystemBarLayer = new SystemBarLayer();
  aboutToAppear():void { this.bars.nativeDialog(this.getUIContext().getHostContext() as common.UIAbilityContext); }
  aboutToDisappear():void { this.bars.hide(); }

  @State sweep:number = -100;
  build() {
    Column({space:20}) {
      Scroll() {
        Column({space:12}) {
          Text(interfaceText(this.document ? '正在读取附件…' : '正在导入照片与视频',this.language)).fontSize(17).lineHeight('24fp').fontWeight(600)
            .width('100%').fontColor($r('app.color.ink'))
          if (!this.document) {
            Stack({alignContent:Alignment.Start}) {
              Row().width('34%').height(4).borderRadius(2).backgroundColor($r('app.color.history_active'))
                .translate({x:this.sweep+'%'}).onAppear(() => {
                  this.getUIContext().animateTo({duration:1200,curve:Curve.Linear,iterations:-1},() => { this.sweep = 300; });
                })
            }.id('composer-import-progress').width('100%').height(4).borderRadius(2).clip(true)
              .backgroundColor($r('app.color.history_active_fill')).accessibilityText(interfaceText('正在加载',this.language))
          }
          Text(interfaceText('正在读取所选内容，云端内容可能需要下载。可取消后重新选择。',this.language))
            .width('100%').fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        }.width('100%')
      }.width('100%').flexShrink(1)
      Button(interfaceText('取消',this.language),{type:ButtonType.Normal,stateEffect:false}).id('composer-cancel-import')
        .width('100%').constraintSize({minHeight:56}).padding({left:12,right:12,top:4,bottom:4}).borderRadius(14)
        .fontSize(15.5).fontWeight(600).fontColor($r('app.color.primary_action_text'))
        .backgroundColor($r('app.color.primary_action_surface')).onClick(this.cancelImport)
    }.width('calc(100% - 48vp)').constraintSize({maxWidth:400,maxHeight:'calc(100% - 32vp)'})
      .padding(24).backgroundColor($r('app.color.surface')).borderRadius(24)
      .border({width:0.5,color:$r('app.color.session_modal_border'),radius:24})
      .shadow({radius:22,offsetY:10,color:'#2E000000'})
  }
}

@CustomDialog
struct AttachmentMenu {
  controller?:CustomDialogController;
  dismiss:() => void = () => {};
  @State layout:AttachmentMenuLayout = {left:16,bottom:14,width:252,maxHeight:400};
  aboutToAppear():void { this.measureMenu(); }
  private measureMenu(area?:Area):void {
    const ui = this.getUIContext();
    try {
      const host = ui.getHostContext() as common.UIAbilityContext;
      const main = host.windowStage.getMainWindowSync();
      const rect = main.getWindowProperties().windowRect;
      let left = 0, top = 0, right = 0, bottom = 0;
      for (const type of [window.AvoidAreaType.TYPE_SYSTEM,window.AvoidAreaType.TYPE_CUTOUT,
        window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR]) {
        const insets = main.getWindowAvoidArea(type);
        left = Math.max(left,insets.leftRect.width);
        right = Math.max(right,insets.rightRect.width);
        top = Math.max(top,insets.topRect.height);
        bottom = Math.max(bottom,insets.bottomRect.height);
      }
      const safe:MenuViewport = {x:ui.px2vp(left),y:ui.px2vp(top),width:ui.px2vp(rect.width-left-right),
        height:ui.px2vp(rect.height-top-bottom)};
      const bounds:MenuViewport = {x:Number(area?.globalPosition.x) || 0,y:Number(area?.globalPosition.y) || 0,
        width:Number(area?.width) || ui.px2vp(rect.width),height:Number(area?.height) || ui.px2vp(rect.height)};
      this.layout = attachmentMenuLayout(safe,bounds,this.largeText());
    } catch (_) {
      if (!area) return;
      const bounds:MenuViewport = {x:0,y:0,width:Number(area.width),height:Number(area.height)};
      this.layout = attachmentMenuLayout(bounds,bounds,this.largeText());
    }
  }
  @StorageProp('avatarDarkMode') dark:boolean = false;
  private largeText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5;
  }
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  choose: (kind: string) => void = () => {};
  @Builder
  icon(source: Resource, size: number) {
    Image(source).width(size).height(size).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.ink')))
  }

  @Builder
  choice(label: string, icon: Resource) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Row({ space: 14 }) {
        Stack() { this.icon(icon,17) }.width(38).height(38).borderRadius(19)
          .backgroundColor(this.dark ? '#1AFFFFFF' : '#0E000000')
        Text(interfaceText(label,this.language)).fontSize(16).fontColor($r('app.color.ink')).layoutWeight(1)
          .maxLines(this.largeText() ? 2 : 1).textOverflow({overflow:TextOverflow.Ellipsis})
      }.width('100%').padding({left:10,right:10,top:7,bottom:7})
    }.width('100%').height('auto').constraintSize({minHeight:52}).padding(0).borderRadius(18)
      .accessibilityText(interfaceText(label,this.language)).backgroundColor(Color.Transparent).onClick(() => { playTapFeedback(); this.choose(label); })
  }

  build() {
    Stack({alignContent:Alignment.BottomStart}) {
      Row().id('composer-attachment-backdrop').width('100%').height('100%').backgroundColor(Color.Transparent)
        .accessibilityText(interfaceText('关闭',this.language)).onClick(() => this.dismiss())
        .gesture(PanGesture({direction:PanDirection.All,distance:8}).onActionStart(() => this.dismiss()))
      Scroll() {
        Column({space:4}) {
          this.choice('相机', $r('app.media.camera'))
          this.choice('照片与视频', $r('app.media.photo'))
          this.choice('文件', $r('app.media.file'))
        }.width('100%').padding({left:10,right:10,top:12,bottom:12})
      }.id('composer-attachment-menu').width(this.layout.width).constraintSize({maxHeight:this.layout.maxHeight})
        .scrollBar(BarState.Off).edgeEffect(EdgeEffect.None).borderRadius(28)
        .attributeModifier(glassMenu)
        .border({width:0.5,color:$r('app.color.session_modal_border'),radius:28}).clip(true)
        .shadow({radius:20,offsetY:8,color:this.dark ? '#57000000' : '#14000000'})
        .margin({left:this.layout.left,bottom:this.layout.bottom})
    }.width('100%').height('100%').onAreaChange((_old:Area,area:Area) => this.measureMenu(area))
  }
}
