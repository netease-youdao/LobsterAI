import type { AgentDirectory,CatalogAgent } from './AgentCatalog';
import { compareRevision } from './ArtifactHistory.ts';
import type { Desktop } from './DesktopCatalog';
import type { UploadedInput } from './InputUpload';
import type { CommandRequest,StopTarget } from './RemoteStop';
import { effectiveSessionModel } from './SessionModelSelection.ts';

interface Features { fileUpload?:boolean; sessionControl?:boolean; textInput?:boolean; modelSelection?:boolean }
interface Limits { maxAttachments?:number; maxTextBytes:number }
export interface InputServerCaps { projectionVersions:number[]; capabilities:string[]; features:Features }
interface Server extends InputServerCaps { enabled:boolean; protocolVersions:number[]; limits:Limits; serverTime:string }
interface Purpose { supported:boolean; available:boolean }
interface Purposes { send_message?:Purpose; create_session?:Purpose }
interface Model { source?:string; inputCapabilities?:ImageFeatures; thinking?:Thinking; modelRef:string; version:string; available:boolean }
interface ImageFeatures { image?:boolean }
interface Thinking { options:string[] }
export class ModelSelectionUnavailable extends Error {}
export class InputVersionConflict extends Error {}
export const inputVersionReason = 'INPUT_VERSION_CONFLICT';
export const inputVersionCode = 47033;
export const inputRetryDelays = [1000,3000,6000,10000];
export const inputSendTimeout = 10000;

export interface InputBaseline {
  session:string;
  device:string;
  version?:string;
  inputVersion?:string;
}

export function inputAdvanced(base:InputBaseline,next?:InputBaseline):boolean {
  if (!next || base.session !== next.session || base.device !== next.device ||
      !base.version || !next.version) return false;
  const input = base.inputVersion ?? '0', updated = next.inputVersion ?? '0';
  if (![base.version,next.version,input,updated].every(value => /^\d+$/.test(value))) return false;
  const controlDiff = compareRevision(next.version,base.version);
  const inputDiff = compareRevision(updated,input);
  return controlDiff >= 0 && inputDiff >= 0 && (controlDiff > 0 || inputDiff > 0);
}

// Compare against the original request even if a newer snapshot arrived during command recovery.
export function submittedInput(pending:PendingText):InputBaseline {
  const body = JSON.parse(pending.body) as Record<string,string>;
  return {session:pending.session,device:pending.device,version:body.expectedControlVersion,
    inputVersion:body.expectedInputVersion};
}
export interface ModelChoice { ref:string; version:string; thinking:string }
export function restoreHomeModel(saved:string, rows:Model[], agent?:CatalogAgent):ModelChoice {
  const inherit:ModelChoice = {ref:'',version:'',thinking:''};
  if (!saved) return inherit;
  let choice:ModelChoice;
  try { choice = JSON.parse(saved) as ModelChoice; } catch { return inherit; }
  if (!choice || typeof choice.ref !== 'string' || typeof choice.version !== 'string') return inherit;
  const model = rows.find(row => row.available && row.modelRef === (choice.ref || agent?.defaultInput?.modelRef) &&
    row.version === (choice.ref ? choice.version : agent?.defaultInput?.modelVersion));
  if (!model) return inherit;
  return {ref:choice.ref,version:choice.ref ? choice.version : '',thinking:model.thinking?.options?.includes(choice.thinking) ? choice.thinking : ''};
}
interface ModelPage { items:Model[] }
export interface HomeSelection { initialPermissionPreset?:string; selected:string; catalog?:AgentDirectory; model?:ModelChoice }
export interface InputCaps { capabilities?:string[]; models?:Model[]; inputSchemaVersions:number[]; features:Features; purposes:Purposes; limits:Limits }
export function detailModelNotice(server?:InputServerCaps,device?:Desktop,input?:InputCaps):string {
  if (server && !server.projectionVersions?.some(v => v >= 2)) return '服务端当前使用 projection 1，暂不支持模型选择。';
  if (server && (!server.features?.modelSelection || !server.capabilities?.includes('input_schema_v2') ||
      !server.capabilities.includes('model_selection_v1'))) return '当前服务端环境尚未开启模型选择能力。';
  if (device && (!device.capabilities.includes('input_schema_v2') || !device.capabilities.includes('model_selection_v1'))) {
    return '当前电脑尚未完成新版输入能力注册，请重启桌面客户端后重试。';
  }
  if (!input) return '模型能力同步失败，点击重试。';
  if (!input.inputSchemaVersions?.includes(2) || !input.features?.modelSelection) return '模型选择能力尚未生效，请刷新后重试。';
  if (!input.purposes?.send_message?.supported) return '当前电脑不支持此处选择模型。';
  if (!input.purposes.send_message.available) return '模型选择暂不可用，请确认电脑在线、Agent 和模型目录已同步。';
  return '';
}

