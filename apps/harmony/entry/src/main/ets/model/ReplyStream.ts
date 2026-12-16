// CloudWorkspace.applyEvent uses a task sequence plus a revision per message.
import type { ReplyAvailability, ToolBlock } from './ToolCalls';
export interface ReplyPayload extends ReplyAvailability {
  messageId: string;
  createdAt?: string;
  revision: string;
  role?: string;
  runId?: string;
  status?: string;
  text?: string;
  blocks?: ToolBlock[];
  blockId?: string;
  baseRevision?: string;
  contentRef?: string;
}
export interface ReplyEvent { taskId: string; seq: string; eventType: string; payload: ReplyPayload }

export class ReplyStream {
  taskId: string;
  seq: number;
  message?: ReplyPayload;

  constructor(taskId: string, seq: number = 0) {
    this.taskId = taskId;
    this.seq = seq;
  }

  apply(event: ReplyEvent): boolean {
    if (event.taskId !== this.taskId) { return false; }
    const seq = Number(event.seq);
    if (seq <= this.seq) { return true; }
    const data = event.payload;
    const prev = this.message;
    if (seq !== this.seq + 1 || Number(data.revision) !== Number(prev?.revision ?? 0) + 1 ||
      (prev && prev.messageId !== data.messageId)) { return false; }
    if (event.eventType === 'message.upsert') {
      this.message = data;
    } else if (event.eventType === 'message.delta' && prev && !prev.contentRef &&
      prev.revision === data.baseRevision && typeof data.text === 'string') {
      let blocks = prev.blocks;
      let text = prev.text;
      if (data.blockId) {
        const i = (blocks ?? []).findIndex((block: ToolBlock) => (block.blockId ?? block.id) === data.blockId);
        if (!blocks || i < 0) { return false; }
        const block = blocks[i];
        blocks = blocks.slice();
        const updated: ToolBlock = { type: block.type };
        Object.assign(updated, block);
        updated.text = (block.text ?? '') + data.text;
        blocks[i] = updated;
      } else {
        text = (text ?? '') + data.text;
      }
      this.message = { messageId: prev.messageId, revision: data.revision, role: prev.role,
        runId: prev.runId, ordinal:prev.ordinal, displayOrdinal:prev.displayOrdinal, createdAt: prev.createdAt, preview:prev.preview,contentState:prev.contentState,
        contentUnavailableReason:prev.contentUnavailableReason,status: prev.status, text: text, blocks: blocks };
    } else { return false; }
    this.seq = seq;
    return true;
  }
}
