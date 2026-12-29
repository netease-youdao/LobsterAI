// Schedule access is independent from session control and from previously published results.
import type { CatalogAgent } from './AgentCatalog';
import type { SettingsModel, SettingsRequest } from './AgentSettings';

interface SyncTarget { version:number; dataSpaceId:string; dataGeneration:string }
interface ScheduleFeatures { textInput?:boolean; sessionControl?:boolean }
interface Discovery { capabilities?:string[]; syncTarget?:SyncTarget; features?:ScheduleFeatures }
export interface ScheduleSupport { plans:boolean; results:boolean; follow:boolean }
export interface ScheduleBinding { bindingId:string; bindingVersion:string; accountEpoch:string; mode:string }
export interface ScheduleAccess {
  supported:boolean; online:boolean; reason?:string; timeZone:string; serverTime:string;
  binding?:ScheduleBinding; actions:string[]
}
export interface ScheduleRule { kind:string; at?:string; everyMs?:number; anchorMs?:number; expr?:string; tz?:string }
interface ScheduleAgent { agentId:string; version:string; defaultWorkspaceId:string }
interface ScheduleModel { mode:string; modelRef?:string; expectedVersion?:string }
interface PlanPatch { name?:string; message?:string; schedule?:ScheduleRule; model?:ScheduleModel }
interface PlanInput extends PlanPatch { agent:ScheduleAgent; enabled:boolean }
export interface DesktopPlan {
  scheduleId:string; revision:string; activityRevision?:string; name:string; message?:string;
  schedule?:ScheduleRule; enabled:boolean; timeZone:string; scheduleState:string; allowedActions:string[];
  agent?:ScheduleAgent; agentLabel?:string; workspaceLabel?:string; modelLabel?:string; model?:ScheduleModel;
  nextRunAt?:string; lastRunAt?:string; lastStatus?:string; lastDeliveryFailed?:boolean; runningRunId?:string;
  readOnlyReason?:string
}
export interface HistoryReference { id:string; sourceId:string; revision:string }
export interface DesktopRun {
  runId:string; startedAt:string; status:string; durationMs?:number; deliveryStatus?:string; historyRef?:HistoryReference
}
export interface DesktopResult {
  id:string; kind:string; revision:string; title:string; question:string; answer:string; status:string; occurredAt:string;
  partial:boolean; deliveryFailed:boolean; canFollowUp?:boolean; sessionId?:string
}
export interface SchedulePage<T> { items:T[]; nextCursor?:string }
export interface PlanIntent {
  type:string; scheduleId?:string; expectedRevision?:string; expectedActivityRevision?:string;
  expectedRunId?:string; enabled?:boolean; confirmDelete?:boolean; patch?:PlanPatch; value?:PlanInput
}
export interface ScheduleOperation extends PlanIntent {
  stateFilter?:string; cursor?:string; intent?:PlanIntent; previewId?:string
}
export interface SchedulePreview {
  previewId:string; validUntil:string; schedule:ScheduleRule; timeZone:string; enabled:boolean;
  nextRunTimes:string[]; agentLabel?:string; modelLabel?:string; workspaceLabel?:string
}
interface ReceiptError { code:number }
interface Receipt {
  operationId:string; status:string; statusVersion:string; retryAfterMs?:number; result?:Object; error?:ReceiptError
}
export interface PendingOperation { id:string; issuedAt:number; type:string; scheduleId?:string }
export interface ScheduleJournal {
  save:(value:PendingOperation)=>Promise<void>; clear:(id:string)=>Promise<void>
}
export class ScheduleFailure extends Error {
  code:number;
  constructor(code:number) { super('Schedule unavailable'); this.code = code; }
}

export const scheduleBase = '/api/remote/v1/';
const reads:string[] = ['list','get','runs','preview'];

function header(headers:Record<string,string>,key:string):string {
  const match = Object.keys(headers).find(name => name.toLowerCase() === key.toLowerCase());
  return match ? headers[match] : '';
}

