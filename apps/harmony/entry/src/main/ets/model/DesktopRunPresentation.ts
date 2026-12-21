import type { ConversationMessage } from './Conversation';
import type { ToolState } from './ToolCalls';

export interface DesktopRun {
  id?:string; status?:string; label?:string; failure?:string;
  offline:boolean; interrupted:boolean; projectionPending:boolean; verifying:boolean; awaitingInput:boolean;
}
export interface RunNotice { title:string; detail:string }
export interface RunPresentation {
  paused:boolean; banner:string; informational:boolean; notice?:RunNotice;
}
export const syncWarningDelay = 90000;
export const terminalRunStatuses = ['failed','timed_out','interrupted','succeeded','cancelled'];

// Optimistic user rows have no server ordinal. Their display position still separates
// old replies from a new answer that arrived before the server projected its user row.
export function historicalError(messages:ConversationMessage[],source:number,historical:boolean):boolean {
  return historical || messages.some((m,index) => index > source && m.role === 'user' &&
    m.contentState === 'pending' && m.messageId.startsWith('pending:'));
}

// Only a visible error for this exact run replaces the fallback. A previous error or an
// opaque attachment/reference is not an explanation for a newly failed task.
function runNotice(run:DesktopRun,messages:ConversationMessage[],paused:boolean):RunNotice | undefined {
  if (run.awaitingInput) return undefined;
  const status = run.status || '';
  const startupFailure = !run.id && !status && run.label === '执行失败' &&
    messages.every(m => m.role === 'user' && m.contentState === 'pending' && m.messageId.startsWith('pending:'));
  const failed = ['failed','timed_out','interrupted'].includes(status);
  const unknown = !paused && (run.label === '未知状态' || run.label === '状态待确认');
  if (!startupFailure && !failed && !unknown) return undefined;
  if (run.id && messages.some(m => m.runId === run.id && m.type !== 'reference' && m.role !== 'user' &&
    m.contentState !== 'desktop_only' && m.blocks?.some(block => block.type === 'error'))) return undefined;
  if (unknown && !failed) return {title:'暂时无法确认任务状态',detail:'请稍后查看，或在电脑端确认任务进展。'};
  const interrupted = status === 'interrupted';
  const failure = typeof run.failure === 'string' ? run.failure.trim() : '';
  return {title:interrupted ? '已中断' : '执行失败',detail:failure || (interrupted ? '' : '尚未获取错误详情，请在电脑查看。')};
}

// A normal long-running inference is not itself a fault. Measure lack of progress
// against displayed output rather than poll completion or transport timestamps.
export function runProgress(run:DesktopRun | undefined,messages:ConversationMessage[],tools:ToolState[]):string {
  if (!run || !run.projectionPending && !run.interrupted && run.status !== 'reconciling') return '';
  const last = messages[messages.length-1];
  return JSON.stringify([run.id,run.status,run.projectionPending,run.awaitingInput,last?.messageId,last?.revision,
    last?.status,last?.text?.length,last?.blocks?.map(b => [b.type,b.text?.length]),
    tools.filter(t => !t.runId || t.runId === run.id).map(t => [t.toolCallId,t.status])]);
}

export function presentDesktopRun(run:DesktopRun | undefined,messages:ConversationMessage[],offline:boolean,
  elapsed:boolean,readError:boolean):RunPresentation {
  if (!run) return {paused:false,banner:'',informational:false};
  const status = run.status || '';
  const done = terminalRunStatuses.includes(status) && !run.awaitingInput;
  const active = run.awaitingInput || !done && (['starting','queued','running','reconciling'].includes(status) ||
    messages.some(m => m.status === 'streaming' && m.type !== 'reference' && (!run.id || !m.runId || m.runId === run.id)));
  let banner = '';
  let informational = false;
  if (active && offline) banner = '连接中断，任务状态暂未更新。';
  else if (active && run.offline) banner = '电脑离线';
  else if (elapsed && !offline && !run.offline && !readError) {
    if (run.projectionPending) {
      banner = '任务状态暂未更新，请稍后查看。';
      informational = !run.verifying;
    } else if (active && run.interrupted) banner = '消息同步中断，任务状态暂未更新。';
    else if (status === 'reconciling') banner = '任务状态暂未更新，请稍后查看。';
  }
  const interrupted = !!banner || run.verifying || readError;
  const notice = runNotice(run,messages,interrupted);
  return {paused:done || interrupted || status === 'reconciling' || !!notice,banner,informational,notice};
}
