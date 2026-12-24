/* eslint-disable @typescript-eslint/no-wrapper-object-types -- ArkTS Object also accepts primitive JSON values. */
import type { CloudUsage } from './CloudCredits';
import type { CloudQuestion } from './CloudQuestions';
import type { CloudShareFile } from './CloudShare';
import { cloudFileName } from './CloudShare.ts';
import type { CloudFilePolicy } from './CloudUploads';
import type { ConversationMessage,LocalConversation } from './Conversation';
import type { ToolBlock } from './ToolCalls';

export interface CloudAccess { imageGeneration?:boolean; mainAgent?:boolean; admission?:CloudAdmission; errorContractV2?:boolean; fileUpload?:boolean; uploadTargetPolicy?:boolean; limits?:CloudFilePolicy; textLimit?:number; environment:string; activity:boolean; activityNotifications?:boolean; projection:boolean; turnCredits?:boolean; turnSelection?:boolean; inputAttachmentHistory?:boolean }
interface CloudAdmission { available?:boolean; reason?:string }
interface Capabilities { admission?:CloudAdmission; errorContractVersions?:number[]; limits?:CloudFilePolicy; environmentId:string; protocolVersions:number[]; messageProjectionVersions?:number[]; features?:Features }
interface Features { imageGeneration?:boolean; mainAgent?:boolean; fileUpload?:boolean; uploadTargetPolicy?:boolean; activityTaskList?:boolean; activityNotifications?:boolean; turnCredits?:boolean; turnSelection?:boolean; inputAttachmentHistory?:boolean }
export interface SearchRow extends LocalConversation { composerWhileLoading?:boolean; cloud?:boolean; version?:string }
export interface RunError { code?:string; message?:string; businessCode?:number|string }
interface QueueInfo { reason?:string; aheadInScope?:number }
interface Recovery { checkError?:RunError; effectCheckUntil?:string }
interface RunSelection { model?:ReplyModel }
interface ReplyModel { modelRef?:string; presetId?:string; resolvedModelLabel?:string; displayName?:string }
export interface Run { runId?:string; version?:string; selection?:RunSelection; turnUsage?:CloudUsage; id?:string; taskId?:string; attemptId?:string; status?:string; reason?:string; error?:RunError; createdAt?:string; queueInfo?:QueueInfo; recovery?:Recovery }
export function cloudReplyModel(run:Run|undefined,legacy?:string):string {
  const model = run?.selection?.model;
  if (!model) return legacy || '';
  const resolved = model.resolvedModelLabel?.trim();
  if (!model.displayName) return resolved || legacy || '';
  if (!model.presetId) return resolved || legacy || model.displayName;
  return resolved ? model.displayName+'（'+resolved+'）' : model.displayName;
}
export interface RunNotice { label:string; process?:boolean; diagnostics?:string; runId?:string; credit?:boolean; budget?:boolean; active?:boolean; waiting?:boolean; start?:string; hint?:string; until?:string }
function runError(run:Run):RunError|undefined {
  if (run.status === 'failed' && run.reason === 'RUN_BUDGET_EXCEEDED' && run.error?.code !== run.reason) return {code:run.reason,businessCode:run.error?.businessCode};
  if (run.error) return run.error;
  if (run.status === 'failed' && ['EXTERNAL_RESULT_UNCONFIRMED','TOOL_OUTCOME_UNKNOWN'].includes(run.reason || '')) return {code:run.reason};
  return undefined;
}
export function cloudFailureNotice(error:RunError,identifiers:(string|undefined)[]):RunNotice {
  const raw = String(error.businessCode ?? ''), business = /^-?\d+$/.test(raw) ? Number(raw) : undefined;
  const credit = business === undefined ? ['FREE_QUOTA_EXCEEDED','MONTHLY_QUOTA_EXCEEDED'].includes(error.code || '') : business===40201 || business===40202;
  const budget = error.code==='RUN_BUDGET_EXCEEDED';
  const label = budget ? '本轮执行时间已用完。' : error.message?.trim() ? error.message : error.code==='EXTERNAL_RESULT_UNCONFIRMED' ?
    '本次回复未能完整保存。' : error.code==='TOOL_OUTCOME_UNKNOWN' ? '写入结果未能确认。' : '执行失败';
  return {label:credit ? error.message || '当前可用积分不足，暂时无法继续此任务。' : label,credit,budget,
    diagnostics:[error.code,business?.toString(),...identifiers].filter(Boolean).join('\n')};
}
export function runNotice(task:string,run:Run,messages:CloudMessage[],tools:CloudTool[],historical:boolean):RunNotice|undefined {
  if (!historical && run.status === 'succeeded') return undefined;
  const error = runError(run);
  if (error || run.status === 'failed') {
    const notice = cloudFailureNotice(error ?? {},[task,run.id,run.attemptId]);
    if (run.id && validCloudId(run.id)) notice.runId = run.id;
    return notice;
  }
  if (historical) return undefined;
  let label = cloudStatus(run.status), hint:string|undefined, until:string|undefined;
  if (run.status==='queued') {
    const q = run.queueInfo;
    if (q?.reason==='SANDBOX_STARTING') label = '云端正在为任务做准备';
    else if (q?.reason==='SANDBOX_RECOVERING') label = '正在等待云端服务恢复';
    else if (Number.isSafeInteger(q?.aheadInScope) && q!.aheadInScope!>0) label = '你还有 '+q!.aheadInScope+' 个任务排在前面';
    else if (['CONCURRENCY_LIMIT','SANDBOX_IN_USE'].includes(q?.reason || '')) label = '正在等待其他任务结束';
    else if (q?.reason==='SANDBOX_RESOURCE_LIMIT') label = '云端正忙，任务已排队';
  } else if (run.status==='running') {
    const owned = tools.filter(t => t.runId === run.id);
    const executing = owned.filter(t => t.status==='running' && !t.outcome).pop();
    const reply = messages.some(m => m.runId===run.id && m.role==='assistant' && !!m.messageId?.trim() && (!!m.text?.trim() || m.blocks?.some(b => !!b.text?.trim())));
    return {label:executing ? toolNames[executing.name || '']?.[1] || '正在调用工具' : reply ? '正在处理' : '正在思考',
      process:true,active:true,waiting:!reply && !owned.length,start:run.createdAt || messages.find(m => m.runId===run.id && m.role==='user')?.createdAt};
  } else if (run.status==='reconciling') {
    const error = run.recovery?.checkError;
    if (error?.code==='RECOVERY_DEPENDENCY_UNAVAILABLE') hint = error.message?.trim() || '核对服务暂不可用，正在等待恢复。';
    else until = run.recovery?.effectCheckUntil;
  }
  return label ? {label,hint,until,active:!['failed','cancelled','waiting_user'].includes(run.status || '')} : undefined;
}
interface RunPage { items:Run[]; nextCursor?:string }
export async function readPastRuns(read:CloudRead,access:CloudAccess,task:string,wanted:Set<string>):Promise<Run[]> {
  const remaining = new Set<string>(wanted), runs:Run[] = [], seen = new Set<string>();
  let cursor = '';
  while (remaining.size && !seen.has(cursor)) {
    seen.add(cursor);
    const query:string[] = [];
    if (access.turnCredits) query.push('includeTurnUsage=true');
    if (cursor) query.push('cursor='+encodeURIComponent(cursor));
    const path = 'tasks/'+cloudId(task)+'/runs'+(query.length ? '?'+query.join('&') : '');
    const page = JSON.parse(await read(path,access.environment)) as RunPage;
    if (!Array.isArray(page.items)) throw new Error('任务执行记录无效');
    for (const run of page.items) {
      if (!run.id || run.taskId!==task) continue;
      remaining.delete(run.id);
      if (['succeeded','failed','cancelled'].includes(run.status || '')) runs.push(run);
    }
    cursor = page.nextCursor || '';
    if (!cursor) break;
  }
  return runs;
}
interface Task { latestRunId?:string; latestMessagePreview?:string; preview?:string; version?:string; canContinue?:boolean; recoveryState?:string; id:string; title?:string; updatedAt?:string; run?:Run }
interface TaskPage { items:Task[]; nextCursor?:string }
export type CloudRead = (path:string,environment:string,body?:string,ref?:CloudContentRef,imageGeneration?:boolean)=>Promise<string>;
export function cloudAccess(raw:string):CloudAccess|undefined {
  const c = JSON.parse(raw) as Capabilities;
  if (typeof c.environmentId !== 'string' || !c.environmentId.trim() || !Array.isArray(c.protocolVersions) || !c.protocolVersions.includes(1)) return undefined;
  return {imageGeneration:c.features?.imageGeneration===true,mainAgent:c.features?.mainAgent===true,admission:c.admission,errorContractV2:c.errorContractVersions?.includes(2)===true,fileUpload:c.features?.fileUpload===true,uploadTargetPolicy:c.features?.uploadTargetPolicy===true,limits:c.limits,textLimit:Number(c.limits?.maxFileBytes)>=200*1024*1024 ? 512*1024 : 64*1024,environment:c.environmentId,turnSelection:c.features?.turnSelection===true,turnCredits:c.features?.turnCredits === true,inputAttachmentHistory:c.features?.inputAttachmentHistory === true,activity:c.features?.activityTaskList === true,activityNotifications:c.features?.activityNotifications === true,projection:c.messageProjectionVersions?.includes(2) === true};
}
function validCloudId(id:string):boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}
export function cloudId(id:string):string {
  if (!validCloudId(id)) throw new Error('云端任务标识无效');
  return id;
}
const statuses:Record<string,string> = {queued:'排队中',preparing:'正在准备',starting_sandbox:'正在准备',persisting:'正在保存',
  reconciling:'正在核对结果',starting:'执行中',running:'执行中',waiting_user:'待回答',succeeded:'已完成',failed:'执行失败',cancelling:'正在停止',cancelled:'已停止'};