export function registeredScheduleClient(origin:string,owner:string,account:string | undefined,headers:Record<string,string>):boolean {
  return origin.startsWith('https://') && !!owner && !!account && !!header(headers,'Authorization').trim() &&
    !!header(headers,'X-Remote-Device-Credential').trim() &&
    /^[\w-]{1,64}$/.test(header(headers,'X-Remote-Data-Space-Id')) &&
    /^[1-9]\d{0,18}$/.test(header(headers,'X-Remote-Data-Generation'));
}

export function scheduleSupport(raw:string,headers:Record<string,string>):ScheduleSupport {
  const source = JSON.parse(raw) as Discovery;
  const match = source.syncTarget?.version === 1 && source.capabilities?.includes('sync_target_v1') &&
    source.syncTarget.dataGeneration === header(headers,'X-Remote-Data-Generation') &&
    source.syncTarget.dataSpaceId === header(headers,'X-Remote-Data-Space-Id');
  const caps = match && Array.isArray(source.capabilities) ? source.capabilities : [];
  const results = caps.includes('automation_history_read_v1');
  return {plans:caps.includes('desktop_schedules_v1'),results,follow:results && caps.includes('automation_follow_up_v1') &&
    source.features?.textInput === true && source.features.sessionControl === true};
}

export function schedulePath(device:string):string {
  if (!device || !/^[A-Za-z0-9_-]+$/.test(device)) throw new ScheduleFailure(47019);
  return scheduleBase+'devices/'+encodeURIComponent(device)+'/desktop-schedules';
}

export function canSchedule(access:ScheduleAccess | undefined,type:string,control:boolean,plan?:DesktopPlan):boolean {
  if (!access?.binding?.bindingId || !access.binding.bindingVersion || !access.binding.accountEpoch ||
    !Number.isFinite(Date.parse(access.serverTime)) || !access.online || !access.supported || !Array.isArray(access.actions) ||
    !['view','manage'].includes(access.binding.mode)) return false;
  const op = ['pause','resume'].includes(type) ? 'setEnabled' : type;
  if (!access.actions.includes(op) || (plan && !plan.allowedActions?.includes(type))) return false;
  if (['list','get','runs'].includes(op)) return true;
  if (!control || access.binding.mode !== 'manage') return false;
  if (['resume','create','update','runNow'].includes(type) && !access.actions.includes('preview')) return false;
  if (plan && (type === 'pause' && !plan.enabled || type === 'resume' && plan.enabled ||
    type === 'stopRun' && !plan.runningRunId || ['delete','runNow'].includes(type) && !plan.activityRevision)) return false;
  if (plan && plan.runningRunId && ['delete','update','runNow'].includes(type)) return false;
  return true;
}

export function planAction(plan:DesktopPlan,action:string):PlanIntent {
  const result:PlanIntent = {type:action,scheduleId:plan.scheduleId,expectedRevision:plan.revision};
  if (action === 'pause' || action === 'resume') {
    result.type = 'setEnabled'; result.enabled = action === 'resume';
  } else if (action === 'delete' || action === 'runNow') {
    if (!plan.activityRevision || plan.runningRunId) throw new ScheduleFailure(47302);
    result.expectedActivityRevision = plan.activityRevision;
    if (action === 'delete') result.confirmDelete = true;
  } else if (action === 'stopRun') {
    if (!plan.runningRunId) throw new ScheduleFailure(47302);
    result.expectedRunId = plan.runningRunId;
  } else throw new ScheduleFailure(47019);
  return result;
}

export function absoluteTime(raw:string):number {
  // Require an explicit offset, including in repeated hours. Reject Date.parse's February rollovers.
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(raw)) throw new ScheduleFailure(47019);
  const at = Date.parse(raw);
  if (!Number.isFinite(at) || Number(raw.slice(11,13)) > 23 ||
    new Date(raw.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10) !== raw.slice(0,10)) throw new ScheduleFailure(47019);
  return at;
}

