import type { ConversationMessage } from './Conversation';
import type { ToolBlock } from './ToolCalls';

export interface ShareBlock { fileKey?:string; text?:string; file?:string; image?:string; uri?:string; messageId?:string; source?:ToolBlock; referenced?:ToolBlock }
export interface ShareRow { revision?:string; id:string; ids:string[]; user:boolean; run:string; eligible:boolean; blocks:ShareBlock[] }
export function shareRows(messages:ConversationMessage[],earlier:boolean,partial:boolean,activeRun:string,
  label:(key:string)=>string = (key:string) => key):ShareRow[] {
  const rows:ShareRow[] = [];
  let previousOrdinal = '';
  for (const message of messages) {
    const user = message.role === 'user';
    const run = message.runId || '';
    let row = rows[rows.length-1];
    if (!row || user || row.user || (run && row.run && row.run !== run)) {
      row = {id:message.messageId,ids:[],user:user,run:run,eligible:!partial,blocks:[]};
      rows.push(row);
    }
    row.ids.push(message.messageId);
    if (!row.run) { row.run = run; }
    const ordinal = message.displayOrdinal || message.ordinal || '';
    if (!user && earlier && (!previousOrdinal || !/^\d+$/.test(ordinal) || !/^\d+$/.test(previousOrdinal) ||
        BigInt(ordinal) !== BigInt(previousOrdinal)+BigInt(1))) { row.eligible = false; }
    previousOrdinal = ordinal;
    const blocks = message.blocks || [];
    const process = (kind:string):boolean => ['thinking','tool','tool_input','tool_output'].includes(kind);
    if (message.type === 'reference' || (message.contentState && message.contentState !== 'complete') ||
        (message.status === 'streaming' && (!blocks.length || !blocks.every(b => process(b.type)))) ||
        (!user && activeRun && (activeRun === '*' || !run || run === activeRun))) { row.eligible = false; }
    for (const b of blocks) {
      if (process(b.type)) { continue; }
      if (b.type === 'attachment' || b.type === 'artifact') {
        const item:ShareBlock = {file:b.name || label('文件')};
        if (b.mimeType?.startsWith('image/') || b.displayKind === 'image') { item.messageId = message.messageId; item.source = b; }
        row.blocks.push(item);
      } else if (b.contentRef && b.blockId && ['text','markdown','notice','error'].includes(b.type)) {
        row.blocks.push({referenced:b,messageId:message.messageId,text:b.text || message.preview || label('完整内容将在生成时加载')});
      } else if (['text','markdown','notice','error'].includes(b.type) && b.text?.trim() &&
          b.text.trim() !== '请升级 App 查看完整内容') {
        row.blocks.push({text:b.text});
      } else { row.eligible = false; }
    }
    if (!blocks.length && (message.text || message.preview)?.trim()) {
      // A remote summary can omit part of the body. Show it in the selector only.
      if (!message.text?.trim() && message.preview) row.eligible = false;
      row.blocks.push({text:message.text || message.preview});
    }
    for (const a of message.attachments || []) { row.blocks.push({file:a.label,uri:a.image ? a.uri : undefined}); }
  }
  return rows.filter(r => r.blocks.length > 0);
}

export function selectedFor(rows:ShareRow[],message:string):string[] {
  const i = rows.findIndex(r => r.ids.includes(message));
  if (i < 0 || !rows[i].eligible) { return []; }
  const row = rows[i],prev = rows[i-1];
  return !row.user && prev?.user && prev.eligible && (!row.run || !prev.run || row.run === prev.run) ?
    [prev.id,row.id] : [row.id];
}