export function cloudStatus(value?:string):string { return statuses[value || ''] || ''; }
// Android CloudWorkspace.mergeCloudTaskRow compares decimal versions before
// applying activity summaries. Explicit null clears a run; a legacy row with
// no run may preserve a confirmed terminal status only for the same run ID.
function mergeCloudTaskRow(row:Task,known?:Task):Task {
  if (!known) return row;
  const newerKnown = decimal(known.version) && decimal(row.version) && BigInt(known.version!) > BigInt(row.version!);
  const newer = newerKnown ? known : row;
  const older = newerKnown ? row : known;
  const previous = older.run;
  const runId = previous?.runId || previous?.id;
  const currentId = newer.run?.runId || newer.run?.id || newer.latestRunId;
  const terminal = ['succeeded','failed','cancelled'];
  const keepFinished = !!runId && runId===currentId && terminal.includes(previous?.status || '') &&
    (newer.run===undefined || (!!newer.run?.status && !terminal.includes(newer.run.status)));
  if (!newerKnown && !keepFinished) return row;
  return {id:row.id,version:newer.version,title:newer.title ?? row.title,updatedAt:newer.updatedAt ?? row.updatedAt,
    latestRunId:newer.latestRunId ?? row.latestRunId,run:keepFinished ? previous : newer.run,
    latestMessagePreview:newer.latestMessagePreview ?? row.latestMessagePreview,preview:newer.preview ?? row.preview,
    canContinue:newer.canContinue ?? row.canContinue,recoveryState:newer.recoveryState ?? row.recoveryState};
}

