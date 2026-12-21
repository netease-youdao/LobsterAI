import type { LocalConversation } from './Conversation';
import type { ToolCall } from './ToolCalls';

export interface ConversationActivity { runningTool?:ToolCall; label:string; moving:boolean; warning?:boolean; error?:boolean }

export function conversationActivity(session:LocalConversation, interrupted:boolean):ConversationActivity {
  const status = session.runStatus;
  const idle = session.deviceName || session.agentName || '';
  switch (status) {
    case 'failed': case 'timed_out': return {label:'执行失败',moving:false,error:true};
    case 'interrupted': return {label:'已中断',moving:false,error:true};
    case 'cancelling': return {label:'正在停止',moving:false};
    case 'succeeded': case 'completed': case 'cancelled': return {label:idle,moving:false};
  }
  let begin = session.messages.length;
  while (begin > 0 && session.messages[begin-1].role !== 'user') { begin--; }
  const replies = session.messages.slice(begin).filter(m => m.role === 'assistant' &&
    m.contentState !== 'reference' && (!m.runId || m.runId === session.runId));
  const streaming = replies.some(m => m.status === 'streaming');
  const active = streaming || ['starting','queued','running'].includes(status ?? '');
  const blocks = replies.flatMap(m => m.blocks ?? []);
  const ids = new Set(blocks.map(b => b.toolCallId || '').filter(id => !!id));
  const tools = (session.tools ?? []).filter(t => t.runId ? t.runId === session.runId : ids.has(t.toolCallId));
  const waiting = status === 'reconciling' || interrupted && active ||
    ['waiting_user','waiting_approval','waiting_local'].includes(status ?? '') ||
    active && tools.some(t => t.status === 'waiting_user' || t.status === 'waiting_approval');
  if (waiting) {
    const label = status === 'waiting_user' || tools.some(t => t.status === 'waiting_user') ? '待回答' :
      status === 'waiting_local' || status === 'waiting_approval' || tools.some(t => t.status === 'waiting_approval') ? '等待确认' : '等待同步或确认';
    return {label,moving:false,warning:true};
  }
  if (!active) { return {label:idle,moving:false}; }
  if (status === 'starting' || status === 'queued') { return {label:'等待执行',moving:true}; }
  const last = blocks.filter(b => ['thinking','text','tool_input','tool_output'].includes(b.type)).pop()?.type;
  const executing = tools.some(t => ['pending','queued','starting','running'].includes(t.status ?? ''));
  if (last === 'thinking' && (streaming || !executing)) { return {label:'思考中…',moving:true}; }
  if (!executing && streaming && last === 'text') { return {label:'正在回复',moving:true}; }
  const running = tools.filter(tool => tool.status === 'running').pop();
  if (running) {
    const block = blocks.filter(item => item.toolCallId === running.toolCallId).pop();
    return {label:'执行中…',moving:true,runningTool:{
      active:true,state:running,input:{type:'tool_input',text:block?.text}
    }};
  }
  return {label:'执行中…',moving:true};
}

// A completed run is highlighted only if this foreground view saw it in flight.
export class ConversationCompletion {
  private sessionId:string = '';
  private observedRun?:string;
  private completeRun?:string;

  update(session:LocalConversation,state:ConversationActivity,stopping:boolean):boolean {
    if (this.sessionId !== session.id) {
      this.sessionId = session.id;
      this.observedRun = undefined;
      this.completeRun = undefined;
    }
    const done = session.runStatus === 'succeeded' || session.runStatus === 'completed';
    const run = session.runId;
    if (done && run && this.completeRun === run) return false;
    const highlight = !!run && done && this.observedRun === run;
    this.completeRun = done ? run : undefined;
    this.observedRun = !done && (state.moving || state.warning || stopping || session.runStatus === 'cancelling') ? run : undefined;
    return highlight;
  }
}