export function desktopRule(kind:string,expression:string,zone:string,date:string,minutes:string,now:number):ScheduleRule {
  if (kind === 'cron') {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5 || !zone) throw new ScheduleFailure(47019);
    return {kind,expr:fields.join(' '),tz:zone};
  }
  const at = absoluteTime(date.trim());
  if (kind === 'at' && at > now) return {kind,at:new Date(at).toISOString()};
  const amount = Number(minutes);
  if (kind === 'every' && Number.isInteger(amount) && amount >= 1 && amount <= 525600)
    return {kind,everyMs:amount*60000,anchorMs:at};
  throw new ScheduleFailure(47019);
}

export function scheduleIntent(original:DesktopPlan | undefined,name:string,message:string,enabled:boolean,
  agent:CatalogAgent | undefined,model:SettingsModel | undefined,rule:ScheduleRule | undefined):PlanIntent {
  const title = name.trim();
  if (!title || Array.from(title).length > 100 || !message.trim() ||
    encodeURIComponent(message).replace(/%[0-9A-F]{2}/g,'x').length > 16384) throw new ScheduleFailure(47019);
  if (model && !model.available) throw new ScheduleFailure(47042);
  const selected:ScheduleModel = model ? {mode:'selected',modelRef:model.modelRef,expectedVersion:model.version} : {mode:'inherit'};
  if (original) {
    const patch:PlanPatch = {};
    if (original.name !== title) patch.name = title;
    if (original.message !== message) patch.message = message;
    if (rule) patch.schedule = rule;
    if (original.model?.modelRef !== model?.modelRef) patch.model = selected;
    if (!Object.keys(patch).length) throw new ScheduleFailure(47019);
    return {type:'update',scheduleId:original.scheduleId,expectedRevision:original.revision,patch};
  }
  if (!agent?.enabled || !agent.workspaceAvailable || !agent.defaultWorkspaceId || !rule) throw new ScheduleFailure(47029);
  return {type:'create',value:{name:title,message,enabled,schedule:rule,model:selected,
    agent:{agentId:agent.agentId,version:agent.version,defaultWorkspaceId:agent.defaultWorkspaceId}}};
}

export function checkedPreview(intent:PlanIntent,preview:SchedulePreview,now:number,original?:DesktopPlan):SchedulePreview {
  if (!preview?.previewId || !(Date.parse(preview.validUntil) > now) || !preview.schedule ||
    !Array.isArray(preview.nextRunTimes) || preview.nextRunTimes.length > 3 ||
    preview.nextRunTimes.some(at => !(Date.parse(at) > now))) throw new ScheduleFailure(47304);
  const rule = intent.value?.schedule ?? intent.patch?.schedule ?? original?.schedule;
  const enabled = intent.value?.enabled ?? intent.enabled ?? original?.enabled;
  const incoming = preview.schedule;
  if (preview.enabled !== enabled || !rule || rule.kind !== incoming.kind ||
    (intent.type !== 'runNow' && !preview.nextRunTimes.length) ||
    (original && (original.scheduleId !== intent.scheduleId || original.revision !== intent.expectedRevision)) ||
    (rule.kind === 'at' && (Date.parse(incoming.at || '') !== Date.parse(rule.at || '') ||
      preview.nextRunTimes.length > 1 || preview.nextRunTimes.some(at => Date.parse(at) !== Date.parse(rule.at || '')))) ||
    (rule.kind === 'cron' && (incoming.expr !== rule.expr || incoming.tz !== rule.tz || !!rule.tz && preview.timeZone !== rule.tz)) ||
    (rule.kind === 'every' && (incoming.anchorMs !== rule.anchorMs || incoming.everyMs !== rule.everyMs)))
    throw new ScheduleFailure(47304);
  return preview;
}

export function historyPath(device:string,cursor?:string,reference?:HistoryReference):string {
  const base = scheduleBase+'automation-history';
  const query = '?deviceId='+encodeURIComponent(device)+'&actions=1';
  if (reference) return base+'/'+encodeURIComponent(reference.id)+query+'&sourceId='+encodeURIComponent(reference.sourceId);
  return base+query+'&kind=scheduled'+(cursor ? '&cursor='+encodeURIComponent(cursor) : '');
}