export class CloudTaskPages {
  private retired = new Set<string>();
  private summaries:Map<string,Task> = new Map();
  retire(id:string):void { this.retired.add(id); this.summaries.delete(id); this.rows = this.rows.filter(row => row.id!==id); }
  rows:SearchRow[] = [];
  cursor:string = '';
  private visited:Set<string> = new Set();
  deletionReason(row:SearchRow):string {
    const current = this.rows.find(task => task.id === row.id);
    if (!row.version || current?.version !== row.version) return '任务状态已变化，请刷新后重试';
    if (current.runStatus && !['succeeded','failed','cancelled'].includes(current.runStatus)) return '任务仍在运行，请稍后再试。';
    return '';
  }
  async checkDeletion(row:SearchRow,read:CloudRead,access:CloudAccess):Promise<void> {
    const reason = this.deletionReason(row);
    if (reason) throw new Error(reason);
    if (!this.rows.find(task => task.id === row.id)?.runStatus) {
      const detail = JSON.parse(await read('tasks/'+cloudId(row.id),access.environment)) as Task;
      if (detail.id !== row.id || detail.version !== row.version) throw new Error('任务状态已变化，请刷新后重试');
      if (detail.run?.status && !['succeeded','failed','cancelled'].includes(detail.run.status)) throw new Error('任务仍在运行，请稍后再试。');
      const latest = this.deletionReason(row);
      if (latest) throw new Error(latest);
    }
  }
  // Refresh all pages already on screen. A new task above the previous first
  // row must not push the bottom of a long list out of the loaded window.
  async refresh(read:CloudRead,access:CloudAccess,current:()=>boolean):Promise<void> {
    const previous = this.rows.map(row => row.id);
    let desired = previous.length, overlap = desired===0;
    const pending = new CloudTaskPages();
    pending.retired = this.retired;
    do {
      if (!current()) return;
      const start = pending.rows.length;
      await pending.loadPage(read,access,!!pending.cursor,this.summaries);
      if (!current()) return;
      for (let i = start; !overlap && i < pending.rows.length; i++) {
        const index = previous.indexOf(pending.rows[i].id);
        if (index >= 0) { desired += Math.max(0,i-index); overlap = true; }
      }
    } while (pending.cursor && pending.rows.length<desired);
    this.rows = pending.rows.filter(row => !this.retired.has(row.id));
    this.summaries = pending.summaries;
    this.retired.forEach(id => this.summaries.delete(id));
    this.cursor = pending.cursor;
    this.visited = pending.visited;
  }
  async load(read:CloudRead,access:CloudAccess,more:boolean):Promise<void> {
    await this.loadPage(read,access,more,this.summaries);
  }
  private async loadPage(read:CloudRead,access:CloudAccess,more:boolean,known:Map<string,Task>):Promise<void> {
    const before = more ? this.cursor : '';
    if (more && !before) return;
    const path = (access.activity ? 'task-activity':'tasks')+(before ? '?cursor='+encodeURIComponent(before):'');
    const p = JSON.parse(await read(path,access.environment)) as TaskPage;
    if (!Array.isArray(p.items) || (p.nextCursor != null && typeof p.nextCursor !== 'string')) throw new Error('云端任务列表无效');
    const merged = new Map<string,SearchRow>();
    if (more) this.rows.forEach(row => merged.set(row.id,row));
    const summaries = more ? new Map(this.summaries) : new Map<string,Task>();
    for (const raw of p.items) {
      const id = cloudId(raw.id);
      if (this.retired.has(id) || merged.has(id)) continue;
      const t = mergeCloudTaskRow(raw,known.get(id));
      summaries.set(id,t);
      const title = t.title || '';
      const preview = (t.latestMessagePreview ?? t.preview ?? '').trim();
      merged.set(id,{id,title,preview:preview === title.trim() ? '' : preview,updatedAt:t.updatedAt,version:t.version,
        composerWhileLoading:!!t.run?.status && !['succeeded','failed','cancelled'].includes(t.run.status) ||
          t.canContinue === true && (t.recoveryState == null || t.recoveryState === 'ready'),
        runStatus:t.run?.status,statusLabel:cloudStatus(t.run?.status),cloud:true,messages:[]});
    }
    if (!more) this.visited.clear();
    if (before) this.visited.add(before);
    this.cursor = p.nextCursor && !this.visited.has(p.nextCursor) ? p.nextCursor : '';
    this.summaries = summaries;
    this.rows = Array.from(merged.values());
  }
}
export interface CloudMessage extends ConversationMessage { assets?:CloudShareFile[]; modelLabel?:string; revision?:string; firstSeq?:string; contentRef?:CloudContentRef }
interface Messages { items:CloudMessage[]; beforeCursor?:string; nextCursor?:string }
interface ArtifactPage { items:CloudShareFile[]; nextCursor?:string; snapshotId?:string; snapshotSeq?:string }
function artifactKey(f:CloudShareFile):string { return JSON.stringify([f.artifactId,f.version]); }

function replacesCloudOutput(current:CloudShareFile, candidate:CloudShareFile):boolean {
  if (decimal(candidate.firstSeq) && decimal(current.firstSeq)) {
    const seq = BigInt(candidate.firstSeq!), prior = BigInt(current.firstSeq!);
    if (seq !== prior) return seq > prior;
  }
  if (candidate.artifactId && candidate.artifactId === current.artifactId &&
      decimal(candidate.version) && decimal(current.version)) {
    const version = BigInt(candidate.version), prior = BigInt(current.version);
    if (version !== prior) return version > prior;
  }
  // Loading older pages can append legacy files without sequence numbers.
  if (decimal(candidate.firstSeq) !== decimal(current.firstSeq)) return decimal(candidate.firstSeq);
  const created = Date.parse(candidate.createdAt || ''), previous = Date.parse(current.createdAt || '');
  return Number.isFinite(created) && (!Number.isFinite(previous) || created > previous);
}

