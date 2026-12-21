import { analytics } from '../model/AppAnalytics';
import { settingsConversation } from '../model/AgentSettingsConversation';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { SystemBarLayer } from '../model/AppTheme';
import { common } from '@kit.AbilityKit';
import { agentIdentityExcerpt } from '../model/AgentIdentityExcerpt';
import { DesktopModelList } from '../components/DesktopModelList';
import { ModelThinkingSheet, modelThinkingHeight } from '../components/ModelThinkingSheet';
import { navigationPadding, glassControl } from '../components/GlassSurface';
import { SheetIconButton, sheetHandle } from '../components/SheetIconButton';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { iconTint } from '../components/IconTint';
import { ModelBrandIcon } from '../components/ModelBrandIcon';
import { CatalogAgent } from '../model/AgentCatalog';
import { AgentAvatar } from '../components/AgentAvatar';
import { router } from '@kit.ArkUI';
import { systemDateTime } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { ReplyMarkdown } from '../components/ReplyMarkdown';
import { Member, SettingsSnapshot, SettingsEdit, SettingsModel, settingsModels, thinkingLabel, updateAgentSettings, readAgentSettings, sameBinding, settingsCapabilities, settingsAccess, settingsSections, settingsHints, settingsTitles } from '../model/AgentSettings';
import { InputConnection } from '../model/RemoteInputFile';
import { desktopConnection,settingsRequest } from '../model/AgentSettingsRequest';

const sectionIcons:Resource[] = [
  $r('app.media.settings_identity'), $r('app.media.cloud_reply_model'), $r('app.media.settings_collaboration'),
  $r('app.media.settings_memory'), $r('app.media.settings_user')
];

interface Preview { section:string; snapshot:SettingsSnapshot; excerpt:string }
interface AgentParams { sourceSessionId?:string; deviceStatus?:string; agents?:CatalogAgent[]; device:string; agent:string; deviceName:string; name:string; main:boolean; icon?:string; modelLabel?:string; owner:string; origin:string }
function clock():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }
function wait(ms:number):Promise<void> { return new Promise<void>(resolve => setTimeout(resolve,ms)); }

@Entry
@Component
struct AgentSettings {
  private pageBars = new SystemBarLayer();
  private editorBars = new SystemBarLayer();
  private parameterBars = new SystemBarLayer();
  private barContext():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  @StorageProp('remoteInputConnection') @Watch('connectionChanged') remoteAccount?:InputConnection = undefined;
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @State params:AgentParams = {device:'',agent:'',deviceName:'',name:'',main:false,owner:'',origin:''};
  @StorageProp('appFontScale') fontScale:number = 1;
  @State viewportWidth:number = 0;
  private isLargeText():boolean { return this.fontScale >= 1.5; }
  private isWide():boolean { return this.viewportWidth >= 760 && !this.isLargeText(); }
  @State previews:Preview[] = [];
  @State overviewModels:SettingsModel[] = [];
  private reads = new Map<string,Promise<SettingsSnapshot>>();
  private revisions = new Map<string,string>();
  private conversationChanged = (device:string,agent:string,values:Map<string,string>):void => {
    if (!this.pageCurrent(this.pageEpoch) || device !== this.params.device || agent !== this.params.agent) return;
    const changed = Array.from(values.keys()).filter(key => this.revisions.get(key) !== values.get(key));
    this.revisions = new Map(values);
    if (!changed.length) return;
    const section = settingsSections[this.section];
    const before = this.previews.length;
    this.previews = this.previews.filter(row => !changed.includes(row.section) ||
      values.get(row.section) === row.snapshot.data.revision);
    const pending = changed.some(key => this.reads.has(key));
    changed.forEach(key => this.reads.delete(key));
    if (section && changed.includes(section) && (this.busy ||
        (this.snapshot && this.snapshot.data.revision !== values.get(section)))) {
      this.open(this.section);
    } else if (this.section < 0 && (pending || this.previews.length !== before)) {
      this.beginPrefetch();
    }
  };
  private pageActive:boolean = false;
  private pageEpoch:number = 0;
  private previewTimer:number = -1;
  private previewCheck:number = -1;
  @State fromOverview:boolean = false;
  @State savedOverview:boolean = false;
  private openEditorWhenReady:boolean = false;
  @State section:number = -1;
  @State snapshot?:SettingsSnapshot = undefined;
  @State error:string = '';
  @State waitingForAccess:boolean = false;
  @State busy:boolean = false;
  @State models:SettingsModel[] = [];
  @State editing:boolean = false;
  @State draftModel:string = '';
  @State draftThinking:string = '';
  private initialThinking:string = '';
  private thinkingByModel:Map<string,string> = new Map();
  @State parameterModel?:SettingsModel = undefined;
  @State parametersOpen:boolean = false;
  @State modelSource:string = 'subscription';
  @State confirmedModel:boolean = false;
  @State draftMembers:Member[] = [];
  @State savingSection:number = -1;
  private deferredSavedSection:number = -1;
  private isSaving():boolean { return this.savingSection >= 0; }
  @State pendingId:string = '';
  @State saveMessage:string = '';
  private pending:Map<string,string> = new Map();
  private epoch:number = 0;
  private expires:number = -1;
  private verify:number = -1;