// The picker checks support. Actual submission also requires the purpose to be available now.
export function supportsInputAttachments(server:InputServerCaps,input:InputCaps,device:Desktop):boolean {
  return server.features?.fileUpload === true && input.features?.fileUpload === true &&
    device.capabilities.includes('input_schema_v2') &&
    [server.capabilities,device.capabilities,input.capabilities].every(caps => caps?.includes('input_attachments_v1') === true);
}

interface Preparation {
  preparationId:string; status:string; inputDigest?:string; reason?:string; expiresAt?:string; serverTime?:string
}
const preparationTimeout = '电脑准备输入超时，草稿已保留，请稍后重试。';
const terminalPreparations = ['failed','cancelled','expired','invalidated','bound'];

export function preparationFailure(reason?:string):string {
  switch (reason) {
    case 'AGENT_UNAVAILABLE': return '当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。';
    case 'MODEL_VERSION_CONFLICT':
    case 'MODEL_UNAVAILABLE': return '所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。';
    case 'INPUT_UNSUPPORTED': return '当前模型或输入格式不受支持，请更换模型或移除附件后重试。';
    case 'ASSET_NOT_READY': return '附件尚未准备完成，请确认电脑在线后重试。';
    case 'ASSET_UNAVAILABLE': return '电脑端未能读取或验证附件，请确认电脑在线后重试。';
    case 'ATTACHMENT_INVALID': return '附件格式或内容无法处理，请更换附件后重试。';
    case 'WORKSPACE_UNAVAILABLE': return '电脑上的工作区当前不可用，请回电脑检查后重试。';
    case inputVersionReason: return '会话内容已更新，请刷新后重新发送。';
    case 'PREPARATION_FAILED': return '电脑端准备输入失败，请检查电脑状态后重试。';
    default: return '输入准备失败，请重试。';
  }
}

// Android starts this budget after upload but before the first preparation POST.
// Only a matching live receipt with a positive server TTL can extend it.
async function awaitPreparation(request:CommandRequest,path:string,body:string,id:string,check:()=>void,
  clock:()=>number,wait:(ms:number)=>Promise<void>):Promise<string> {
  const start = clock();
  let deadline = start+30000;
  let first = true;
  while (true) {
    check();
    const remaining = deadline-clock();
    if (remaining<=0) throw new Error(preparationTimeout);
    let timer = -1;
    let raw:string;
    try {
      const expiry = new Promise<string>((_,reject)=>{
        timer = setTimeout(()=>reject(new Error(preparationTimeout)),remaining);
      });
      const response = first ? request(path,body) : request('/api/remote/v1/input-preparations/'+encodeURIComponent(id));
      raw = await Promise.race([response,expiry]);
    } finally { clearTimeout(timer); }
    check();
    const now = clock();
    if (now>=deadline) throw new Error(preparationTimeout);
    const receipt = JSON.parse(raw) as Preparation;
    if (receipt.preparationId!==id) throw new Error('输入准备未完成，草稿已保留');
    if (receipt.status==='ready' && receipt.inputDigest?.trim()) return receipt.inputDigest;
    if (!receipt.status || receipt.status==='ready' || terminalPreparations.includes(receipt.status)) {
      if (receipt.reason === inputVersionReason && terminalPreparations.includes(receipt.status)) {
        throw new InputVersionConflict(preparationFailure(receipt.reason));
      }
      throw new Error(preparationFailure(receipt.reason));
    }
    const ttl = Date.parse(receipt.expiresAt || '')-Date.parse(receipt.serverTime || '');
    if (Number.isFinite(ttl) && ttl>0) deadline = Math.max(deadline,Math.min(start+120000,now+ttl));
    first = false;
    await wait(Math.min(1000,deadline-now));
  }
}

