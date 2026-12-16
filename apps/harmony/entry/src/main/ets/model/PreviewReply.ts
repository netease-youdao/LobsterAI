import { ReplyEvent, ReplyPayload } from './ReplyStream';
import type { ToolBlock } from './ToolCalls';

const chunks: string[] = [
  '## 今日待办\n\n', '从两件事开始：', '**确认需求**和整理纪要。\n\n',
  '1. 确认本次迭代的范围。\n', '2. 把会议结论写入 `notes.md`。\n\n',
  '| 事项 | 状态 |\n| --- | --- |\n', '| 需求评审 | 待确认 |\n| 会议纪要 | 待整理 |\n\n',
  '> 每项任务都可以单独跟踪。\n\n', '```javascript\n', 'const tasks = ["评审", "纪要"];\n',
  'console.log(tasks.length);\n```', '\n\n文件：今日待办.md、待办清单.html。'
];

export function previewEvents(task: string, id: string, copyOnly: boolean = false): ReplyEvent[] {
  const events: ReplyEvent[] = [];
  const createdAt = new Date().toISOString();
  function append(kind: string, payload: ReplyPayload): void {
    if (kind === 'message.upsert') { payload.createdAt = createdAt; }
    events.push({ taskId: task, seq: String(events.length + 1), eventType: kind, payload: payload });
  }
  const input: ToolBlock = { type: 'tool_input', toolName: 'read', toolCallId: id + ':read',
    text: '{"path":"notes.md"}' };
  const output: ToolBlock = { type: 'tool_output', toolCallId: id + ':read', text: '确认需求范围。整理会议纪要。' };
  const thought: ToolBlock = { blockId: 'thought', type: 'thinking', text: '' };
  const reasoning = ['先查看笔记中的待办事项。', '按完成顺序整理，再核对遗漏。'];
  append('message.upsert', { messageId: id, revision: '1', role: 'assistant', status: 'streaming', blocks: [thought] });
  reasoning.forEach((chunk: string) => {
    append('message.delta', { messageId: id, revision: String(events.length + 1), baseRevision: String(events.length),
      blockId: 'thought', text: chunk });
  });
  const finished: ToolBlock = { blockId: 'thought', type: 'thinking', text: reasoning.join('') };
  append('message.upsert', { messageId: id, revision: String(events.length + 1), role: 'assistant', status: 'streaming',
    blocks: [finished, input, { blockId: 'answer', type: 'markdown', text: '' }] });
  chunks.forEach((chunk: string, index: number) => {
    if (index === 2) {
      append('message.upsert', { messageId: id, revision: String(events.length + 1), role: 'assistant', status: 'streaming',
        blocks: [finished, input, output, { blockId: 'answer', type: 'markdown', text: chunks.slice(0,index).join('') }] });
    }
    append('message.delta', { messageId: id, revision: String(events.length + 1), baseRevision: String(events.length),
      blockId: 'answer', text: chunk });
  });
  const document: ToolBlock = { type:'artifact', artifactId:'sample-tasks', artifactVersion:'1', referenceMode:'pinned',
    name:'今日待办.md', mimeType:'text/markdown', sizeBytes:67, availability:'ready' };
  if (copyOnly) { document.originalAvailable = false; document.previewOnly = { originalName:'今日待办.docx' }; }
  append('message.upsert', { messageId: id, revision: String(events.length + 1), role: 'assistant',
    status: 'completed', blocks: [finished, input, output, { blockId: 'answer', type: 'markdown', text: chunks.join('') }, document, {
      type:'artifact', artifactId:'sample-site', artifactVersion:'1', referenceMode:'pinned', availability:'ready',
      name:'待办清单.html', mimeType:'text/html', sizeBytes:253, sha256:'f2d5e7a9549e4ff42273f3341ef9b42ad7fa4c344ef3a018aa4b64f59c46ca2a',
      previewBundle:{sizeBytes:509, sha256:'39e7d544602cd895d2a487afc5df2d9ede3c739f8a21f6e15a21ea0c0c67d2f4'} }] });
  return events;
}