// A rewrite can have a new artifact ID. Resolve it before assigning files to messages or standalone rows.
function timelineOutputs(files:CloudShareFile[], linked:Map<string,CloudTimelineItem>):CloudShareFile[] {
  const outputs:CloudShareFile[] = [];
  const positions = new Map<string,number>();
  for (const file of files) {
    const run = file.runId || linked.get(file.messageId || '')?.message?.runId;
    const name = cloudFileName(file);
    if (!run || !name?.trim()) {
      outputs.push(file);
      continue;
    }
    const key = JSON.stringify([run,name]);
    const index = positions.get(key);
    if (index === undefined) {
      positions.set(key,outputs.length);
      outputs.push(file);
    } else if (replacesCloudOutput(outputs[index],file)) {
      outputs[index] = file;
    }
  }
  return outputs;
}

interface Snapshot { artifacts?:ArtifactPage; task:Task; snapshotId:string; snapshotSeq:string; messages:Messages; tools?:CloudToolPage; questions?:QuestionPage; run?:Run }
export interface CloudContentRef { url:string; sizeBytes:string|number; sha256:string; format?:string }
export interface ToolRef extends CloudContentRef { version:string; format:string }
export function cloudMessagePath(task:string,message:CloudMessage,ref:CloudContentRef):string {
  const path = 'tasks/'+cloudId(task)+'/messages/'+cloudId(message.messageId)+'/content';
  const fullPath = '/api/cloud/v1/'+path;
  const size = Number(ref.sizeBytes);
  if (!decimal(message.revision) || typeof ref.url !== 'string' || ref.url.split('?')[0] !== fullPath ||
    /[#\\\s]/.test(ref.url) || !Number.isSafeInteger(size) || size<1 || size>8388608 || !/^[a-f0-9]{64}$/.test(ref.sha256)) {
    throw new Error('消息正文引用无效');
  }
  return ref.url.substring('/api/cloud/v1/'.length);
}
interface ToolPart { type:string; text?:string; toolCallId?:string; contentRef?:ToolRef }
export function cloudToolRef(t:CloudTool,part:string):ToolRef|undefined {
  return t.blocks?.find(b => b.type === 'tool_'+part && (!b.toolCallId || b.toolCallId === t.toolCallId))?.contentRef;
}
export function cloudToolPreview(t:CloudTool,part:string):string {
  return t.blocks?.find(b => b.type === 'tool_'+part)?.text || (part === 'input' ? t.inputSummary : t.outputSummary) || '';
}
export function cloudToolPath(id:string,t:CloudTool,part:string,ref:ToolRef):string {
  if (!['input','output'].includes(part) || !decimal(t.revision) || !t.runId) throw new Error('工具记录无效');
  const path = 'tasks/'+cloudId(id)+'/runs/'+cloudId(t.runId)+'/tools/'+cloudId(t.toolCallId)+'/'+part+'/content?revision='+t.revision;
  const size = Number(ref.sizeBytes);
  if (ref.url !== '/api/cloud/v1/'+path || ref.version !== t.revision || ref.format !== 'text' ||
    !Number.isSafeInteger(size) || size<1 || size>16777216 || !/^[a-f0-9]{64}$/.test(ref.sha256)) throw new Error('工具内容无效');
  return path;
}
export interface CloudTool {
  mediaOperationId?:string;
  createdAt?:string; startedAt?:string; finishedAt?:string; updatedAt?:string;
  toolCallId:string; revision?:string; firstSeq?:string; runId?:string; name?:string; status?:string; outcome?:string;
  blocks?:ToolPart[]; inputSummary?:string; outputSummary?:string; summary?:string; reason?:string;
}
interface QuestionPage { items:CloudQuestion[]; beforeCursor?:string; nextCursor?:string; snapshotId?:string; snapshotSeq?:string }
interface CloudToolPage { items:CloudTool[]; beforeCursor?:string; nextCursor?:string; snapshotId?:string; snapshotSeq?:string }
export interface CloudTimelineItem { files?:CloudShareFile[]; artifact?:CloudShareFile; key:string; seq?:string; message?:CloudMessage; tool?:CloudTool; question?:CloudQuestion }
const toolNames:Record<string,string[]> = {
  read:['读取文件','正在读取文件'],write:['更新文件','正在写入文件'],edit:['更新文件','正在修改文件'],
  cloud_search:['联网搜索','正在搜索网页'],cloud_web_fetch:['读取网页','正在读取网页'],ask_user_question:['询问用户','正在准备提问'],
  cloud_exec:['运行命令','正在运行命令'],exec:['运行命令','正在运行命令'],bash:['运行命令','正在运行命令'],shell:['运行命令','正在运行命令']
};
export interface CloudHeader { label:string; kind:'idle'|'moving'|'waiting'|'error'|'stopping'|'success' }
export class CloudCompletion {
  private observed:string|undefined;
  update(id:string|undefined,header:CloudHeader):boolean {
    const completed = !!id && this.observed===id && header.kind==='success';
    this.observed = ['moving','waiting','stopping'].includes(header.kind) ? id : undefined;
    return completed;
  }
}
export function cloudHeader(run:Run|undefined,messages:CloudMessage[],tools:CloudTool[],offline:boolean = false):CloudHeader {
  const status = run?.status || '';
  if (status==='succeeded') return {kind:'success',label:'云端运行'};
  if (status==='cancelled') return {kind:'idle',label:'云端运行'};
  if (['failed','timed_out'].includes(status)) return {kind:'error',label:'执行失败'};
  if (status==='interrupted') return {kind:'error',label:'已中断'};
  if (status==='cancelling') return {kind:'stopping',label:'正在停止'};
  if (['starting_sandbox','preparing'].includes(status)) return {kind:'moving',label:'等待执行'};
  if (status==='waiting_user') return {kind:'waiting',label:'待回答'};
  if (['reconciling','waiting_approval','waiting_local'].includes(status)) return {kind:'waiting',label:'等待同步或确认'};
  const latest = messages.filter(m => m.role==='assistant' && m.runId===run?.id).pop();
  const streaming = latest?.status==='streaming';
  const activeTools = tools.filter(t => t.runId===run?.id && !t.outcome);
  if (status!=='persisting') {
    if (!streaming && !['queued','starting','running'].includes(status)) return {kind:'idle',label:'云端运行'};
    if (offline) return {kind:'waiting',label:'等待同步或确认'};
    if (activeTools.some(t => ['waiting_user','waiting_approval'].includes(t.status || ''))) return {kind:'waiting',label:'等待同步或确认'};
    if (status==='queued' || status==='starting') return {kind:'moving',label:'等待执行'};
    const block = latest?.blocks?.slice(-1)[0]?.type;
    const executing = activeTools.some(t => ['pending','queued','starting','running'].includes(t.status || ''));
    if (block==='thinking' && (streaming || !executing)) return {kind:'moving',label:'思考中…'};
    if (streaming && block==='text' && !executing) return {kind:'moving',label:'正在回复'};
  }
  const tool = activeTools.filter(t => t.status==='running').pop();
  return {kind:'moving',label:tool ? toolNames[tool.name || '']?.[1] || '正在调用工具' : '执行中…'};
}
export function cloudToolStatus(t:CloudTool,ownerStatus:string):string {
  const ended = ['succeeded','failed','cancelled'].includes(ownerStatus);
  return t.outcome === 'not_started' ? '未开始' : t.outcome === 'unknown' ? '结果待核对' : cloudStatus(t.outcome) ||
    (ended && ['queued','running','waiting_user'].includes(t.status || '') ? '任务已结束，工具结果未确认' : cloudStatus(t.status));
}
export function cloudToolTitle(t:CloudTool,ownerStatus:string,tr:(s:string)=>string):string {
  const names = toolNames[t.name || ''];
  if (names && !t.outcome && t.status === 'running' && ownerStatus === 'running') return tr(names[1]);
  const state = cloudToolStatus(t,ownerStatus);
  const title = names ? tr(names[0]) : t.name || tr('工具调用');
  return state && state !== '已完成' ? title+' · '+tr(state) : title;
}
export function cloudToolDetails(t:CloudTool):string {
  const input = cloudToolPreview(t,'input');
  const output = cloudToolPreview(t,'output');
  const generic = ['Tool failed','Tool completed','Tool did not start','Outcome awaiting reconciliation',
    'Search outcome unknown; execution stopped for reconciliation','Running '+(t.name || '')];
  return [input,output,generic.includes(t.summary || '') ? '' : t.summary,t.reason].filter(Boolean).join('\n');
}
function validQuestions(page:QuestionPage):CloudQuestion[] {
  if (!Array.isArray(page.items) || page.items.some(q => !q?.questionId || (q.options != null &&
    (!Array.isArray(q.options) || q.options.some(o => !o?.id))))) throw new Error('任务提问无效');
  return page.items;
}
function checkedTools(page:CloudToolPage):CloudTool[] {
  if (!Array.isArray(page.items) || page.items.some(t => !t?.toolCallId)) throw new Error('工具记录无效');
  return page.items;
}
interface MessagePage extends Messages { snapshotId:string; snapshotSeq:string }
interface Payload extends CloudMessage { baseRevision?:string; blockId?:string }
export interface CloudEvent { taskId:string; seq:string; eventType:string; runId?:string; payload?:Payload }
interface Replay { latestSeq:string; items:CloudEvent[] }
function decimal(s?:string):boolean { return typeof s === 'string' && /^\d{1,19}$/.test(s); }
function nextDecimal(old:string,next?:string):boolean {
  return decimal(old) && decimal(next) && BigInt(old)+BigInt(1) === BigInt(next!);
}
function validRows(page:Messages):CloudMessage[] {
  if (!Array.isArray(page?.items) || page.items.some(m => !m?.messageId || !m.role)) throw new Error('任务消息无效');
  return page.items;
}
export class CloudTaskDetail {
  title:string = '';
  messages:CloudMessage[] = [];
  status:string = '';
  cursor:string = '';
  sequence:string = '';
  private snapshot:string = '';
  private snapshotSeq:string = '';
  private seen:Set<string> = new Set();
  tools:CloudTool[] = [];
  run?:Run;
  artifacts:CloudShareFile[] = [];
  artifactCursor:string = '';
  private artifactSeen:Set<string> = new Set();
  private artifactsExpanded:boolean = false;
  questions:CloudQuestion[] = [];
  questionCursor:string = '';
  private questionSeen:Set<string> = new Set();
  private questionsExpanded:boolean = false;
  toolCursor:string = '';
  private toolSeen:Set<string> = new Set();
  private toolsExpanded:boolean = false;
  private task?:Task;
  followVersion(id:string):string {
    if (!this.run?.status || !['failed','succeeded','cancelled'].includes(this.run.status) || this.task?.id!==id ||
      !this.task.canContinue || this.task.recoveryState && this.task.recoveryState!=='ready') return '';
    return this.task.version || '';
  }
  deletionVersion(id:string):string {
    if (this.task?.id!==id || this.run?.status && !['succeeded','failed','cancelled'].includes(this.run.status)) return '';
    return this.task?.version || '';
  }
  continuationHint():string {
    const run = this.run;
    if (!this.task || this.task.canContinue===true || run?.status && !['succeeded','failed','cancelled'].includes(run.status)) return '';
    switch (run?.reason) {
      case 'QUEUE_TIMEOUT': return '任务等待超时，请新建任务重试';
      case 'CHECKPOINT_LIMIT_EXCEEDED': return '任务保存的数据已达上限，如需继续请新建任务';
      default: return this.task.recoveryState==='unavailable' ? '可查看聊天记录，如需继续请新建任务' : '';
    }
  }
  unassignedArtifacts():CloudShareFile[] {
    const assistants = new Set(this.messages.filter(m => m.role==='assistant').map(m => m.messageId));
    return this.artifacts.filter(f => !!f.artifactId && !f.runId && !assistants.has(f.messageId || ''));
  }
  timeline():CloudTimelineItem[] {
    const rows:CloudTimelineItem[] = [];
    this.messages.forEach(m => rows.push({key:'message/'+m.messageId,seq:m.firstSeq,message:m}));
    this.tools.forEach(t => rows.push({key:'tool/'+t.toolCallId,seq:t.firstSeq,tool:t}));
    this.questions.forEach(q => rows.push({key:'question/'+q.questionId,seq:q.firstSeq,question:q}));
    const linked = new Map<string,CloudTimelineItem>();
    rows.forEach(row => { if (row.message?.role==='assistant') linked.set(row.message.messageId,row); });
    for (const file of timelineOutputs(this.artifacts,linked)) {
      const row = linked.get(file.messageId || '');
      if (row) {
        if (!row.files) row.files = [];
        row.files.push(file);
      } else if (file.runId && file.artifactId) {
        rows.push({key:'artifact/'+file.artifactId+'/'+file.version,seq:file.firstSeq,artifact:file,files:[file]});
      }
    }
    rows.sort((a,b) => {
      if (!decimal(a.seq) || !decimal(b.seq)) return Number(decimal(b.seq))-Number(decimal(a.seq));
      const x = BigInt(a.seq!), y = BigInt(b.seq!);
      return x < y ? -1 : x > y ? 1 : 0;
    });
    // A user projection can arrive after that run's first tool or assistant event.
    // Keep the first input at the start of its own run; later user messages retain their sequence.
    const firstInputs = new Map<string,CloudTimelineItem>();
    for (const row of rows) {
      const m = row.message;
      if (m?.role==='user' && m.runId && !firstInputs.has(m.runId)) firstInputs.set(m.runId,row);
    }
    const ordered:CloudTimelineItem[] = [];
    const inserted = new Set<string>();
    for (const row of rows) {
      const run = row.message?.runId || row.tool?.runId || row.question?.runId || row.artifact?.runId;
      const input = run ? firstInputs.get(run) : undefined;
      if (input && run && !inserted.has(run)) {
        ordered.push(input);
        inserted.add(run);
      }
      if (row!==input) ordered.push(row);
    }
    const lastAnswer = new Map<string,CloudTimelineItem>();
    const toolRuns = new Set<string>();
    for (const row of ordered) {
      if (row.tool?.runId) toolRuns.add(row.tool.runId);
      const m = row.message;
      // Keep a file-only tool result on its own message instead of folded progress text.
      if (m?.role==='assistant' && m.runId && (m.contentRef || m.text?.trim() ||
        m.blocks?.some(b => b.type!=='thinking' && !!b.text?.trim()) || row.files?.length && toolRuns.has(m.runId))) {
        lastAnswer.set(m.runId,row);
      }
    }
    const grouped = new Map<string,CloudShareFile[]>();
    for (const row of ordered) {
      const answer = lastAnswer.get(row.message?.runId || row.artifact?.runId || '');
      if (answer && row.files) grouped.set(answer.key,(grouped.get(answer.key) || []).concat(row.files));
    }
    return ordered.filter(row => !row.artifact || !lastAnswer.has(row.artifact.runId || '')).map(row => {
      if (row.message?.runId && lastAnswer.has(row.message.runId)) row.files = grouped.get(row.key);
      return row;
    });
  }
  private expanded:boolean = false;

  async load(read:CloudRead,access:CloudAccess,id:string,older:boolean,outputs:boolean = false):Promise<void> {
    const root = 'tasks/'+cloudId(id)+'/';
    if (outputs && !this.artifactCursor || older && !outputs && !this.cursor && !this.toolCursor && !this.questionCursor) return;
    const olderTools = older && !outputs && !this.cursor && !!this.toolCursor;
    const olderQuestions = older && !outputs && !this.cursor && !this.toolCursor;
    let questions = this.questions, questionCursor = this.questionCursor;
    const questionSeen = older ? new Set<string>(this.questionSeen) : new Set<string>();
    let artifacts = this.artifacts, artifactCursor = this.artifactCursor;
    const artifactSeen = older ? new Set<string>(this.artifactSeen) : new Set<string>();
    let tools = this.tools, toolCursor = this.toolCursor, run = this.run;
    const toolSeen = older ? new Set<string>(this.toolSeen) : new Set<string>();
    let task = this.task;
    let snapshotId = this.snapshot, seq = this.snapshotSeq, title = this.title, status = this.status;
    let rows:CloudMessage[] = [], cursor = this.cursor;
    const seen = older ? new Set<string>(this.seen) : new Set<string>();
    if (!older) {
      const s = JSON.parse(await read(root+'snapshot'+(access.projection ? '?messageProjectionVersion=2':''),access.environment)) as Snapshot;
      if (s.task.id !== id || !s.snapshotId || !decimal(s.snapshotSeq)) throw new Error('任务快照无效');
      if (this.sequence && BigInt(s.snapshotSeq)<BigInt(this.sequence)) return;
      task = s.task;
      artifacts = s.artifacts?.items || [];
      artifactCursor = s.artifacts?.nextCursor || '';
      if (!Array.isArray(artifacts)) throw new Error('任务产物无效');
      run = s.run;
      if (run?.id && run.id===this.run?.id && run.attemptId===this.run?.attemptId && run.status==='failed' && !runError(run) && this.run?.error) {
        run = Object.assign({},run,{error:this.run.error});
      }
      questions = s.questions ? validQuestions(s.questions) : [];
      questionCursor = s.questions?.beforeCursor || s.questions?.nextCursor || '';
      tools = s.tools ? checkedTools(s.tools) : [];
      toolCursor = s.tools?.beforeCursor || s.tools?.nextCursor || '';
      rows = validRows(s.messages);
      cursor = s.messages.beforeCursor || s.messages.nextCursor || '';
      snapshotId = s.snapshotId; seq = s.snapshotSeq; title = s.task.title || ''; status = cloudStatus(s.run?.status);
    } else rows = this.messages;
    const wantedFiles = new Set<string>(!older && this.artifactsExpanded ? this.artifacts.map(artifactKey) : []);
    artifacts.forEach(file => wantedFiles.delete(artifactKey(file)));
    while (artifactCursor && !artifactSeen.has(artifactCursor) && (outputs || wantedFiles.size>0)) {
      artifactSeen.add(artifactCursor);
      const page = JSON.parse(await read(root+'artifacts?cursor='+encodeURIComponent(artifactCursor),access.environment)) as ArtifactPage;
      if (page.snapshotId!==snapshotId || page.snapshotSeq!==seq || !Array.isArray(page.items)) throw new Error('任务产物快照无效');
      const merged = new Map<string,CloudShareFile>();
      for (const file of artifacts.concat(page.items)) {
        const key = artifactKey(file);
        wantedFiles.delete(key);
        if (!merged.has(key)) merged.set(key,file);
      }
      artifacts = Array.from(merged.values());
      artifactCursor = page.nextCursor || '';
      if (outputs) break;
    }
    const wanted = new Set<string>(!older && this.expanded ? this.messages.map(m => m.messageId) : []);
    rows.forEach(m => wanted.delete(m.messageId));
    while (cursor && !seen.has(cursor) && (older && !outputs || wanted.size > 0)) {
      seen.add(cursor);
      const page = JSON.parse(await read(root+'messages?cursor='+encodeURIComponent(cursor),access.environment)) as MessagePage;
      if (page.snapshotId !== snapshotId || page.snapshotSeq !== seq) throw new Error('任务快照已更新');
      const extra = validRows(page);
      extra.forEach(m => wanted.delete(m.messageId));
      rows = extra.concat(rows);
      cursor = page.beforeCursor || page.nextCursor || '';
      if (older) break;
    }
    const missing = new Set<string>(!older && this.toolsExpanded ? this.tools.map(t => t.toolCallId) : []);
    tools.forEach(t => missing.delete(t.toolCallId));
    while (toolCursor && !toolSeen.has(toolCursor) && (olderTools || missing.size > 0)) {
      toolSeen.add(toolCursor);
      const page = JSON.parse(await read(root+'tools?cursor='+encodeURIComponent(toolCursor),access.environment)) as CloudToolPage;
      if (page.snapshotId !== snapshotId || page.snapshotSeq !== seq) throw new Error('任务快照已更新');
      const merged = new Map<string,CloudTool>();
      tools.forEach(t => merged.set(t.toolCallId,t));
      for (const t of checkedTools(page)) {
        missing.delete(t.toolCallId);
        if (!merged.has(t.toolCallId)) merged.set(t.toolCallId,t);
      }
      tools = Array.from(merged.values());
      toolCursor = page.beforeCursor || page.nextCursor || '';
      if (olderTools) break;
    }
    const missingQuestions = new Set<string>(!older && this.questionsExpanded ? this.questions.map(q => q.questionId) : []);
    questions.forEach(q => missingQuestions.delete(q.questionId));
    while (questionCursor && !questionSeen.has(questionCursor) && (olderQuestions || missingQuestions.size>0)) {
      questionSeen.add(questionCursor);
      const page = JSON.parse(await read(root+'questions?cursor='+encodeURIComponent(questionCursor),access.environment)) as QuestionPage;
      if (page.snapshotId !== snapshotId || page.snapshotSeq !== seq) throw new Error('任务快照已更新');
      const merged = new Map<string,CloudQuestion>();
      questions.forEach(q => merged.set(q.questionId,q));
      for (const q of validQuestions(page)) {
        missingQuestions.delete(q.questionId);
        if (!merged.has(q.questionId)) merged.set(q.questionId,q);
      }
      questions = Array.from(merged.values());
      questionCursor = page.beforeCursor || page.nextCursor || '';
      if (olderQuestions) break;
    }
    this.questions = questions; this.questionSeen = questionSeen;
    this.questionCursor = questionSeen.has(questionCursor) ? '' : questionCursor;
    if (olderQuestions) this.questionsExpanded = true;
    this.artifactCursor = artifactSeen.has(artifactCursor) ? '' : artifactCursor;
    this.artifactSeen = artifactSeen;
    if (outputs) this.artifactsExpanded = true;
    this.artifacts = artifacts; this.tools = tools; this.run = run; this.toolSeen = toolSeen;
    this.toolCursor = toolSeen.has(toolCursor) ? '' : toolCursor;
    if (olderTools) this.toolsExpanded = true;
    const unique = new Map<string,CloudMessage>();
    for (const m of rows) unique.set(m.messageId,m);
    this.messages = Array.from(unique.values()); this.cursor = seen.has(cursor) ? '' : cursor;
    this.seen = seen; this.snapshot = snapshotId; this.snapshotSeq = seq;
    this.task = task; this.title = title; this.status = status;
    if (!older) this.sequence = seq;
    else if (!outputs && !olderTools && !olderQuestions) this.expanded = true;
  }

  async fullMessage(read:CloudRead,environment:string,task:string,message:CloudMessage,current:()=>boolean):Promise<boolean> {
    const ref = message.contentRef;
    if (!ref || !current()) return false;
    const path = cloudMessagePath(task,message,ref);
    const raw = await read(path,environment,undefined,ref);
    if (!current()) return false;
    const index = this.messages.findIndex(m => m.messageId === message.messageId);
    const target = this.messages[index];
    if (!target?.contentRef || target.revision !== message.revision || target.contentRef.sha256 !== ref.sha256) return false;
    const full = JSON.parse(raw) as CloudMessage;
    if (full?.messageId !== target.messageId || full.revision !== target.revision || full.role !== target.role || full.contentRef ||
      (full.blocks != null && (!Array.isArray(full.blocks) || full.blocks.some(b => !b || typeof b.type !== 'string' ||
        (b.text != null && typeof b.text !== 'string')))) || (full.text != null && typeof full.text !== 'string')) {
      throw new Error('消息正文版本不匹配');
    }
    const rows = this.messages.slice();
    rows[index] = Object.assign({},full,{firstSeq:target.firstSeq,runId:target.runId});
    this.messages = rows;
    return true;
  }

  apply(id:string,event:CloudEvent):string {
    if (id !== event.taskId || !decimal(event.seq) || !decimal(this.sequence)) return 'refresh';
    if (BigInt(event.seq)<=BigInt(this.sequence)) return 'same';
    if (event.eventType === 'task.deleted') return 'deleted';
    if (!nextDecimal(this.sequence,event.seq)) return 'refresh';
    const data = event.payload;
    if (event.eventType === 'run.updated') {
      const update = data as Object as Run;
      if (this.run?.id && this.run.id===event.runId && update?.id===this.run.id && update.status==='failed') {
        const error = runError(update);
        if (error) this.run = Object.assign({},this.run,{error});
      }
      return 'refresh';
    }
    if (event.eventType === 'tool.upsert') {
      const tool = event.payload as Object as CloudTool;
      if (!tool?.toolCallId) return 'refresh';
      const index = this.tools.findIndex(t => t.toolCallId === tool.toolCallId);
      const prior = this.tools[index];
      if (!nextDecimal(prior ? prior.revision || '' : '0',tool.revision)) return 'refresh';
      const updated:CloudTool = Object.assign({},tool,{firstSeq:prior?.firstSeq || event.seq,runId:tool.runId || event.runId});
      const tools = this.tools.slice();
      if (index < 0) tools.push(updated); else tools[index] = updated;
      this.tools = tools; this.sequence = event.seq;
      return 'changed';
    }
    if (!data?.messageId) return 'refresh';
    const index = this.messages.findIndex(m => m.messageId === data.messageId);
    const prior = this.messages[index];
    if (!nextDecimal(prior ? prior.revision || '' : '0',data.revision)) return 'refresh';
    let message:CloudMessage;
    if (event.eventType === 'message.upsert' && data.role) {
      message = Object.assign({},data,{firstSeq:prior?.firstSeq || event.seq,runId:event.runId || data.runId || prior?.runId});
    } else if (event.eventType === 'message.delta' && prior && !prior.contentRef && prior.revision === data.baseRevision && typeof data.text === 'string') {
      message = Object.assign({},prior);
      if (data.blockId) {
        const blocks:ToolBlock[] = (prior.blocks || []).slice();
        const pos = blocks.findIndex(b => (b.blockId || b.id) === data.blockId);
        if (pos < 0) return 'refresh';
        blocks[pos] = Object.assign({},blocks[pos],{text:(blocks[pos].text || '')+data.text});
        message.blocks = blocks;
      } else message.text = (prior.text || '')+data.text;
      message.revision = data.revision;
    } else return 'refresh';
    const rows = this.messages.slice();
    if (index < 0) rows.push(message); else rows[index] = message;
    this.messages = rows; this.sequence = event.seq;
    return 'changed';
  }
  async replay(read:CloudRead,access:CloudAccess,id:string):Promise<string> {
    const path = 'tasks/'+cloudId(id)+'/events?afterSeq='+this.sequence+'&limit=100'+(access.projection ? '&messageProjectionVersion=2':'');
    const page = JSON.parse(await read(path,access.environment)) as Replay;
    if (!decimal(page.latestSeq) || !Array.isArray(page.items)) throw new Error('任务事件无效');
    if (page.latestSeq === this.sequence) return 'same';
    if (page.items.some(event => event.taskId === id && event.eventType === 'task.deleted' &&
      decimal(event.seq) && BigInt(event.seq) > BigInt(this.sequence))) return 'deleted';
    const pending = Object.assign(new CloudTaskDetail(),this);
    for (const event of page.items) {
      const result = pending.apply(id,event);
      if (result === 'refresh') break;
    }
    if (pending.sequence !== page.latestSeq) await pending.load(read,access,id,false);
    Object.assign(this,pending);
    return 'changed';
  }
}