interface SendExecutionTarget { agentId?:string }
export interface SendReceipt { commandId:string; executionTarget?:SendExecutionTarget; deviceId?:string; sessionId?:string; runId?:string; status:string; statusVersion:string; error?:SendError }
interface SendError { code?:number; message?:string; reason?:string }
interface CommandFailure {
  name?:string;
  message?:string;
  code?:number;
  cause?:CommandFailure;
}
export function commandErrorMessage(code:number|undefined,message:string,error?:Error):string {
  switch (code) {
    case 47001: return '电脑当前离线，请上线后重试。';
    case 47002: return '远程控制授权已失效。';
    case 47003: return '电脑当前尚未准备好。';
    case 47004: return '任务仍在运行，请稍后再试。';
    case 47005: return '会话状态已变化，请确认最新内容后再次提交。';
    case 47006: return '命令一致性校验失败，请重新发起操作。';
    case 47007: return '该审批已处理或内容已变化。';
  }
  const detail = typeof message==='string' ? message.trim() : '';
  if (detail==='会话有尚未核对的启动命令') return '任务仍在运行，请稍后再试。';
  // NetworkKit may deliver either a raw BusinessError or a wrapped cause.
  // As on Android, DNS/routing failures take precedence over timeouts and I/O.
  let cause = error as CommandFailure | undefined;
  let timeout = false;
  let network = false;
  for (let depth=0;depth<16;depth++) {
    const value = cause?.code ?? (depth===0 ? code : undefined);
    const diagnostic = (cause?.name || '')+' '+(cause?.message || '')+' '+(depth===0 ? detail : '');
    if (value===2300005 || value===2300006 ||
      /UnknownHost|NoRouteToHost|no route to host|resolve (?:the )?(?:host|proxy)|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network is unreachable/i.test(diagnostic)) {
      return '网络不可用，请检查网络连接。';
    }
    if (value===2300028 || /timeout|timed out|ETIMEDOUT/i.test(diagnostic)) timeout = true;
    if (value!==undefined && value>=2300000 && value<2301000 ||
      /IOException|socket|\bECONN|connection (?:failed|refused|reset)|failed to connect|network (?:request|error)|TLS |SSL /i.test(diagnostic) ||
      /https?:\/\/|wss?:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[a-f0-9:]+\]:\d+|\bhost(?:name)?[=: ]/i.test(diagnostic) ||
      (code===undefined || code===0) && /\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(diagnostic)) network = true;
    if (!cause?.cause || cause.cause===cause) break;
    cause = cause.cause;
  }
  if (timeout) return '请求超时，请稍后重试。';
  if (network) return '网络请求失败，请稍后重试。';
  return detail && detail!=='UNKNOWN' && detail!=='CONNECTION_NOT_READY' ? detail : '远程操作失败，请稍后重试。';
}
export interface AttachmentSubmission {
  ids:string[]; labels:string[]; images:boolean; draftId:string; upload:()=>Promise<UploadedInput[]>
}
export interface PendingText {
  // Only newly staged commands have a retry budget. Older records are lookup-only.
  delivery?:'unconfirmed'|'confirmed'|'retried';
  baselineOrdinal?:string; previousRun?:string; attachmentIds?:string[]; attachmentLabels?:string[];
  agentId?:string; agentName?:string; id:string; body:string; draft:string; session:string; device:string; expires:number
}

// The pending command already binds its submitted attachment IDs across recovery.
// Only its receipt or projected user message can consume those IDs.
export function confirmedDraftIds(pending:PendingText,commandId:string,status:string,messageVisible:boolean = false):string[] {
  if (pending.id !== commandId || status === 'expired' || status === 'rejected') return [];
  return messageVisible || ['accepted','received','applied'].includes(status) ? pending.attachmentIds || [] : [];
}

export function canCreate(device?:Desktop):boolean {
  return !!device && device.protocolVersion === 1 && device.connectionStatus === 'online' && !device.connectionBlockReason &&
    device.remoteEnabled && device.grant?.status === 'active' && device.grant.permissions.includes('sessions:read') &&
    device.grant.permissions.includes('sessions:control') && device.capabilities.includes('session.create');
}

export function canContinue(target:StopTarget,device?:Desktop):boolean {
  return !!device && device.deviceId === target.device && device.protocolVersion === 1 && device.remoteEnabled &&
    device.connectionStatus === 'online' && !device.connectionBlockReason && device.grant?.status === 'active' &&
    device.grant.permissions.includes('sessions:control') && device.capabilities.includes('session.continue') &&
    /^\d+$/.test(target.version ?? '') && (!target.status && !target.run ||
      ['succeeded','failed','cancelled','interrupted'].includes(target.status));
}

