import type { ConversationMessage } from './Conversation';
import type { ToolBlock } from './ToolCalls';

export type LoadedBlock = (message:string,block:ToolBlock) => boolean;
export interface SessionReadProof {
  fact:SessionFact;
  sequence:string;
  partialReply?:ConversationMessage;
}


interface RunFact { runId?:string; status?:string; statusVersion?:string; finishedAt?:string; startedAt?:string }
interface SessionAgent { agentId?:string }
export interface SessionFact {
  agent?:SessionAgent;
  sessionId:string; deviceId:string; run?:RunFact|null; latestSeq?:string; controlVersion?:string; inputVersion?:string; localStatus?:string; createdAt?:string;
  lastReadRunId?:string;
}
export interface RemoteReadReceipt { deviceId:string; sessionId:string; runId:string }
export interface ReadEntry {
  session:string; device:string; run:string; status:string; control:string; seq:string;
  terminal:string; unread:boolean; pendingRead:boolean;
}
function decimal(value?:string):string {
  return typeof value === 'string' && /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/,'') : '';
}
function compare(a:string,b:string):number { return a.length-b.length || (a < b ? -1 : a > b ? 1 : 0); }
function terminal(f:SessionFact):string {
  if (!f.run) return f.localStatus === 'completed' ? 'done' : f.localStatus === 'error' ? 'failed' : '';
  if (f.run.status === 'succeeded') return 'done';
  return ['failed','interrupted','timed_out'].includes(f.run.status || '') ? 'failed' : '';
}
// Only an explicit boolean on an acknowledged successful run can survive as an upload.
// Older installations stored the same JSON without pendingRead.
export function decodeReadEntry(session:string,body:string):ReadEntry|undefined {
  let entry:ReadEntry;
  try { entry = JSON.parse(body) as ReadEntry; } catch { return; }
  if (!entry || !session.trim() || entry.session !== session || typeof entry.device !== 'string' || !entry.device.trim() ||
      typeof entry.run !== 'string' || (entry.run && !entry.run.trim()) || typeof entry.unread !== 'boolean' ||
      !['','done','failed'].includes(entry.terminal) || (entry.unread && !entry.terminal) ||
      ![entry.status,entry.control,entry.seq].every(value => !!value && decimal(value) === value)) return;
  entry.pendingRead = entry.pendingRead === true && !entry.unread && !!readReceipt(entry);
  return entry;
}
export function readReceipt(entry:ReadEntry|undefined):RemoteReadReceipt|undefined {
  if (entry?.terminal !== 'done' || !entry.run) return;
  return {deviceId:entry.device,sessionId:entry.session,runId:entry.run};
}
export function sameReadReceipt(a:RemoteReadReceipt|undefined,b:RemoteReadReceipt):boolean {
  return !!a && a.deviceId === b.deviceId && a.sessionId === b.sessionId && a.runId === b.runId;
}
export function receiveRead(entry:ReadEntry):ReadEntry|undefined {
  if (!entry.unread && !entry.pendingRead) return;
  return {session:entry.session,device:entry.device,run:entry.run,status:entry.status,control:entry.control,
    seq:entry.seq,terminal:entry.terminal,unread:false,pendingRead:false};
}
export function observeFact(f:SessionFact,old:ReadEntry|undefined,baseline:number,created:boolean,read:boolean,
  queueRead:boolean = true,earlyReads:RemoteReadReceipt[] = []):ReadEntry|undefined {
  const observed = updateFact(f,old,baseline,created,read,queueRead);
  // A slow catalog can acknowledge a known completion even if its versions are stale.
  const current = observed || old;
  const receipt = readReceipt(current);
  if (current && receipt && receipt.deviceId === f.deviceId && receipt.sessionId === f.sessionId && receipt.runId === f.run?.runId) {
    const index = earlyReads.findIndex(item => sameReadReceipt(item,receipt));
    if (index >= 0) earlyReads.splice(index,1);
    if (index >= 0 || f.lastReadRunId === receipt.runId) return receiveRead(current) || observed;
  }
  return observed;
}
function updateFact(f:SessionFact,old:ReadEntry|undefined,baseline:number,created:boolean,read:boolean,queueRead:boolean):ReadEntry|undefined {
  const run = f.run?.runId || '', status = run ? decimal(f.run?.statusVersion) : '0';
  const control = decimal(f.controlVersion), seq = decimal(f.latestSeq), end = terminal(f);
  if (!Number.isFinite(baseline) || !f.sessionId?.trim() || !f.deviceId?.trim() || (f.run && !run.trim()) || !status || !control || !seq) return;
  const fills = !!old && !old.run && !!old.terminal && !!run && control === old.control && seq === old.seq;
  if (old) {
    if (old.device !== f.deviceId || (old.run && f.run === undefined) || compare(control,old.control)<0 || compare(seq,old.seq)<0) return;
    if (old.run === run) {
      if (compare(status,old.status)<0 || (old.terminal && !end && status === old.status &&
          (old.terminal === 'done' || control === old.control))) return;
    } else if (control === old.control && seq === old.seq && !fills) return;
  }
  if (read && (!old || old.run !== run || !end || old.terminal !== end)) return;
  let unread = false;
  if (end && !read) {
    if (old?.terminal === end && (old.run === run || fills)) unread = old.unread;
    else if (old) unread = end === 'done' || old.run !== run || old.status !== status || old.control !== control;
    else {
      let time = Date.parse(f.run?.finishedAt || '');
      if (end === 'done' && !Number.isFinite(time)) time = Date.parse(f.run?.startedAt || '');
      if (end === 'done' && !Number.isFinite(time)) time = Date.parse(f.createdAt || '');
      unread = time > baseline || (end === 'done' && created);
    }
  }
  const unchanged = old && old.run === run && status === old.status && control === old.control && end === old.terminal;
  const pendingRead = end === 'done' && !!run && old?.run === run &&
    (old.pendingRead === true || (queueRead && read && old.unread));
  if (old && unchanged && unread === old.unread && pendingRead === old.pendingRead) return;
  return {session:f.sessionId,device:f.deviceId,run,status,control,seq:old && unchanged ? old.seq : seq,terminal:end,unread,pendingRead};
}
// A read view with incomplete controls may still contain the verified final reply.
// This evidence is display-only and must never become an authoritative command snapshot.
export function partialReadProof(f:SessionFact|undefined,sequence:string,messages:ConversationMessage[]):SessionReadProof|undefined {
  if (!f || !decimal(sequence) || f.latestSeq !== sequence || terminal(f) !== 'done' || f.run === undefined) return;
  for (let i=messages.length-1;i>=0;i--) {
    const m = messages[i];
    if (m.type === 'reference') return;
    if (m.role === 'tool' || m.role === 'notice') continue;
    if (m.role !== 'assistant') return;
    return {fact:f,sequence,partialReply:m};
  }
  return;
}
function visibleReply(m:ConversationMessage):boolean {
  const blocks = m.blocks || [];
  if (!blocks.length) return true;
  return blocks.some(b => b.type !== 'tool') &&
    !blocks.every(b => (b.type === 'text' || b.type === 'markdown') && b.text?.trim() === '请升级 App 查看完整内容');
}
export function displayedReply(f:SessionFact,sequence:string|undefined,messages:ConversationMessage[],
  loaded:LoadedBlock = () => false,partialReply?:ConversationMessage):boolean {
  const seq = decimal(sequence), latest = decimal(f.latestSeq);
  if (!seq || !latest || compare(seq,latest)<0) return false;
  if (terminal(f) === 'failed') return !partialReply;
  if (terminal(f) !== 'done') return false;
  let response:ConversationMessage|undefined;
  let newest = '',user = '',reference = '',userRun = '';
  for (const m of messages) {
    const order = decimal(m.displayOrdinal ?? m.ordinal);
    if (!order) return false;
    if (m.type === 'reference') { if (compare(order,reference)>0) reference = order; }
    else if (m.role === 'user') { if (compare(order,user)>0) { user = order; userRun = m.runId || ''; } }
    else if (m.role === 'assistant' && visibleReply(m) && (!m.runId || !f.run?.runId || m.runId === f.run.runId) && compare(order,newest)>0) {
      newest = order; response = m;
    }
  }
  if (!response || compare(newest,user)<=0 || compare(newest,reference)<0 || response.status !== 'complete' || response.contentState !== 'complete') return false;
  if (partialReply) {
    if (f.run === undefined || JSON.stringify(partialReply) !== JSON.stringify(response)) return false;
    if (f.run?.runId && !response.runId && userRun !== f.run.runId) {
      const start = Date.parse(f.run.startedAt || ''), created = Date.parse(response.createdAt || '');
      if (!Number.isFinite(start) || !Number.isFinite(created) || created < start) return false;
    }
  }
  const blocks = response.blocks || [];
  if (!blocks.length) return !!(response.text?.trim() || response.preview?.trim());
  const id = response.messageId;
  return !blocks.some(b => !!b.contentRef && !loaded(id,b)) && blocks.some(b =>
    (['text','markdown'].includes(b.type) && (!!b.contentRef || !!b.text?.trim())) || (b.type === 'artifact' && !!b.artifactId?.trim()));
}