  aboutToAppear():void {
    const route = router.getParams() as AgentParams|undefined;
    if (route?.device && route.agent && route.owner && route.origin) this.params = route;
  }
  onPageHide():void { this.pageBars.hide(); this.endPage(); }
  onPageShow():void {
    analytics.page('agent_settings');
    this.pageBars.page(this.barContext(),$r('app.color.drawer_canvas'));
    this.pageActive = true;
    const epoch = ++this.pageEpoch, conn = desktopConnection();
    if (conn && this.pageCurrent(epoch)) {
      settingsConversation.subscribe(this.conversationChanged);
      settingsConversation.refresh();
      settingsModels(settingsRequest(conn,() => this.pageCurrent(epoch)),this.params.device).then(rows => {
        if (this.pageCurrent(epoch)) this.overviewModels = rows;
      }).catch(() => {});
    }
    if (this.section >= 0) this.open(this.section,this.savedOverview);
    else this.beginPrefetch();
  }
  aboutToDisappear():void { this.endPage(); }
  private connectionChanged():void {
    if (!this.pageActive) return;
    this.endPage(); this.onPageShow();
  }
  private endPage():void {
    settingsConversation.unsubscribe(this.conversationChanged);
    this.revisions.clear();
    this.pageActive = false; this.pageEpoch++; clearTimeout(this.previewTimer); clearTimeout(this.previewCheck);
    this.savingSection = -1; this.deferredSavedSection = -1;
    this.reads.clear(); this.previews = []; this.overviewModels = []; this.reset();
  }
  private pageCurrent(epoch:number):boolean {
    const conn = desktopConnection();
    return this.pageActive && epoch === this.pageEpoch && conn?.origin === this.params.origin && conn?.owner === this.params.owner;
  }
  private preview(key:string):Preview|undefined { return this.previews.find(row => row.section === key); }
  private async checkPreviews(epoch:number):Promise<void> {
    if (!this.pageCurrent(epoch)) { if (epoch === this.pageEpoch) this.previews = []; return; }
    this.previews = this.previews.filter(row => row.snapshot.deadline > clock());
    if (!this.previews.length) return;
    const conn = desktopConnection()!;
    const before = this.previews;
    try {
      const caps = await settingsCapabilities(settingsRequest(conn,() => this.pageCurrent(epoch)),this.params.device,this.params.agent);
      if (this.pageCurrent(epoch)) this.previews = this.previews.filter(row => !before.includes(row) ||
        row.snapshot.deadline > clock() && caps.sections?.[row.section]?.readable && !!caps.binding && sameBinding(caps.binding,row.snapshot.binding));
    } catch (_) { if (epoch === this.pageEpoch) this.previews = this.previews.filter(row => !before.includes(row)); }
    if (this.pageCurrent(epoch)) this.schedulePreviewCheck();
  }
  private schedulePreviewCheck():void {
    clearTimeout(this.previewCheck);
    if (!this.previews.length) return;
    const epoch = this.pageEpoch;
    const delay = Math.min(15000,...this.previews.map(row => Math.max(0,row.snapshot.deadline-clock())));
    this.previewCheck = setTimeout(() => this.checkPreviews(epoch),delay);
  }
  private beginPrefetch():void {
    clearTimeout(this.previewTimer);
    const epoch = this.pageEpoch;
    this.previewTimer = setTimeout(() => this.prefetch(epoch),250);
  }
  private async prefetch(epoch:number):Promise<void> {
    const current = ():boolean => this.pageCurrent(epoch) && this.section < 0;
    const conn = desktopConnection();
    if (!conn || !current()) return;
    try {
      const caps = await settingsCapabilities(settingsRequest(conn,current),this.params.device,this.params.agent);
      for (const key of settingsSections) {
        if (!current()) return;
        if (!caps.sections?.[key]?.readable || this.preview(key)) continue;
        try { await this.readSection(key,false); } catch (_) {}
      }
    } catch (_) {}
  }
  private readSection(key:string,fresh:boolean,waiting?:(value:boolean)=>void):Promise<SettingsSnapshot> {
    const epoch = this.pageEpoch, conn = desktopConnection();
    const startedRevision = this.revisions.get(key);
    const current = ():boolean => this.pageCurrent(epoch) && this.revisions.get(key) === startedRevision;
    if (!conn || !current()) return Promise.reject(new Error('CONNECTION_NOT_READY'));
    const request = settingsRequest(conn,current);
    if (!fresh) {
      const active = this.reads.get(key);
      if (active) return active;
    }
    const cached = fresh ? undefined : this.preview(key)?.snapshot;
    const readCurrent = async ():Promise<SettingsSnapshot> => {
      if (cached && cached.deadline > clock()) {
        const caps = await settingsAccess(request,this.params.device,this.params.agent,key);
        if (cached.deadline > clock() && sameBinding(caps.binding,cached.binding)) {
          return {data:cached.data,binding:cached.binding,deadline:cached.deadline,access:caps.sections[key]};
        }
      }
      return readAgentSettings(request,this.params.device,this.params.agent,key,util.generateRandomUUID(),current,clock,wait,waiting);
    };
    const reading:Promise<SettingsSnapshot> = readCurrent().then((snap:SettingsSnapshot) => {
      if (this.reads.get(key) === reading && current()) {
        const excerpt = key === 'identity' && snap.data.documentState === 'present' ? agentIdentityExcerpt(snap.data.value.text || '') : '';
        this.previews = this.previews.filter(row => row.section !== key).concat([{section:key,snapshot:snap,excerpt:excerpt}]);
        this.schedulePreviewCheck();
      }
      return snap;
    }).finally(() => { if (this.reads.get(key) === reading) this.reads.delete(key); });
    this.reads.set(key,reading);
    return reading;
  }
  private reset():void {
    this.epoch++; clearTimeout(this.verify); clearTimeout(this.expires);
    this.parametersOpen = false; this.parameterModel = undefined; this.snapshot = undefined; this.waitingForAccess = false; this.busy = false; this.error = ''; this.editing = false; this.models = []; this.saveMessage = '';
  }
  private canOpenSection(index:number):boolean {
    return !(this.busy && this.section === index) && (!this.isSaving() || (index !== 1 && index !== 2));
  }
  private back():void {
    if (this.parametersOpen) { this.parametersOpen = false; return; }
    if (this.editing) { this.editing = false; return; }
    if (this.section < 0 || this.fromOverview) { router.back(); return; }
    if (this.deferredSavedSection >= 0) {
      const saved = this.deferredSavedSection;
      this.deferredSavedSection = -1;
      this.open(saved,true);
      return;
    }
    this.reset(); this.section = -1; this.beginPrefetch();
  }
  onBackPress():boolean { this.back(); return true; }
  private valid(epoch:number):boolean {
    const conn = desktopConnection();
    return epoch === this.epoch && !!conn && conn.owner === this.params.owner && conn.origin === this.params.origin;
  }
  private fail(epoch:number,reason:string):void {
    if (epoch !== this.epoch) { return; }
    const key = settingsSections[this.section];
    this.previews = this.previews.filter(row => row.section !== key);
    // A failed direct-editor read belongs on its section detail. Only a
    // successful save followed by a failed readback stays on the overview.
    if (this.openEditorWhenReady && !this.savedOverview && !this.pendingId) this.fromOverview = false;
    this.openEditorWhenReady = false;
    this.reset(); this.error = reason || 'UNKNOWN';
  }
  private async validate(epoch:number,value:SettingsSnapshot):Promise<void> {
    if (epoch !== this.epoch) { return; }
    const conn = desktopConnection();
    if (!conn || !this.valid(epoch)) { this.fail(epoch,'CONNECTION_NOT_READY'); return; }
    try {
      const caps = await settingsAccess(settingsRequest(conn,() => this.valid(epoch)),this.params.device,this.params.agent,settingsSections[this.section]);
      if (!sameBinding(caps.binding,value.binding)) { throw new Error('SETTINGS_ACCESS_REVOKED'); }
      if (clock() >= value.deadline) { throw new Error('EXPIRED'); }
      if (this.valid(epoch)) {
        const access = caps.sections[settingsSections[this.section]];
        if (!access.directEditable) { this.editing = false; }
        this.snapshot = {data:value.data,binding:value.binding,deadline:value.deadline,access};
        this.verify = setTimeout(():void => { this.validate(epoch,value); },15000);
      }
    } catch (e) { this.fail(epoch,(e as Error).message); }
  }
  private async open(index:number,afterSave:boolean = false,retryTimeout:boolean = afterSave,stayInDetail:boolean = false):Promise<void> {
    this.reset(); this.section = index;
    this.fromOverview = !stayInDetail && (index === 1 || index === 2);
    this.savedOverview = afterSave;
    this.openEditorWhenReady = this.fromOverview && !afterSave;
    this.pendingId = this.pending.get(settingsSections[index]) ?? '';
    const epoch = this.epoch;
    const conn = desktopConnection();
    if (!conn || !this.valid(epoch)) { this.fail(epoch,'CONNECTION_NOT_READY'); return; }
    this.busy = true;
    let modelCatalogReady:Promise<void> = Promise.resolve();
    try {
      if (index === 1) {
        modelCatalogReady = settingsModels(settingsRequest(conn,() => this.valid(epoch)),this.params.device).then((models:SettingsModel[]) => {
          if (this.valid(epoch)) { this.models = models; this.overviewModels = models; this.updateOverview(); }
        }).catch(() => {});
      }
      const value = await this.readSection(settingsSections[index],afterSave,(waiting:boolean) => {
          if (this.valid(epoch)) this.waitingForAccess = waiting;
        });
      if (!this.valid(epoch)) { return; }
      await modelCatalogReady;
      if (!this.valid(epoch)) return;
      this.snapshot = value; this.busy = false;
      if (value.access.conversationEditable) {
        settingsConversation.begin(this.params.device,this.params.agent,this.params.sourceSessionId);
      }
      if (index === 1 && !this.models.length && !afterSave) this.fromOverview = false;
      this.updateOverview();
      this.expires = setTimeout(():void => { this.fail(epoch,'EXPIRED'); },Math.max(0,value.deadline-clock()));
      this.verify = setTimeout(():void => { this.validate(epoch,value); },15000);
    } catch (e) {
      if (retryTimeout && this.valid(epoch) && (e as Error).message === 'TIMEOUT') await this.open(index,true,false);
      else this.fail(epoch,(e as Error).message);
    }
  }
  private updateOverview():void {
    const snap = this.snapshot;
    if (!snap || !this.fromOverview) return;
    if (this.openEditorWhenReady && this.pendingId) {
      this.openEditorWhenReady = false;
      this.save(true);
    } else if (this.openEditorWhenReady && (!snap.access.directEditable || snap.data.value.requiresLocalCleanup)) {
      this.openEditorWhenReady = false;
      this.fromOverview = false;
    } else if (this.openEditorWhenReady && (this.section === 2 || this.models.length > 0)) {
      this.openEditorWhenReady = false;
      this.beginEdit();
    }
  }
  private modelKey(m:SettingsModel):string { return JSON.stringify([m.modelRef,m.version]); }
  private currentModel():SettingsModel | undefined {
    const value = this.snapshot?.data.value;
    return this.models.find(m => m.modelRef === value?.modelRef && m.version === value?.modelVersion);
  }
  private pickedModel():SettingsModel | undefined { return this.models.find(m => this.modelKey(m) === this.draftModel && m.available); }
  private beginEdit():void {
    const snap = this.snapshot;
    if (!snap?.access.directEditable || snap.deadline <= clock() || this.pendingId || this.isSaving()) { return; }
    analytics.record('agent_settings_action',{operation:'open_editor',section:settingsSections[this.section]});
    const value = snap.data.value;
    const model = this.models.find(m => m.modelRef === value.modelRef && m.version === value.modelVersion && m.available);
    this.draftModel = model ? this.modelKey(model) : ''; this.initialThinking = model?.thinking?.options.includes(value.thinkingLevel || '') ? value.thinkingLevel! : '';
    this.modelSource = model ? this.source(model) : this.models.some(m => this.source(m) === 'subscription') ? 'subscription' : 'custom';
    this.parametersOpen = false; this.parameterModel = undefined;
    this.draftThinking = this.initialThinking; this.confirmedModel = false;
    this.thinkingByModel.clear(); this.thinkingByModel.set(this.draftModel,this.initialThinking);
    this.draftMembers = (value.selected || []).slice(); this.editing = true;
  }
  private editValue():SettingsEdit | undefined {
    if (this.section === 1) {
      const model = this.pickedModel();
      const initial = this.snapshot?.data.value;
      if (!model || !initial || (model.modelRef === initial.modelRef && model.version === initial.modelVersion &&
        this.draftThinking === this.initialThinking && !(initial.inherited && this.confirmedModel))) { return undefined; }
      return {modelRef:model.modelRef,modelVersion:model.version,thinkingLevel:this.draftThinking || null};
    }
    const members = this.draftMembers.slice().sort((a,b) => a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0);
    if (members.length > 50) { return undefined; }
    if (members.length === this.snapshot?.data.value.selected?.length &&
      members.every(m => this.snapshot?.data.value.selected?.some(old => old.agentId === m.agentId && old.agentVersion === m.agentVersion))) { return undefined; }
    return {selected:members.map((m:Member):Member => ({agentId:m.agentId,agentVersion:m.agentVersion}))};
  }
  private async save(checkOnly:boolean):Promise<void> {
    if (this.isSaving()) { return; }
    const index = this.section;
    const key = settingsSections[index];
    const value = checkOnly ? undefined : this.editValue();
    if (checkOnly ? !this.pendingId : !this.editing || !value || !!this.pendingId) { return; }
    const conn = desktopConnection();
    const page = this.pageEpoch;
    const current = ():boolean => this.pageCurrent(page);
    if (!conn || !current()) { return; }
    const id = checkOnly ? this.pendingId : util.generateRandomUUID();
    const operation = checkOnly ? undefined : analytics.begin('agent_settings_action',{operation:'save',section:key});
    this.editing = false; this.savingSection = index; this.saveMessage = '';
    try {
      const status = await updateAgentSettings(settingsRequest(conn,current),this.params.device,this.params.agent,key,id,
        this.snapshot,value,() => {
          this.pending.set(key,id);
          if (this.section === index) this.pendingId = id;
        },current,clock,wait);
      if (!current()) { return; }
      if (status === 'applied') operation?.finish('applied');
      else operation?.finish('failed','rejected');
      this.pending.delete(key);
      if (this.section === index) this.pendingId = '';
      if (status === 'applied') {
        this.reads.delete(key);
        this.previews = this.previews.filter(row => row.section !== key);
        if (this.section === index || this.section < 0) {
          if (this.section === index && !this.fromOverview) this.getUIContext().getPromptAction().showToast({message:this.tr('设置已保存')});
          this.open(index,true);
        } else {
          this.deferredSavedSection = index;
        }
      } else if (this.section === index) { this.fail(this.epoch,status); }
    } catch (e) {
      if ((e as Error).message === 'TIMEOUT') operation?.finish('unconfirmed','timeout');
      else operation?.finish('failed','failed');
      if (current() && this.section === index) {
        if (this.pendingId) { this.saveMessage = '保存结果尚未确认，请刷新以继续检查。'; }
        else { this.fail(this.epoch,(e as Error).message); }
      }
    } finally {
      if (current() && this.savingSection === index) this.savingSection = -1;
    }
  }
  private catalogMember(id:string):CatalogAgent | undefined {
    return this.params.agents?.find(agent => agent.agentId === id);
  }
  private candidate(member:Member):Member | undefined {
    return this.snapshot?.data.value.candidates?.find(row => row.agentId === member.agentId && row.agentVersion === member.agentVersion);
  }
  @Builder
  collaborator(member:Member) {
    Row({space:12}) {
      AgentAvatar({diameter:32,icon:this.catalogMember(member.agentId)?.icon || this.candidate(member)?.icon || '',
        main:member.agentId === 'main' || this.catalogMember(member.agentId)?.kind === 'default' || this.candidate(member)?.kind === 'default'})
      Text(this.candidate(member)?.name?.trim() || this.catalogMember(member.agentId)?.name || this.tr('不可用的 Agent'))
        .fontSize(16).lineHeight(24).fontColor($r('app.color.ink')).layoutWeight(1)
    }.layoutWeight(1)
  }
  private source(model:SettingsModel):string { return model.source === 'custom' ? 'custom' : 'subscription'; }
  private selectModel(model:SettingsModel):void {
    const key = this.modelKey(model);
    if (key !== this.draftModel) { this.thinkingByModel.delete(key); }
    this.draftModel = key; this.draftThinking = this.thinkingByModel.get(key) || ''; this.confirmedModel = true;
  }
  @Builder
  parameters() {
    if (this.parameterModel) {
      ModelThinkingSheet({model:this.parameterModel,initial:this.thinkingByModel.get(this.modelKey(this.parameterModel)) || '',
        allowReset:this.modelKey(this.parameterModel) === this.draftModel,close:() => { this.parametersOpen = false; },
        commit:(level:string) => {
          if (this.parameterModel) {
            this.draftModel = this.modelKey(this.parameterModel); this.draftThinking = level;
            this.thinkingByModel.set(this.draftModel,level); this.confirmedModel = true;
          }
          this.parametersOpen = false;
        }})
    }
  }
  @Builder
  editorAction(label:string,id:string,action:()=>void) {
    Button({type:ButtonType.Capsule,stateEffect:false}) {
      Text(this.tr(label)).fontSize(15.5).lineHeight('22fp').fontWeight(600).padding({left:14,right:14,top:7,bottom:7})
        .fontColor($r('app.color.ink')).opacity(id !== 'settings-edit-save' || this.editValue() ? 1 : 0.45)
        .borderRadius(24).attributeModifier(glassControl)
    }.id(id).enabled(id !== 'settings-edit-save' || !!this.editValue()).constraintSize({minWidth:64,minHeight:48}).padding(0).backgroundColor(Color.Transparent).onClick(action)
  }
  @Builder
  editor() {
    Column() {
      sheetHandle(14)
      Row() {
        Stack({alignContent:Alignment.Start}) {
          if (this.section === 1) { SheetIconButton({label:this.tr('取消'),controlId:'settings-edit-cancel',action:() => { this.editing = false; }}) }
          else { Button(this.tr('取消'),{stateEffect:false}).id('settings-edit-cancel').backgroundColor(Color.Transparent).fontColor($r('app.color.ink')).onClick(() => { this.editing = false; }) }
        }.width(80)
        Text(this.tr(this.section === 1 ? '模型' : '管理协作')).textAlign(TextAlign.Center).layoutWeight(1).fontSize(17).fontWeight(600)
        Stack({alignContent:Alignment.End}) {
          this.editorAction('保存','settings-edit-save',() => this.save(false))
        }.width(80)
      }.width('100%').padding({left:8,right:8}).id('settings-model-heading')
        .parallelGesture(TapGesture().onAction(event => {
          if (this.section === 1 && tapOutsideEditors(this.getUIContext(),event,['settings-edit-cancel','settings-edit-save'])) this.getUIContext().getFocusController().clearFocus();
        }))
      if (this.section === 1) {
        DesktopModelList({models:this.models,activeKey:this.draftModel,initialSource:this.modelSource,
          select:(m:SettingsModel) => this.selectModel(m),
          configure:(m:SettingsModel) => { this.parameterModel = m; this.parametersOpen = true; },
          close:() => { this.editing = false; }}).layoutWeight(1)
      } else {
        Scroll() {
          Column() {
            Text(this.tr('选择要参与协作的 Agent。')).fontSize(14)
            if (!this.snapshot?.data.value.candidates?.length) { Text(this.tr('暂无可选的协作成员')) }
            ForEach(this.snapshot?.data.value.candidates ?? [],(m:Member,index:number) => {
              if (index) { Divider().strokeWidth(0.5).margin({left:60}) }
              Row({space:8}) {
                this.collaborator(m)
                Stack() {
                  if (this.draftMembers.some(v => v.agentId === m.agentId)) {
                    Stack() { Image($r('app.media.device_check')).width(11).height(11).colorFilter(iconTint($r('app.color.primary_action_text'))) }
                      .width(20).height(20).borderRadius(10).backgroundColor($r('app.color.primary_action_surface'))
                  } else { Row().width(20).height(20).border({width:1,radius:10,color:$r('app.color.history_neutral')}) }
                }.width(24).height(24)
              }.width('100%').constraintSize({minHeight:52}).padding({left:16,right:16,top:8,bottom:8})
                .id('collaborator-'+m.agentId).accessibilityRole(AccessibilityRoleType.CHECKBOX).accessibilityChecked(this.draftMembers.some(v => v.agentId === m.agentId)).enabled(this.draftMembers.length < 50 || this.draftMembers.some(v => v.agentId === m.agentId))
                .onClick(() => {
                  this.draftMembers = this.draftMembers.some(v => v.agentId === m.agentId) ?
                    this.draftMembers.filter(v => v.agentId !== m.agentId) : this.draftMembers.concat([m]);
                })
            },(m:Member) => m.agentId)
          }.width('100%').constraintSize({maxWidth:680}).alignItems(HorizontalAlign.Start).padding(16)
        }.layoutWeight(1).width('100%').align(Alignment.Top)
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.surface'))
      .bindSheet($$this.parametersOpen,this.parameters(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        backgroundColor:$r('app.color.surface'),maskColor:$r('app.color.modal_scrim'),onWillAppear:() => this.parameterBars.sheet(this.barContext(),$r('app.color.surface')),onWillDisappear:() => this.parameterBars.hide(),showClose:false,width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:modelThinkingHeight(this.parameterModel,!!this.parameterModel && this.modelKey(this.parameterModel) === this.draftModel),dragBar:false})
  }
  private title():string {
    switch (this.error) {
      case 'SERVER_SETTINGS_UNAVAILABLE': case 'SETTINGS_UNAVAILABLE': return '设置同步尚未开放';
      case 'DESKTOP_SETTINGS_UNSUPPORTED': return '电脑端尚未就绪';
      case 'DEVICE_OFFLINE': case 'CONNECTION_NOT_READY': return '等待电脑连接';
      case 'LOCAL_AUTHORIZATION_REQUIRED': case 'SETTINGS_ACCESS_REVOKED': return '暂时无法连接设置';
      default: return '暂时无法读取';
    }
  }
  private detail():string {
    switch (this.error) {
      case 'EXPIRED': return '内容已过期，请刷新查看。';
      case 'DEVICE_OFFLINE': return '电脑已离线，请连接电脑后重试。';
      case 'CONNECTION_NOT_READY': return '正在连接电脑。请稍后刷新，或返回首页检查连接状态。';
      case 'TIMEOUT': return '读取超时，请确认电脑在线后重试。';
      case 'SERVER_SETTINGS_UNAVAILABLE': case 'SETTINGS_UNAVAILABLE': return '当前服务尚未开放设置同步。你仍可在电脑端查看，服务就绪后再刷新。';
      case 'DESKTOP_SETTINGS_UNSUPPORTED': return '这台电脑尚未启用设置同步。请在电脑端更新并重新连接。';
      case 'CAPABILITY_UNSUPPORTED': return '设置同步暂不可用，请在电脑端查看。';
      case 'LOCAL_AUTHORIZATION_REQUIRED': case 'SETTINGS_ACCESS_REVOKED': return '请确认手机和电脑登录了同一账号，并保持电脑端在线，然后重试。若仍无法连接，请更新电脑端；旧版电脑如有手机授权提示，请先完成确认。';
      case 'LOCAL_ACTION_REQUIRED': case 'LOCAL_CLEANUP_REQUIRED': return '此项设置需要在电脑端查看或处理。';
      case 'SETTINGS_REVISION_CONFLICT': return '设置已在电脑端更新，请刷新后再保存。';
      case 'SETTINGS_CONTENT_TOO_LARGE': return '内容较长，请在电脑端查看。';
      case 'SETTINGS_RATE_LIMITED': return '读取过于频繁，请稍后重试。';
      case 'AGENT_BUSY': case 'SETTINGS_OPERATION_PENDING': return '电脑正在处理其他操作，请稍后重试。';
      default: return '暂时无法读取设置，请稍后重试。';
    }
  }
  private refreshingSavedModel():boolean {
    return this.section === 1 && this.savedOverview && !this.snapshot;
  }
  private previewModel():SettingsModel|undefined {
    const value = this.preview('model')?.snapshot.data.value;
    return this.overviewModels.find(model => model.modelRef === value?.modelRef && model.version === value?.modelVersion);
  }
  private overviewChoice():SettingsModel|undefined {
    const value = this.preview('model')?.snapshot.data.value;
    const fallback = this.refreshingSavedModel() ? undefined : this.catalogMember(this.params.agent)?.defaultInput;
    if (value?.selectionState === 'unconfigured') return undefined;
    return this.previewModel() || this.overviewModels.find(model => model.modelRef === fallback?.modelRef && model.version === fallback?.modelVersion);
  }
  private overviewMembers():Member[]|undefined {
    const value = this.preview('collaboration')?.snapshot.data.value;
    return value?.requiresLocalCleanup ? undefined : value?.selected;
  }
  private subtitle(index:number):string {
    if (index === 0 && this.preview('identity')?.excerpt) return this.preview('identity')!.excerpt;
    if (index === 1) {
      const value = this.preview('model')?.snapshot.data.value;
      if (value?.selectionState === 'unconfigured') return this.tr('尚未配置默认模型');
      const level = this.previewModel() ? value?.thinkingLevel :
        (this.refreshingSavedModel() ? undefined : this.catalogMember(this.params.agent)?.defaultInput?.thinkingLevel);
      if (level && level !== 'off') return this.tr('思考等级')+' · '+this.tr(thinkingLabel(level));
      if (value?.inherited) return this.tr('继承电脑端默认配置');
    }
    return this.tr(settingsHints[index]);
  }
  @Builder
  identityInfo() {
    Column({space:6}) {
      Flex({direction:FlexDirection.Row,alignItems:ItemAlign.Center}) {
        Text(this.params.name).fontSize(19).fontWeight(600).flexShrink(1).fontColor($r('app.color.ink'))
        if (this.params.main) { Text(this.tr('默认')).id('agent-default-badge').flexShrink(0).margin({left:8}).fontSize(11.5).lineHeight('15fp').fontWeight(FontWeight.Medium).padding({left:8,right:8,top:3,bottom:3}).backgroundColor($r('app.color.drawer_canvas')).borderRadius(12) }
      }.width('100%')
      Row({space:6}) {
        if (['online','offline'].includes(this.params.deviceStatus || '')) {
          Circle().width(6).height(6).foregroundColor(this.params.deviceStatus === 'online' ? $r('app.color.history_success') : $r('app.color.profile_tertiary'))
        } else {
          Image($r('app.media.drawer_computer')).width(12).height(12).colorFilter(iconTint($r('app.color.secondary')))
        }
        Text((this.params.deviceName || this.tr('电脑端助手'))+
          (this.params.deviceStatus === 'online' ? ' · '+this.tr('在线') : this.params.deviceStatus === 'offline' ? ' · '+this.tr('离线') : ''))
          .fontSize(12.5).lineHeight('16fp').fontColor($r('app.color.secondary')).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
      }.padding({left:9,right:9,top:4,bottom:4}).borderRadius(14).backgroundColor($r('app.color.drawer_canvas'))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  identity() {
    Column() {
      if (this.isLargeText()) {
        Column({space:12}) {
          AgentAvatar({icon:this.params.icon || '',main:this.params.main,diameter:52}); this.identityInfo()
        }.alignItems(HorizontalAlign.Start)
      } else {
        Row({space:14}) {
          AgentAvatar({icon:this.params.icon || '',main:this.params.main,diameter:52})
          Column() { this.identityInfo() }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%')
      }
    }.id('agent-settings-identity').alignItems(HorizontalAlign.Start).width('100%').padding(16).backgroundColor($r('app.color.surface')).borderRadius(16)
  }
  @Builder
  trailing(index:number) {
    if (index === 1 && this.preview('model')?.snapshot.data.value.selectionState === 'unconfigured' ||
      index === 2 && this.overviewMembers()?.length === 0) {
      Text(this.language === 'en' ? 'Not configured' : '未配置').fontSize(13).fontColor($r('app.color.secondary'))
    } else if (index === 1 && (this.overviewChoice() || (!this.refreshingSavedModel() && this.params.modelLabel))) {
      Row({space:5}) {
        if (this.overviewChoice()) {
          ModelBrandIcon({name:this.overviewChoice()?.displayName || '',provider:this.overviewChoice()?.providerLabel || '',modelId:this.overviewChoice()?.modelId || '',diameter:14})
        }
        Text(this.overviewChoice()?.displayName || this.params.modelLabel || '').fontSize(13).fontWeight(FontWeight.Medium)
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).flexShrink(1)
      }.constraintSize({maxWidth:130}).padding({left:9,right:9,top:5,bottom:5}).borderRadius(16).backgroundColor($r('app.color.drawer_canvas'))
    } else if (index === 2 && this.overviewMembers()?.length) {
      Row({space:6}) {
        Row({space:-6}) {
          ForEach(this.overviewMembers()?.slice(0,3),(member:Member) => {
            AgentAvatar({diameter:22,icon:this.catalogMember(member.agentId)?.icon || member.icon || '',
              main:member.agentId === 'main' || this.catalogMember(member.agentId)?.kind === 'default'})
          },(member:Member) => member.agentId)
        }
        Text(this.overviewMembers()?.length+(this.language === 'en' ? ' selected' : ' 位')).fontSize(13).fontColor($r('app.color.secondary'))
      }
    }
  }
  @Builder
  group(label:string,indices:number[]) {
    Text(this.tr(label)).fontSize(13).lineHeight('17fp').fontWeight(FontWeight.Medium).fontColor($r('app.color.secondary')).margin({left:6})
    Column() {
      ForEach(indices,(index:number,position:number) => {
        if (position) { Divider().strokeWidth(0.5).margin({left:64,right:16}) }
        Column({space:8}) {
          Row({space:12}) {
            Stack() {
              Image(sectionIcons[index]).width(18).height(18).scale({x:1.05,y:1.05}).opacity(0.84)
                .colorFilter(iconTint($r('app.color.ink'))).accessibilityLevel('no')
            }.width(36).height(36).backgroundColor($r('app.color.drawer_canvas')).borderRadius(10)
            Column({space:3}) {
              Text(this.tr(settingsTitles[index])).fontSize(15.5).lineHeight('20fp').fontWeight(FontWeight.Medium)
              if (!this.isLargeText()) {
                Text(this.subtitle(index)).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis}).fontSize(12.5).lineHeight('16fp').fontColor($r('app.color.secondary'))
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            if (!this.isLargeText() && !(this.busy && this.section === index)) { this.trailing(index) }
            if (this.busy && this.section === index) { ActivityIndicator({diameter:16}) }
            else { Image($r('app.media.next')).width(12).height(12).scale({x:1.05,y:1.05})
              .colorFilter(iconTint($r('app.color.profile_tertiary'))).accessibilityLevel('no') }
          }.width('100%')
          if (this.isLargeText()) { Text(this.subtitle(index)).fontSize(14).fontColor($r('app.color.secondary')); this.trailing(index) }
        }.constraintSize({minHeight:62}).alignItems(HorizontalAlign.Start).padding({left:16,right:16,top:13,bottom:13})
          .width('100%').enabled(this.canOpenSection(index)).id('settings-section-'+settingsSections[index]).onClick(() => {
            analytics.record('navigation',{page:'agent_settings_detail',entry:'agent_settings',section:settingsSections[index]});
            this.open(index);
          })
      })
    }.backgroundColor($r('app.color.surface')).borderRadius(16)
  }
  private retryOverview():void {
    if (this.isSaving() || this.busy || !this.pageActive || this.section < 0) return;
    if (this.pendingId) this.save(true);
    else this.open(this.section,this.savedOverview,false);
  }
  private retryDetail():void {
    if (this.busy || !this.pageActive || this.section < 0 || this.savingSection === this.section) return;
    analytics.record('agent_settings_action',{operation:'refresh',section:settingsSections[this.section]});
    this.open(this.section,false,false,true);
  }
  @Builder
  overviewIdentity() {
    Column({space:12}) {
      this.identity()
      if (this.isSaving() || (this.fromOverview && (this.busy || this.savedOverview || this.error || this.saveMessage || this.pendingId))) {
        Column({space:10}) {
          Row({space:10}) {
            if (this.savedOverview && !this.isSaving()) {
              Image($r('app.media.device_check_circle_filled')).width(16.8).height(16.8)
                .colorFilter(iconTint($r('app.color.history_success'))).accessibilityLevel('no')
              Text(this.tr('设置已保存')).id('settings-saved').fontSize(14).lineHeight('20fp').layoutWeight(1)
            } else if (this.isSaving() || this.busy) {
              ActivityIndicator({diameter:16})
              Text(this.tr(this.isSaving() ? '正在等待电脑确认保存…' :
                this.waitingForAccess ? '正在连接电脑上的设置…' : '正在读取设置…')).fontSize(14).lineHeight('20fp').layoutWeight(1)
            } else {
              Image($r('app.media.reply_alert_circle')).width(16.8).height(16.8)
                .colorFilter(iconTint($r('app.color.history_warning'))).accessibilityLevel('no')
              Text(this.tr(this.saveMessage || (this.error ? this.detail() : '保存结果尚未确认，请刷新以继续检查。')))
                .fontSize(14).lineHeight('20fp').layoutWeight(1)
            }
          }.width('100%')
          if (this.savedOverview && this.error && !this.isSaving()) {
            Text(this.tr(this.detail())).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
          }
          if (!this.busy && !this.isSaving() && (this.error || this.saveMessage || this.pendingId)) {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Text(this.tr('重新检查')).fontSize(14).fontWeight(600).fontColor($r('app.color.primary_action_text'))
                .padding({left:14,right:14}).constraintSize({minHeight:36}).borderRadius(30).backgroundColor($r('app.color.primary_action_surface'))
            }.id('settings-overview-retry').padding(0).constraintSize({minHeight:48,minWidth:48}).backgroundColor(Color.Transparent)
              .onClick(() => this.retryOverview())
          }
        }.id('settings-overview-status').alignItems(HorizontalAlign.Start).width('100%')
          .padding({left:16,right:16,top:12,bottom:12}).backgroundColor($r('app.color.surface')).borderRadius(16)
      }
    }.width('100%')
  }
  @Builder
  groups() {
    Column({space:18}) {
      Column({space:8}) { this.group('角色与规则',[0]) }.width('100%').alignItems(HorizontalAlign.Start)
      Column({space:8}) { this.group('基础配置',[1,2]) }.width('100%').alignItems(HorizontalAlign.Start)
      Column({space:8}) { this.group('记忆与画像',[3,4]) }.width('100%').alignItems(HorizontalAlign.Start)
    }.id('agent-settings-groups').width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  content() {
    if (this.savingSection === this.section) {
      Row({space:12}) { ActivityIndicator(); Text(this.tr('正在等待电脑确认保存…')).fontSize(14).layoutWeight(1) }
    }
    if (this.pendingId && !this.isSaving()) {
      Column({space:4}) {
        Text(this.tr(this.saveMessage || '保存结果尚未确认，请刷新以继续检查。')).fontSize(14)
        Button(this.tr('重新检查'),{type:ButtonType.Normal,stateEffect:false}).id('settings-check-write').fontSize(14).fontWeight(500)
          .backgroundColor(Color.Transparent).fontColor($r('app.color.history_active')).constraintSize({minHeight:48})
          .enabled(!this.busy).onClick(() => {
            analytics.record('agent_settings_action',{operation:'refresh',section:settingsSections[this.section]});
            this.save(true);
          })
      }.alignItems(HorizontalAlign.Start)
    }
    if (this.busy) { Row({space:12}) { ActivityIndicator(); Text(this.tr(this.waitingForAccess ? '正在连接电脑上的设置…' : '正在读取设置…')).fontSize(16) } }
    else if (this.error) {
      Stack() {
        Image($r('app.media.drawer_computer')).width(25.2).height(25.2).colorFilter(iconTint($r('app.color.history_neutral')))
      }.width(48).height(48).borderRadius(14).backgroundColor($r('app.color.home_canvas'))
      Text(this.tr(this.title())).fontSize(20).fontWeight(600)
      Text(this.tr(this.detail())).fontSize(15).lineHeight(23).fontColor($r('app.color.history_neutral'))
      Button(this.tr('重新检查'),{type:ButtonType.Normal,stateEffect:false}).id('settings-read-retry').width('100%').constraintSize({minHeight:48})
        .margin({top:8}).borderRadius(12).fontSize(16).fontWeight(600)
        .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
        .enabled(this.savingSection !== this.section).onClick(() => this.retryDetail())
    } else if (this.snapshot) {
      if (this.section === 1) {
        Row({space:16}) {
          Text(this.tr('默认模型')).fontSize(15.5).lineHeight(22).fontWeight(600).layoutWeight(1)
          if (this.snapshot.access.directEditable && this.models.length && !this.pendingId && !this.isSaving()) {
            this.editorAction('更改模型','settings-edit-model',() => this.beginEdit())
          }
        }.width('100%')
        if (this.snapshot.data.value.selectionState === 'available' && this.currentModel()) {
          Row({space:8}) {
            ModelBrandIcon({name:this.currentModel()?.displayName || '',modelId:this.currentModel()?.modelId || '',provider:this.currentModel()?.providerLabel || ''})
            Text(this.currentModel()?.displayName || this.currentModel()?.modelRef).fontSize(22).lineHeight(29).fontWeight(600)
          }
        } else {
          Text(this.tr(this.snapshot.data.value.selectionState === 'available' ? '已配置默认模型，请在电脑端查看详情。' :
            this.snapshot.data.value.selectionState === 'unconfigured' ? '尚未配置默认模型' : '默认模型暂不可用，请在电脑端查看。'))
        }
        if (this.snapshot.data.value.inherited && this.snapshot.data.value.selectionState !== 'unconfigured') { Text(this.tr('继承电脑端默认配置')).fontSize(14).fontColor($r('app.color.history_neutral')) }
        if (this.snapshot.data.value.thinkingLevel) { Text(this.tr('思考等级')+' · '+this.tr(thinkingLabel(this.snapshot.data.value.thinkingLevel!))).fontSize(14).fontColor($r('app.color.history_neutral')) }
        if (this.snapshot.access.directEditable && !this.models.length && !this.pendingId && !this.isSaving()) {
          Text(this.tr('模型信息暂不可用')).fontSize(12.5).fontColor($r('app.color.history_neutral'))
        }
      } else if (this.section === 2) {
        Row({space:16}) {
        Text(this.tr('协作成员')).fontSize(15.5).fontWeight(600).layoutWeight(1)
        if (this.snapshot.access.directEditable && !this.snapshot.data.value.requiresLocalCleanup && !this.pendingId && !this.isSaving()) {
          this.editorAction('管理协作','settings-edit-collaboration',() => this.beginEdit())
        }
        }.width('100%')
        if (!this.snapshot.data.value.selected?.length && !this.snapshot.data.value.requiresLocalCleanup) { Text(this.tr('尚未配置协作 Agent')) }
        ForEach(this.snapshot.data.value.selected ?? [],(member:Member) => {
          Row() { this.collaborator(member) }.width('100%').padding({top:8,bottom:8})
        },(m:Member) => JSON.stringify([m.agentId,m.agentVersion]))
        if (this.snapshot.data.value.requiresLocalCleanup) {
          Row({space:8}) {
            Image($r('app.media.notice_info_circle')).width(18.9).height(18.9)
              .colorFilter(iconTint($r('app.color.secondary'))).accessibilityLevel('no')
            Text(this.snapshot.data.value.selected?.length ?
              (this.language === 'en' ? 'Some collaborators are hidden' : '部分协作成员暂不可见') :
              (this.language === 'en' ? 'Collaborators cannot be shown' : '协作成员暂无法显示')).fontSize(15.5).fontWeight(600)
          }
          Text(this.tr('已配置协作，但部分成员暂不可见。请在电脑端查看完整配置。')).fontSize(14)
        }
      } else if (this.snapshot.data.documentState === 'present') {
        ReplyMarkdown({source:this.snapshot.data.value.text || ''})
      } else { Text(this.tr(this.snapshot.data.documentState === 'missing' ? '电脑端尚未创建此项内容。' : '此项内容为空。')) }
    }
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr(this.section < 0 || this.fromOverview ? '助手设置' : settingsTitles[this.section])).width('100%').textAlign(TextAlign.Center).fontSize(17).fontWeight(FontWeight.Medium)
        ProfileNavigationButton({label:'返回', targetSize:40, action:() => this.back()})
      }.width('100%').height(56).padding(navigationPadding(40))
      Scroll() {
        Column({space:16}) {
          if ((this.section < 0 || this.fromOverview) && this.isWide()) {
            Row({space:20}) {
              Column() { this.overviewIdentity() }.layoutWeight(1)
              Column() { this.groups() }.layoutWeight(1)
            }
              .width('100%').alignItems(VerticalAlign.Top)
          } else if (this.section < 0 || this.fromOverview) { this.overviewIdentity(); this.groups() }
          else {
            Row({space:12}) {
              AgentAvatar({diameter:36,icon:this.params.icon || '',main:this.params.main})
              Column({space:3}) {
                Text(this.params.name).fontSize(17).lineHeight(24).fontWeight(600)
                Text(this.tr(settingsHints[this.section])).fontSize(12.5).lineHeight(17).fontColor($r('app.color.history_neutral'))
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            }.width('100%').padding({left:4,right:4})
            if (this.snapshot?.access.conversationEditable && !this.busy && !this.error) {
              Row({space:10}) {
                Image($r('app.media.drawer_messages')).width(17.85).height(17.85)
                  .colorFilter(iconTint($r('app.color.history_neutral')))
                Text(this.tr('如需修改，请在与这个 Agent 的对话中告诉它你的要求。')).layoutWeight(1)
                  .fontSize(14).lineHeight(20).fontColor($r('app.color.history_neutral'))
              }.id('agent-settings-conversation-hint').width('100%').padding({left:14,right:14,top:12,bottom:12})
                .backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:14})
            }
            Column({space:16}) { this.content() }.alignItems(HorizontalAlign.Start).width('100%').padding(this.busy || this.error ? 24 : 18)
              .borderRadius(this.busy || this.error ? 20 : 16).backgroundColor($r('app.color.surface'))
          }
        }.constraintSize({maxWidth:(this.section < 0 || this.fromOverview) && this.isWide() ? 1080 : 680}).width('100%').padding({left:16,right:16,top:10,bottom:28})
      }.width('100%').layoutWeight(1).align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.drawer_canvas'))
      .bindSheet($$this.editing,this.editor(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        backgroundColor:$r('app.color.surface'),maskColor:$r('app.color.modal_scrim'),onWillAppear:() => this.editorBars.sheet(this.barContext(),$r('app.color.surface')),onWillDisappear:() => this.editorBars.hide(),showClose:false,width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,height:'94%',dragBar:false})
      .onAreaChange((_old:Area,area:Area) => {
        this.viewportWidth = Number(area.width);
      })
  }
}
