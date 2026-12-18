export interface SettingsBinding { id:string; version:string; accountEpoch:string }
interface SectionAccess { readable:boolean; readReason?:string; conversationEditable?:boolean; directEditable?:boolean }
interface SettingsAccess {
  schemaVersion:number; deviceId:string; agentId:string; supported:boolean; online:boolean;
  serverTime:string; binding:SettingsBinding; sections:Record<string,SectionAccess>
}
export interface Member { kind?:string; agentId:string; agentVersion:string; name?:string; icon?:string }
export interface SettingsValue {
  text?:string; selectionState?:string; thinkingLevel?:string; inherited?:boolean;
  selected?:Member[]; candidates?:Member[]; requiresLocalCleanup?:boolean; modelRef?:string; modelVersion?:string
}
export interface SettingsResult { value:SettingsValue; revision:string; readAt?:string; documentState?:string; expiresAt?:string }
interface Operation {
  operationId:string; type:string; section:string; status:string; pollAfterMs?:number; result?:SettingsResult;
  error?:OperationError; resultExpired?:boolean; resultUnavailableReason?:string
}
interface OperationError { reason?:string }
interface Capabilities { capabilities:string[] }
export interface SettingsSnapshot { data:SettingsResult; binding:SettingsBinding; deadline:number; access:SectionAccess }
export type SettingsRequest = (path:string,body?:string) => Promise<string>;
export const settingsSections = ['identity','model','collaboration','memory','userProfile'];
export const settingsTitles = ['助手身份','默认模型','协作成员','助手记忆','关于你'];
export const settingsHints = ['查看定位、做事方式与输出风格','新建对话时默认使用','允许参与协作的其他助手','助手在长期协作中记住的内容','你的身份背景与偏好设置'];
export function sameBinding(a:SettingsBinding,b:SettingsBinding):boolean {
  return a.id === b.id && a.version === b.version && a.accountEpoch === b.accountEpoch;
}
export async function settingsCapabilities(request:SettingsRequest,device:string,agent:string):Promise<SettingsAccess> {
  const supported = JSON.parse(await request('/api/remote/v1/capabilities')) as Capabilities;
  if (!supported.capabilities?.includes('agent_settings_v1')) { throw new Error('SERVER_SETTINGS_UNAVAILABLE'); }
  const path = '/api/remote/v1/devices/'+encodeURIComponent(device)+'/agents/'+encodeURIComponent(agent);
  const data = JSON.parse(await request(path+'/settings-capabilities')) as SettingsAccess;
  if (data.schemaVersion !== 1 || data.deviceId !== device || data.agentId !== agent) { throw new Error('CONNECTION_NOT_READY'); }
  if (!data.supported) { throw new Error('DESKTOP_SETTINGS_UNSUPPORTED'); }
  if (!data.online) { throw new Error('DEVICE_OFFLINE'); }
  return data;
}
export async function settingsAccess(request:SettingsRequest,device:string,agent:string,section:string):Promise<SettingsAccess> {
  const data = await settingsCapabilities(request,device,agent);
  const acl = data.sections?.[section];
  if (!acl?.readable || !data.binding?.id || !data.binding.version || !data.binding.accountEpoch) {
    throw new Error(acl?.readReason || 'LOCAL_AUTHORIZATION_REQUIRED');
  }
  return data;
}
function validMembers(items?:Member[]):boolean {
  if (!Array.isArray(items)) { return false; }
  const seen = new Set<string>();
  return items.every(row => {
    if (!row?.agentId?.trim() || !row.agentVersion?.trim() || seen.has(row.agentId)) { return false; }
    seen.add(row.agentId); return true;
  });
}
function validResult(section:string,data:SettingsResult):boolean {
  if (!data?.revision || !data.value) { return false; }
  if (section === 'model') { return ['available','unconfigured','unavailable'].includes(data.value.selectionState ?? ''); }
  if (section === 'collaboration') { return validMembers(data.value.selected) && validMembers(data.value.candidates); }
  return ['missing','present','empty'].includes(data.documentState ?? '') && Number.isFinite(Date.parse(data.readAt ?? '')) &&
    typeof data.value.text === 'string' && (data.documentState === 'present') === !!data.value.text.length;
}
export async function readAgentSettings(request:SettingsRequest,device:string,agent:string,section:string,id:string,
  current:() => boolean,clock:() => number,wait:(ms:number) => Promise<void>,waiting?:(value:boolean) => void):Promise<SettingsSnapshot> {
  const start = clock();
  const check = ():void => {
    if (!current()) { throw new Error('CONNECTION_NOT_READY'); }
    if (clock()-start >= 65000) { throw new Error('TIMEOUT'); }
  };
  const delays = [1000,2000,3000,5000,8000];
  let caps:SettingsAccess;
  for (let attempt=0;;attempt++) {
    check();
    try { caps = await settingsAccess(request,device,agent,section); waiting?.(false); break; }
    catch (e) {
      if (attempt === delays.length || !['LOCAL_AUTHORIZATION_REQUIRED','SETTINGS_ACCESS_REVOKED','CONNECTION_NOT_READY'].includes((e as Error).message)) { throw e as Error; }
      waiting?.(true);
      await wait(delays[attempt]);
    }
  }
  check();
  const received = clock();
  const now = Date.parse(caps.serverTime);
  if (!Number.isFinite(now)) { throw new Error('CONNECTION_NOT_READY'); }
  const binding = caps.binding;
  const body = JSON.stringify({schemaVersion:1,operationId:id,type:'read',section,bindingId:binding.id,bindingVersion:binding.version,
    accountEpoch:binding.accountEpoch,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString()});
  const path = '/api/remote/v1/devices/'+encodeURIComponent(device)+'/agents/'+encodeURIComponent(agent);
  let op = JSON.parse(await request(path+'/settings-operations',body)) as Operation;
  while (true) {
    check();
    if (op.operationId !== id || op.type !== 'read' || op.section !== section) { throw new Error('INVALID_RESULT'); }
    if (op.status === 'succeeded') {
      if (op.resultExpired) { throw new Error('EXPIRED'); }
      if (!op.result || !validResult(section,op.result)) { throw new Error(op.resultUnavailableReason || 'INVALID_RESULT'); }
      const expiry = op.result.expiresAt ? Date.parse(op.result.expiresAt)-now+received : clock()+300000;
      const deadline = Math.min(expiry,clock()+300000);
      const latest = await settingsAccess(request,device,agent,section);
      check();
      if (!sameBinding(latest.binding,binding)) { throw new Error('SETTINGS_ACCESS_REVOKED'); }
      if (!Number.isFinite(deadline) || deadline <= clock()) { throw new Error('EXPIRED'); }
      return {data:op.result,binding,deadline,access:latest.sections[section]};
    }
    if (!['accepted','claimed','applying','reconciling'].includes(op.status)) { throw new Error(op.error?.reason || 'UNKNOWN'); }
    await wait(Math.min(5000,Math.max(1500,op.pollAfterMs || 1500))); check();
    op = JSON.parse(await request('/api/remote/v1/agent-settings-operations/'+encodeURIComponent(id))) as Operation;
  }
}