export function parseSend(raw:string,pending:PendingText):SendReceipt {
  const receipt = JSON.parse(raw) as SendReceipt;
  if (receipt.commandId !== pending.id || (pending.session ? receipt.sessionId !== pending.session : receipt.sessionId != null && (typeof receipt.sessionId !== 'string' || !receipt.sessionId.trim())) || receipt.deviceId && receipt.deviceId !== pending.device ||
    !receipt.statusVersion || !['queued','accepted','received','claimed','applying','reconciling','applied','rejected','expired'].includes(receipt.status)) {
    throw new Error('发送回执与当前消息不匹配');
  }
  return receipt;
}

export async function prepareText(request:CommandRequest,target:StopTarget,device:Desktop,draft:string,
  uuid:()=>string,current:()=>boolean,clock:()=>number,wait:(ms:number)=>Promise<void>,home?:HomeSelection,files?:AttachmentSubmission,detailModel?:ModelChoice,
  preparing?:(status:string)=>void):Promise<PendingText> {
  const check = ():void => { if (!current()) { throw new Error('会话已切换，草稿已保留。'); } };
  check();
  if (home ? !canCreate(device) || target.device !== device.deviceId || !!target.session : !canContinue(target,device)) { throw new Error('当前会话暂不可控制'); }
  const text = draft.trim();
  if (!text && !files?.ids.length) { throw new Error('请输入消息'); }
  const server = JSON.parse(await request('/api/remote/v1/capabilities')) as Server;
  const started = clock();
  const serverTime = Date.parse(server.serverTime);
  const projection = server.projectionVersions ?? [];
  const names = server.capabilities ?? [];
  if (home?.initialPermissionPreset && (!names.includes('session.create_permission_preset') ||
    !device.capabilities.includes('session.create_permission_preset'))) throw new Error('当前会话暂不可控制');
  const supported = projection.includes(4) && names.includes('reply_content_v1') ||
    projection.includes(5) && names.includes('question_response_v1') ||
    projection.includes(6) && ['task_credits_v1','reply_content_v1','question_response_v1'].every(n=>names.includes(n));
  if (!server.enabled || !server.protocolVersions?.includes(1) || !supported || !server.features?.sessionControl ||
    !server.features.textInput || !(server.limits?.maxTextBytes > 0)) { throw new Error('当前服务不支持文字续聊'); }
  if (!Number.isFinite(serverTime)) { throw new Error('服务器时间尚未同步，请稍后重试'); }
  const root = '/api/remote/v1/devices/'+encodeURIComponent(target.device);
  let input:InputCaps | undefined;
  if (device.capabilities.includes('input_schema_v2')) {
    check();
    input = JSON.parse(await request(root+'/input-capabilities')) as InputCaps;
  }
  const purpose = home ? 'create_session' : 'send_message';
  const supportedPurpose = home ? input?.purposes?.create_session : input?.purposes?.send_message;
  const v2 = input?.inputSchemaVersions?.includes(2) && input.features?.textInput && input.features.modelSelection &&
    supportedPurpose?.supported && supportedPurpose.available;
  if (files && (!v2 || !input || !supportsInputAttachments(server,input,device))) {
    throw new Error('当前环境尚未开启附件上传，请保留附件稍后重试。');
  }
  if (files && files.ids.length > (input?.limits.maxAttachments ?? 0)) { throw new Error('附件数量超过当前电脑允许的上限。'); }
  const explicit = home?.model?.ref ? home.model : !home && detailModel?.ref ? detailModel : undefined;
  if (!home && explicit) {
    if (!v2) { throw new Error('当前电脑仅支持旧版文本输入，无法使用所选模型配置。'); }
    check();
    const catalog = JSON.parse(await request(root+'/models')) as ModelPage;
    const model = catalog.items.find(m => m.available && m.modelRef === explicit.ref && m.version === explicit.version);
    if (!model) { throw new ModelSelectionUnavailable('模型列表已更新，草稿已保留，请重新选择模型后发送。'); }
    if (explicit.thinking && !model.thinking?.options.includes(explicit.thinking)) { throw new ModelSelectionUnavailable('思考档位已更新，草稿已保留，请重新选择后发送。'); }
    if (files?.images && !model.inputCapabilities?.image) { throw new Error('当前模型不支持图片输入，请移除图片。'); }
  } else if (files?.images && !home && target.modelRef) {
    const catalog = JSON.parse(await request(root+'/models')) as ModelPage;
    const model = effectiveSessionModel(target,catalog.items);
    if (model && !model.inputCapabilities?.image) { throw new Error('当前模型不支持图片输入，请移除图片。'); }
  }
  let agent:CatalogAgent | undefined;
  if (home) {
    const id = home.selected || home.catalog?.defaultAgentId || 'main';
    const selectionEnabled = ['session_agent_v1','agent_catalog_v1','agent_selection_v1'].every(n =>
      names.includes(n) && device.capabilities.includes(n));
    if (selectionEnabled && home.catalog?.syncStatus === 'ready') { agent = home.catalog.items.find(a => a.agentId === id); }
    if ((v2 || id !== 'main') && !agent) {
      if (!selectionEnabled) throw new Error('Agent 选择能力暂不可用，请刷新后重试。');
      if (home.catalog?.syncStatus === 'ready') throw new Error('电脑尚未同步所选 Agent 的新建任务配置。请在电脑端确认该 Agent 可用并完成同步后重试。');
      throw new Error('Agent 目录尚未同步完成，请稍后重试。');
    }
    if (agent && (!agent.version || !agent.enabled || !agent.workspaceAvailable || !agent.defaultWorkspaceId)) {
      throw new Error('所选 Agent 当前不可用于新任务。');
    }
    if (v2) {
      check();
      let models = input?.models ?? [];
      try { models = (JSON.parse(await request(root+'/models')) as ModelPage).items; } catch { check(); }
      const ref = home.model?.ref || agent?.defaultInput?.modelRef;
      const version = home.model?.ref ? home.model.version : agent?.defaultInput?.modelVersion;
      const model = models?.find(m => m.available && m.modelRef === ref && m.version === version);
      if (!model) { throw new Error(home.model?.ref ? '所选模型不可用，请重新选择。' : '当前 Agent 没有可用的默认模型，请先选择一个模型。'); }
      if (files?.images && !model.inputCapabilities?.image) { throw new Error('当前模型不支持图片输入，请移除图片。'); }
      if (home.model?.thinking && !model.thinking?.options.includes(home.model.thinking)) { throw new Error('思考等级已更新，请重新选择。'); }
    } else if (home.model?.ref || home.model?.thinking) {
      throw new Error('当前电脑仅支持旧版文本输入，无法使用所选模型配置。');
    }
  }
  const limit = v2 ? input!.limits?.maxTextBytes : server.limits.maxTextBytes;
  // Encode once per submit, counting UTF-8 bytes rather than UTF-16 code units.
  const bytes = encodeURIComponent(text).replace(/%[0-9A-F]{2}/g,'x').length;
  if (!(limit > 0) || bytes > limit) { throw new Error('输入内容过长，请精简后重试。'); }
  let digest = '';
  let prepId = '';
  if (v2) {
    check();
    prepId = uuid();
    const uploaded:UploadedInput[] = files ? await files.upload() : [];
    check();
    const body = JSON.stringify({preparationId:prepId,inputSchemaVersion:2,purpose,draftId:files?.draftId || uuid(),
      sessionId:home ? undefined : target.session,expectedControlVersion:home ? undefined : target.version,
      expectedInputVersion:home ? undefined : target.inputVersion || '0',
      input:{text,agent:home && agent ? {agentId:agent.agentId,expectedVersion:agent.version} : undefined,
        model:explicit ? {mode:'selected',modelRef:explicit.ref,expectedVersion:explicit.version} :
          {mode:home ? 'inherit_agent' : 'keep_session'},options:{thinkingLevel:explicit?.thinking || undefined},attachments:uploaded}});
    preparing?.(home ? '正在创建会话…' : '正在准备输入');
    digest = await awaitPreparation(request,root+'/input-preparations',body,prepId,check,clock,wait);
  }
  check();
  const id = uuid();
  const expires = serverTime+clock()-started+55000;
  const base = {commandId:id,type:purpose,initialPermissionPreset:home?.initialPermissionPreset || undefined,deviceId:target.device,sessionId:home ? undefined : target.session,
    expectedControlVersion:home ? undefined : target.version,expiresAt:new Date(expires).toISOString()};
  const body = v2 ? JSON.stringify({...base,inputSchemaVersion:2,expectedInputVersion:home ? undefined : target.inputVersion || '0',
    payload:{inputPreparationId:prepId,inputDigest:digest}}) : JSON.stringify({...base,payload:{text,agentId:agent?.agentId,expectedAgentVersion:agent?.version}});
  return {delivery:'unconfirmed',attachmentIds:files?.ids,attachmentLabels:files?.labels,agentId:agent?.agentId,agentName:agent?.name,id,session:target.session,device:target.device,draft,body,expires};
}
