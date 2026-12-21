import { compareRevision } from './ArtifactHistory.ts';
import type { ConversationMessage } from './Conversation';
import type { StopTarget } from './RemoteStop';
import type { TimelinePart } from './ToolCalls';

interface VersionedModel { modelRef:string; version:string; source?:string; available:boolean }
export function effectiveSessionModel<T extends VersionedModel>(control:StopTarget | undefined,models:T[]):T | undefined {
  const version = control?.modelVersion;
  if (!control || typeof version !== 'string' || !/^\d+$/.test(version)) { return undefined; }
  return models.find(m => m.available && m.modelRef === control.modelRef && m.source === control.modelSource &&
    typeof m.version === 'string' && /^\d+$/.test(m.version) && compareRevision(m.version,version) >= 0);
}

export interface SubmittedModel { command:string; session:string; inputVersion:string; ref:string; thinking:string; applied:boolean }
export function modelSynced(sent:SubmittedModel,control:StopTarget,messages:ConversationMessage[]):boolean {
  if (sent.session !== control.session || !control.modelRef || !control.inputVersion || !/^\d+$/.test(control.inputVersion) ||
    !/^\d+$/.test(sent.inputVersion) || !sent.applied && !messages.some(m => m.role === 'user' && m.commandId === sent.command)) { return false; }
  const diff = compareRevision(control.inputVersion,sent.inputVersion);
  return diff > 0 || diff === 0 && control.modelRef === sent.ref && (control.modelThinking || '') === sent.thinking;
}

export interface ModelIdentity { ref:string; source:string; name:string }
export interface ModelChange { id:string; previous:ModelIdentity; next:ModelIdentity; after:string; user:string }
export interface ModelChanges { notices:ModelChange[]; pending:string }
function same(a:ModelIdentity,b:ModelIdentity):boolean { return a.ref === b.ref && a.source === b.source; }
interface ModelChangeAnchor { after:string; user:string; pending?:ModelChange }
function modelChangeAnchor(state:ModelChanges,messages:ConversationMessage[]):ModelChangeAnchor {
  let after = '', user = '', userOrdinal = '';
  for (const message of messages) {
    const ordinal = message.displayOrdinal ?? message.ordinal;
    if (!ordinal || !/^\d+$/.test(ordinal)) { continue; }
    if (!after || compareRevision(ordinal,after) > 0) { after = ordinal; }
    if (message.type !== 'reference' && message.role === 'user' && (!userOrdinal || compareRevision(ordinal,userOrdinal) > 0)) {
      userOrdinal = ordinal;
      user = message.messageId;
    }
  }
  const last = state.notices[state.notices.length-1];
  return {after,user,pending:last && last.id === state.pending && last.user === user ? last : undefined};
}

export function cachedModelRequiringConfirmation(state:ModelChanges, previous:ModelIdentity, next:ModelIdentity,
  messages:ConversationMessage[], hasEarlierMessages:boolean):ModelIdentity | undefined {
  if (same(previous,next)) return undefined;
  const anchor = modelChangeAnchor(state,messages);
  if (!anchor.user && !hasEarlierMessages) return undefined;
  const cached = anchor.pending?.previous ?? previous;
  return same(cached,next) ? undefined : cached;
}

export function recordModelChange(state:ModelChanges,previous:ModelIdentity,next:ModelIdentity,messages:ConversationMessage[],id:string):ModelChanges {
  if (same(previous,next)) { return state; }
  const anchor = modelChangeAnchor(state,messages);
  if (!anchor.after) { return state; }
  const original = anchor.pending?.previous ?? previous;
  const notices = anchor.pending ? state.notices.slice(0,-1) : state.notices.slice();
  if (same(original,next)) { return {notices,pending:''}; }
  notices.push({id,previous:original,next,after:anchor.pending?.after ?? anchor.after,user:anchor.user});
  return {notices,pending:id};
}

export function insertModelChanges(parts:TimelinePart[],messages:ConversationMessage[],notices:ModelChange[]):TimelinePart[] {
  if (!notices.length) { return parts; }
  const rows:TimelinePart[] = [];
  let i = 0;
  const insert = (notice:ModelChange):void => { rows.push({key:'model:'+notice.id,source:-1,showActivity:false,modelChange:notice}); };
  let previous:ConversationMessage | undefined;
  let groupRun:string | undefined;
  for (const part of parts) {
    const message = messages[part.source];
    if (message && message !== previous) {
      const newGroup = !previous || previous.role === 'user' || message.role === 'user' || previous.type === 'reference' ||
        message.type === 'reference' || !!groupRun && !!message.runId && groupRun !== message.runId;
      if (newGroup) {
        groupRun = message.runId;
        const ordinal = message.displayOrdinal ?? message.ordinal;
        while (ordinal && i < notices.length && compareRevision(notices[i].after,ordinal) < 0) { insert(notices[i++]); }
      } else if (!groupRun) { groupRun = message.runId; }
      previous = message;
    }
    rows.push(part);
  }
  while (i < notices.length) { insert(notices[i++]); }
  return rows;
}
