import type { CloudTimelineItem } from './CloudTasks';
import type { HomeAttachment } from './Conversation';

export interface CloudPendingInput {
  requestId:string;
  text:string;
  attachments:HomeAttachment[];
  afterSeq:string;
  messageId?:string;
  runId?:string;
}

export function withCloudPendingInput(timeline:CloudTimelineItem[],input?:CloudPendingInput):CloudTimelineItem[] {
  if (!input) return timeline;
  let insert = timeline.length;
  for (let i = 0; i < timeline.length; i++) {
    const item = timeline[i], m = item.message;
    const run = m?.runId || item.tool?.runId || item.question?.runId || item.artifact?.runId;
    const newer = input.afterSeq==='0' || !!item.seq && /^\d+$/.test(item.seq) && BigInt(item.seq)>BigInt(input.afterSeq);
    if (m?.role==='user') {
      if (input.messageId && input.messageId===m.messageId) {
        if (m.contentRef || !!m.text?.trim() || m.blocks?.some(block=>!!block.text?.trim()) || !input.text.trim()) return timeline;
        const rows = timeline.slice();
        rows[i] = Object.assign({},item,{message:Object.assign({},m,{text:input.text,attachments:input.attachments})});
        return rows;
      }
      // An event can reach the phone before its HTTP receipt. Only compare new rows.
      if (!input.messageId && newer && (m.text || (m.blocks || []).map(b=>b.text || '').join('\n')).trim()===input.text.trim() &&
        input.attachments.length===(m.assets?.length || 0)) return timeline;
    }
    if (insert===timeline.length && (input.runId ? run===input.runId : newer)) insert = i;
  }
  const row:CloudTimelineItem = {key:'pending-input/'+input.requestId,message:{
    messageId:'local-'+input.requestId,role:'user',text:input.text,runId:input.runId,attachments:input.attachments
  }};
  const rows = timeline.slice();
  rows.splice(insert,0,row);
  return rows;
}
