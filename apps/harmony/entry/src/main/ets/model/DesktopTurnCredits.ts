import { compareRevision } from './ArtifactHistory.ts';
import type { ConversationMessage } from './Conversation';
import type { Desktop } from './DesktopCatalog';
import { readable } from './DesktopCatalog.ts';
import { negotiateProjection } from './RemoteProjection.ts';
import type { TimelinePart } from './ToolCalls';
import { replyCopyText } from './ToolCalls.ts';
import type { TurnTokens } from './TurnTokens';

export interface DesktopTurnUsage {
  details?:TurnTokens;
  schemaVersion:number; source:string; status:string; billingScope:string; displayCreditsUsed?:string|null;
  requestCount:number; failedRequestCount:number; mediaPending:boolean; updatedAt:string;
}

interface CreditCapabilities { projectionVersions?:number[]; capabilities?:string[] }
export function desktopCreditsEnabled(server:CreditCapabilities | undefined,device:Desktop | undefined):boolean {
  return !!device && readable(device) && device.capabilities.includes('task_credits_v1') &&
    negotiateProjection(server?.projectionVersions || [],server?.capabilities || []) === 6;
}

export interface StoppedTurnFooter {
  details?:TurnTokens;
  source:number; extra:boolean; after:string; timestamp?:string; model:string; copyText:string; credits:string;
}

export function stoppedMessage(message:ConversationMessage,run:string):ConversationMessage {
  return run && message.runId === run && message.status === 'streaming' ? {...message,status:'cancelled'} : message;
}

export function stoppedTurnFooter(messages:ConversationMessage[],rows:TimelinePart[],run:string,finishedAt:string,
  credits:Map<string,string>):StoppedTurnFooter | undefined {
  if (!run || !rows.length || messages.some(m => m.runId === run && m.role !== 'user' && m.type !== 'reference' &&
      m.contentState !== 'desktop_only' && m.blocks?.some(b => b.type === 'error'))) return undefined;
  const order = messages.map((_,i) => i).sort((a,b) => compareRevision(
    messages[a].displayOrdinal ?? messages[a].ordinal ?? String(a),messages[b].displayOrdinal ?? messages[b].ordinal ?? String(b)));
  const userPos = order.map(i => messages[i].role === 'user' && messages[i].type !== 'reference').lastIndexOf(true);
  if (userPos < 0) return undefined;
  const userIndex = order[userPos], user = messages[userIndex];
  if (user.runId !== run) return undefined;
  const replies = order.slice(userPos+1).filter(i => messages[i].role === 'assistant' &&
    messages[i].type !== 'reference' && (!messages[i].runId || messages[i].runId === run));
  const transcript = rows.filter(row => !row.modelChange);
  const last = transcript[transcript.length-1];
  if (!last) return undefined;
  const answer = transcript.slice().reverse().find(row => row.footerSource !== undefined && replies.includes(row.footerSource));
  const source = answer?.footerSource ?? replies[replies.length-1] ?? userIndex;
  const anchor = messages[source];
  const copyText = anchor.role === 'assistant' ? replyCopyText(anchor) || anchor.preview?.trim() || '' : '';
  // An artifact-only assistant can own the ledger even though the preceding answer owns the footer.
  const billed = replies.slice().reverse().find(i => credits.has(messages[i].messageId));
  return {source,extra:!answer,after:last.key,timestamp:answer ? anchor.createdAt : finishedAt || anchor.createdAt,
    model:(anchor.inputModel?.displayName || (!answer ? user.inputModel?.displayName : '') || '').trim(),copyText,
    details:user.turnUsage?.details,
    credits:answer ? (billed !== undefined ? credits.get(messages[billed].messageId) || '' : '') : creditLabel(user.turnUsage)};
}

function creditLabel(value?:DesktopTurnUsage):string {
  if (!value || value.schemaVersion !== 1 || value.source !== 'desktop_ledger_snapshot' ||
      !['pending','settled','partial','failed'].includes(value.status) ||
      !['personal','enterprise','unknown'].includes(value.billingScope) || typeof value.mediaPending !== 'boolean' ||
      !Number.isInteger(value.requestCount) || value.requestCount < 0 || value.requestCount > 2147483647 ||
      !Number.isInteger(value.failedRequestCount) || value.failedRequestCount < 0 || value.failedRequestCount > value.requestCount ||
      typeof value.updatedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value.updatedAt) ||
      !Number.isFinite(Date.parse(value.updatedAt))) return '';
  const amount = value.displayCreditsUsed;
  if (amount != null) {
    if (typeof amount !== 'string' || !/^(0|[1-9]\d{0,11})\.\d{2}$/.test(amount)) return '';
    return value.status === 'partial' ? '≥'+amount : amount;
  }
  if (value.mediaPending || value.status === 'pending') return '统计中';
  if (value.status === 'partial') return '部分统计';
  return value.status === 'failed' ? '统计未完成' : '已统计';
}

export function desktopReplyCredits(messages:ConversationMessage[], details?:Map<string,TurnTokens>):Map<string,string> {
  const byMessage = new Map<string,string>();
  let lastAnswer = '', label = '';
  let tokens:TurnTokens | undefined;
  const flush = ():void => {
    if (!lastAnswer || !label) return;
    byMessage.set(lastAnswer,label);
    if (tokens) details?.set(lastAnswer,tokens);
  };
  const ordered = messages.slice().sort((a,b) => compareRevision(a.displayOrdinal ?? a.ordinal ?? '0',b.displayOrdinal ?? b.ordinal ?? '0'));
  for (const item of ordered) {
    if (item.type === 'reference') { lastAnswer = ''; label = ''; }
    else if (item.role === 'user') {
      flush();
      label = creditLabel(item.turnUsage);
      tokens = item.turnUsage?.details;
      lastAnswer = '';
    } else if (label && item.role === 'assistant' && (!item.blocks?.length ||
        item.blocks.some(block => ['text','markdown','error','artifact','attachment'].includes(block.type)))) {
      lastAnswer = item.messageId;
    }
  }
  flush();
  return byMessage;
}