export function validateHistory(item:DesktopResult,reference?:HistoryReference):boolean {
  return !!item?.id && item.kind === 'scheduled' && !!item.revision &&
    ['success','stopped','skipped','error'].includes(item.status) && (!reference || item.id === reference.id);
}

export async function runSchedule(request:SettingsRequest,current:()=>boolean,device:string,access:ScheduleAccess,control:boolean,
  op:ScheduleOperation | undefined,pending:PendingOperation,journal:ScheduleJournal,clock:()=>number,
  wait:(ms:number)=>Promise<void>,progress:(status:string)=>void):Promise<string> {
  const binding = access.binding;
  const read = reads.includes(pending.type);
  const expires = pending.issuedAt + (read ? 30000 : 60000);
  const verify = ():void => { if (!current()) throw new ScheduleFailure(47039); };
  verify();
  if (!binding || !pending.id || (op && (pending.type !== op.type || !canSchedule(access,op.type,control))))
    throw new ScheduleFailure(47305);
  let receipt:Receipt | undefined;
  if (op) {
    const body = JSON.stringify({schemaVersion:1,operationId:pending.id,bindingId:binding.bindingId,
      bindingVersion:binding.bindingVersion,accountEpoch:binding.accountEpoch,issuedAt:new Date(pending.issuedAt).toISOString(),
      expiresAt:new Date(expires).toISOString(),type:op.type,scheduleId:op.scheduleId,stateFilter:op.stateFilter,
      cursor:op.cursor,intent:op.intent,previewId:op.previewId,value:op.value,patch:op.patch,enabled:op.enabled,
      expectedRevision:op.expectedRevision,expectedActivityRevision:op.expectedActivityRevision,
      expectedRunId:op.expectedRunId,confirmDelete:op.confirmDelete});
    if (encodeURIComponent(body).replace(/%[0-9A-F]{2}/g,'x').length > 32768) throw new ScheduleFailure(47012);
    await journal.save(pending);
    verify();
    try {
      receipt = JSON.parse(await request(schedulePath(device)+'/operations',body)) as Receipt;
    } catch (error) {
      verify();
      const failure = error as ScheduleFailure;
      if (failure.code >= 47000 && failure.code < 48000 && ![47006,47300].includes(failure.code)) {
        await journal.clear(pending.id);
        throw failure;
      }
      // Lost admission response. Recover only by GET with the original identifier.
    }
  }
  let backoff = 1000;
  const deadline = clock() + (read ? 32000 : 62000);
  let version = '0';
  while (current()) {
    if (!receipt) receipt = JSON.parse(await request(scheduleBase+'desktop-schedule-operations/'+encodeURIComponent(pending.id))) as Receipt;
    verify();
    if (receipt.operationId !== pending.id || !/^\d+$/.test(receipt.statusVersion)) throw new ScheduleFailure(47300);
    const next = receipt.statusVersion;
    if (next.length > version.length || next.length === version.length && next >= version) {
      version = next;
      if (receipt.status === (read ? 'succeeded' : 'applied')) {
        await journal.clear(pending.id);
        verify();
        return JSON.stringify(receipt.result || {});
      }
      if (receipt.status === 'rejected' || receipt.status === 'expired') {
        await journal.clear(pending.id);
        throw new ScheduleFailure(receipt.error?.code || 47306);
      }
      progress(receipt.status);
      if (receipt.status === 'reconciling') throw new ScheduleFailure(47307);
    }
    if (clock() >= deadline) throw new ScheduleFailure(read ? 47306 : 47307);
    const pause = receipt.retryAfterMs ?? backoff;
    await wait(Math.max(250,pause));
    backoff = Math.min(8000,backoff*2);
    receipt = undefined;
  }
  throw new ScheduleFailure(47039);
}