export interface SettingsModel { modelId?:string; modelRef:string; version:string; displayName?:string; source:string; available:boolean;
  providerLabel?:string; unavailableReason?:string; thinking?:ThinkingOptions }
interface ThinkingOptions { options:string[]; default?:string }
interface ModelsResponse { items:SettingsModel[] }
export function subscriptionLocked(model:SettingsModel):boolean {
  return !model.available && model.source === 'subscription' && model.unavailableReason === 'PERMISSION_DENIED';
}
export async function settingsModels(request:SettingsRequest,device:string):Promise<SettingsModel[]> {
  const data = JSON.parse(await request('/api/remote/v1/devices/'+encodeURIComponent(device)+'/models')) as ModelsResponse;
  if (!Array.isArray(data.items)) { throw new Error('INVALID_RESULT'); }
  return selectableModels(data.items);
}
export function selectableModels(items?:SettingsModel[]):SettingsModel[] {
  if (!Array.isArray(items)) return [];
  return items.filter(m => m?.modelRef && m.version && (m.available === true || subscriptionLocked(m)));
}
export interface SettingsEdit { modelRef?:string; modelVersion?:string; thinkingLevel?:string|null; selected?:Member[] }
interface WriteReceipt { operationId:string; type:string; section:string; status:string; pollAfterMs?:number; result?:WriteEffect; error?:OperationError }
interface WriteEffect { effect:string }
export async function updateAgentSettings(request:SettingsRequest,device:string,agent:string,section:string,id:string,
  snapshot:SettingsSnapshot | undefined,value:SettingsEdit | undefined,pending:() => void,current:() => boolean,
  clock:() => number,wait:(ms:number) => Promise<void>):Promise<string> {
  const start = clock();
  const check = ():void => {
    if (!current()) { throw new Error('CONNECTION_NOT_READY'); }
    if (clock()-start >= 65000) { throw new Error('TIMEOUT'); }
  };
  if (!['model','collaboration'].includes(section)) { throw new Error('SETTINGS_ACCESS_REVOKED'); }
  let op:WriteReceipt | undefined;
  if (value) {
    check();
    const caps = await settingsAccess(request,device,agent,section);
    check();
    if (!snapshot || !caps.sections[section].directEditable || !sameBinding(snapshot.binding,caps.binding)) { throw new Error('SETTINGS_ACCESS_REVOKED'); }
    if (snapshot.deadline <= clock()) { throw new Error('EXPIRED'); }
    const now = Date.parse(caps.serverTime);
    if (!Number.isFinite(now)) { throw new Error('CONNECTION_NOT_READY'); }
    const body = JSON.stringify({schemaVersion:1,type:'update',section,operationId:id,bindingId:caps.binding.id,
      bindingVersion:caps.binding.version,accountEpoch:caps.binding.accountEpoch,expectedRevision:snapshot.data.revision,
      value,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60000).toISOString()});
    pending();
    try {
      op = JSON.parse(await request('/api/remote/v1/devices/'+encodeURIComponent(device)+'/agents/'+encodeURIComponent(agent)+'/settings-operations',body)) as WriteReceipt;
    } catch (e) {
      if (e instanceof SettingsRejected) { return e.message; }
      // The desktop may have accepted the update even though its acknowledgement was lost.
    }
  }
  while (true) {
    check();
    if (!op) { op = JSON.parse(await request('/api/remote/v1/agent-settings-operations/'+encodeURIComponent(id))) as WriteReceipt; }
    check();
    if (op.operationId !== id || op.section !== section || op.type !== 'update') { throw new Error('INVALID_RESULT'); }
    if (op.status === 'applied' && op.result?.effect === 'future_safe_boundary') { return 'applied'; }
    if (['rejected','expired','conflict','failed'].includes(op.status)) { return op.error?.reason || 'UNKNOWN'; }
    if (!['accepted','claimed','applying','reconciling'].includes(op.status)) { throw new Error('INVALID_RESULT'); }
    await wait(Math.min(5000,Math.max(1500,op.pollAfterMs || 1500))); op = undefined;
  }
}
export class SettingsRejected extends Error {
  code:number;
  httpStatus:number;
  constructor(message:string,code:number = 0,httpStatus:number = 0) { super(message); this.code = code; this.httpStatus = httpStatus; }
}
export function thinkingLabel(level:string):string {
  const labels:Record<string,string> = {off:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最大'};
  return labels[level] ?? level;
}
